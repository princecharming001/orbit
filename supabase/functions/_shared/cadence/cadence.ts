/**
 * The hourly cadence scan for one user (§9.3) on the server: the user's chats, drafts, messages, people and goals
 * read into core's `cadenceActions`, and then acted on. Bumps, thank-yous and nurture notes become drafts through
 * the compose service (the template engine when Claude is not configured); stage timers move chats; approved drafts
 * whose time has come are queued to send (dedupe `send:<draftId>`). Nothing happens while `quiet_until` is ahead,
 * nobody gets a fourth unanswered message, and nurture stays at three a week (all enforced in core).
 *
 * Every draft the scan writes waits for the student: Orbit never approves or sends on its own (AUTO_SENDS_ALLOWED in
 * core). The trust ladder (`users.settings.auto_kinds`) and the autopilot plan step that once did are gone; what a
 * student stored for them from before counts for nothing.
 */

import { fillFunnelText, funnelFor, type ReplyFunnel } from '@orbit/core/email/funnel';
import type {
  CadenceAction,
  CadenceDraft,
  CadenceInput,
  CadenceMessage,
  CadencePerson,
} from '@orbit/core/pipeline/cadence';
import { cadenceActions } from '@orbit/core/pipeline/cadence';
import type { ContactState } from '@orbit/core/scoring/contact';
import type { DueItem } from '@orbit/core/server/api';
import { chatFromRow, goalFromRow, type Row } from '@orbit/core/server/mappers';
import type { CoffeeChat, ColdPitchMark, Goal, MessageKind } from '@orbit/core/types';
import { type ComposeRequest, composeDraftBatched } from '../compose/compose.ts';
import type { DraftRow } from '../compose/drafts.ts';
import type { Db } from '../db.ts';
import { HttpError } from '../http.ts';
import { iso, isoRow, num } from '../rows.ts';
import { recoverStuckSends } from '../sending/send.ts';
import type { Services } from '../services.ts';
import { moveChat } from '../slots/slots.ts';
import { NO_SOURCES, offeredOf, type SourcesInUse, sourcesFor } from '../sources/states.ts';
import { validZone } from '../zones.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DAY = 86_400_000;

export function goalFrom(r: Record<string, unknown>): Goal {
  const due = r.due_at instanceof Date ? r.due_at.toISOString().slice(0, 10) : r.due_at;
  return goalFromRow({ ...isoRow(r), due_at: due } as unknown as Row.Goals);
}

export interface CadenceState {
  input: CadenceInput;
  timezone: string;
  chatsById: Map<string, CoffeeChat>;
  goalsById: Map<string, Goal>;
  /** users.settings as stored (a Send to many group's follow-up words, the booking link) */
  settings: Record<string, unknown>;
  /** people whose reply asked the student something still unanswered: their bumps wait (plan 29 §B2.3) */
  awaitingStudent: Set<string>;
}

/**
 * Everything `cadenceActions` reads, from the user's rows. Messages of optional sources out of use, and people only
 * they know, are left out (plan 43 §3.2).
 */
export async function loadCadence(
  db: Db,
  userId: string,
  now: Date,
  src: SourcesInUse = NO_SOURCES,
): Promise<CadenceState> {
  // none of these needs another's answer: they are asked for together
  const [[u], chatRows, goalRows, draftRows, msgRows, unsynced, awaiting] = await Promise.all([
    db.sql<{ timezone: string; settings: Record<string, unknown> }>`
      select timezone, settings from orbit.users where id = ${userId}::uuid`,
    db.sql<Record<string, unknown>>`
      select * from orbit.chats where user_id = ${userId}::uuid and archived_at is null`,
    db.sql<Record<string, unknown>>`
      select * from orbit.goals where user_id = ${userId}::uuid and deleted_at is null`,
    db.sql<{
      id: string;
      person_id: string;
      chat_id: string | null;
      kind: string;
      status: string;
      send_at: Date | null;
      created_at: Date;
    }>`
      select id, person_id, chat_id, kind, status, send_at, created_at from orbit.drafts
       where user_id = ${userId}::uuid
         and (status in ('draft', 'approved', 'scheduled', 'sending') or created_at > ${new Date(now.getTime() - 30 * DAY)}::timestamptz)`,
    db.sql<{
      direction: 'in' | 'out';
      sent_at: Date;
      provider: string;
      from_person_id: string | null;
      to_person_ids: string[];
    }>`
      select direction, sent_at, provider, from_person_id, to_person_ids from orbit.messages
       where user_id = ${userId}::uuid and not is_automated and provider <> all(${src.excluded.providers}::text[])
         and sent_at > ${new Date(now.getTime() - 365 * DAY)}::timestamptz`,
    // sends sync has not seen yet still count toward the unanswered limit
    db.sql<{ person_id: string; sent_at: Date; channel: string }>`
      select d.person_id, d.sent_at, d.channel from orbit.drafts d
       where d.user_id = ${userId}::uuid and d.status = 'sent' and d.sent_at is not null and d.kind <> 'forwardable_blurb'
         and not exists (select 1 from orbit.messages m where m.user_id = d.user_id and m.external_id = d.provider_message_id)`,
    // people whose reply asked the student something that is still unanswered (plan 29 §B2.3): no bump meanwhile
    db.sql<{ person_id: string }>`
      select distinct person_id from orbit.suggestions
       where user_id = ${userId}::uuid and kind = 'needs_you' and status in ('pending', 'snoozed') and person_id is not null
         and deleted_at is null`,
  ]);
  const tz = validZone(u?.timezone) ?? 'America/New_York';
  const settings = u?.settings ?? {};
  const chats = chatRows.map((r) => chatFromRow(isoRow(r) as unknown as Row.Chats));
  const goals = goalRows.map(goalFrom);
  const drafts: CadenceDraft[] = draftRows.map((d) => ({
    id: d.id,
    personId: d.person_id,
    chatId: d.chat_id ?? undefined,
    kind: d.kind as MessageKind,
    status: d.status,
    sendAt: iso(d.send_at) ?? undefined,
    createdAt: iso(d.created_at)!,
  }));
  const messages: CadenceMessage[] = [];
  for (const m of msgRows) {
    const channel = m.provider === 'linkedin' ? ('linkedin' as const) : ('email' as const);
    const at = iso(m.sent_at)!;
    if (m.direction === 'in') {
      if (m.from_person_id) messages.push({ personId: m.from_person_id, direction: 'in', at, channel });
    } else
      for (const p of m.to_person_ids ?? []) messages.push({ personId: p, direction: 'out', at, channel });
  }
  for (const d of unsynced)
    messages.push({
      personId: d.person_id,
      direction: 'out',
      at: iso(d.sent_at)!,
      channel: d.channel === 'linkedin' ? 'linkedin' : 'email',
    });

  // the chat can save a goal with people by name: only an id names a row here, and one name failed the whole run
  const goalPeople = goals.flatMap((g) => g.targets?.people ?? []).filter((p) => UUID.test(p));
  const wanted = [
    ...new Set([...chats.map((c) => c.personId), ...drafts.map((d) => d.personId), ...goalPeople]),
  ];
  const peopleRows = await db.sql<{
    id: string;
    first_name: string | null;
    display_name: string;
    title: string | null;
    org_raw: string | null;
    hidden_at: Date | null;
    do_not_contact: boolean;
    cold_pitch: ColdPitchMark | null;
    timezone: string | null;
    last_interaction_at: Date | null;
    score: number | null;
    contact_state: string | null;
    recently: { text: string; date?: string | null }[] | null;
    dossier_at: Date | null;
    fact: string | null;
  }>`
    select p.id, p.first_name, p.display_name, p.title, p.org_raw, p.hidden_at, p.do_not_contact, p.cold_pitch,
           p.timezone,
           p.last_interaction_at, ts.score::int as score, ts.contact_state,
           d.content->'recently' as recently, d.updated_at as dossier_at,
           (select f.text from orbit.facts f where f.person_id = p.id and f.deleted_at is null
               and f.created_at > ${new Date(now.getTime() - 30 * DAY)}::timestamptz
             order by f.created_at desc limit 1) as fact
      from orbit.people p
      left join orbit.tie_scores ts on ts.user_id = p.user_id and ts.person_id = p.id
      left join orbit.dossiers d on d.user_id = p.user_id and d.person_id = p.id and d.status in ('ready', 'partial')
     where p.user_id = ${userId}::uuid and not p.is_self and p.deleted_at is null and p.merged_into is null
       and orbit.person_in_use(p.sources, p.source_account, ${src.hidden}::text[])
       and (ts.score >= 60 or p.id = any(${wanted}::uuid[]))`;
  const people = new Map<string, CadencePerson>();
  for (const p of peopleRows) {
    const fresh = p.dossier_at && now.getTime() - new Date(p.dossier_at).getTime() < 60 * DAY;
    const recent = fresh && Array.isArray(p.recently) ? p.recently[0]?.text : undefined;
    people.set(p.id, {
      person: {
        id: p.id,
        firstName: p.first_name ?? p.display_name.split(/\s+/)[0]!,
        currentTitle: p.title ?? undefined,
        currentOrganizationRaw: p.org_raw ?? undefined,
        hiddenAt: iso(p.hidden_at) ?? undefined,
        doNotContact: p.do_not_contact,
        // a cold pitch gets no bump, thank-you or check-in (core cadence `blocked`)
        coldPitch: p.cold_pitch ?? undefined,
      },
      score: p.score ?? 0,
      lastContactAt: iso(p.last_interaction_at) ?? undefined,
      contact: (p.contact_state as ContactState | null) ?? undefined,
      nurtureReason: recent ?? p.fact ?? undefined,
      timeZone: validZone(p.timezone),
    });
  }
  const nurtured = draftRows
    .filter((d) => d.kind === 'nurture' || d.kind === 'reengage')
    .map((d) => iso(d.created_at)!);
  const maxBumps = num(settings.max_bumps, 2);
  const quiet = typeof settings.quiet_until === 'string' ? settings.quiet_until : undefined;
  return {
    input: {
      chats,
      drafts,
      messages,
      people,
      goals,
      settings: { maxBumps, timezone: tz, quietUntil: quiet },
      now,
      recentNurtureAt: nurtured,
    },
    timezone: tz,
    chatsById: new Map(chats.map((c) => [c.id, c])),
    goalsById: new Map(goals.map((g) => [g.id, g])),
    settings,
    awaitingStudent: new Set(awaiting.map((r) => r.person_id)),
  };
}

const toDue = (a: CadenceAction): DueItem => ({
  kind: a.kind,
  personId: a.personId ?? null,
  chatId: a.chatId ?? null,
  draftId: a.draftId ?? null,
  reason: a.reason,
  dueAt: a.dueAt,
});

/** POST /cadence/due: what the scan would do now. */
export async function dueItems(
  db: Db,
  userId: string,
  now: Date,
  src: SourcesInUse = NO_SOURCES,
): Promise<DueItem[]> {
  const st = await loadCadence(db, userId, now, src);
  return cadenceActions(st.input).map(toDue);
}

export interface CadenceSummary {
  quiet: boolean;
  actions: number;
  drafted: number;
  approved: number;
  moved: number;
  queued: number;
  skipped: number;
  /** sends a dead worker left half done, settled before the scan */
  recovered?: number;
  /** drafts whose model turn went to Message Batches; stored when the answer comes (plan 35 C2) */
  batched?: number;
}

/**
 * After cadence wrote a draft: a follow-up to someone in a Send to many group with its own follow-up words says those
 * words (plan 38 §G). The draft then waits for the student; nothing is approved here, so this answers 'none' (the
 * trust ladder that once approved a kind on its own is gone). A batched draft (plan 35 C2) runs it when the answer
 * comes, on the state as it is then.
 */
export async function cadenceLadder(
  s: Services,
  _userId: string,
  st: CadenceState,
  a: { draftKind: MessageKind; goalId: string | null; personId: string },
  _channel: 'gmail' | 'linkedin',
  draft: DraftRow,
): Promise<'approved' | 'capped' | 'none'> {
  const db = s.db;
  if (a.draftKind === 'bump') {
    const f = funnelFor(st.settings?.reply_funnels as ReplyFunnel[] | undefined, a.personId);
    // the group's words are for someone who has not answered: once they wrote back, the follow-up written from what
    // they said stands
    const wrote = st.input.messages.some((m) => m.direction === 'in' && m.personId === a.personId);
    if (f?.followUp && !wrote) {
      const [who] = await db.sql<{ first_name: string | null; org: string | null; full_name: string | null }>`
        select p.first_name, p.org_raw as org, u.full_name
          from orbit.people p join orbit.users u on u.id = p.user_id where p.id = ${a.personId}::uuid`;
      const words = fillFunnelText(f.followUp, {
        first: who?.first_name,
        company: who?.org,
        link: typeof st.settings?.scheduling_link === 'string' ? st.settings.scheduling_link : undefined,
        signOff: (who?.full_name ?? '').split(/\s+/)[0] || undefined,
      });
      await db.sql`update orbit.drafts set body = ${words}, plan = null where id = ${draft.id}::uuid and status = 'draft'`;
    }
  }
  return 'none';
}

/** The cadence.user job (§9.3). */
export async function runCadence(s: Services, userId: string): Promise<CadenceSummary> {
  const db = s.db;
  const now = s.now();
  // a send a dead worker left half done is settled first, so nothing below waits behind it
  const recovered = await recoverStuckSends(s, userId);
  const st = await loadCadence(db, userId, now, await sourcesFor(db, userId, offeredOf(s.env)));
  const out: CadenceSummary = {
    quiet: false,
    actions: 0,
    drafted: 0,
    approved: 0,
    moved: 0,
    queued: 0,
    skipped: 0,
    recovered,
  };
  const q = st.input.settings.quietUntil;
  if (q && now.getTime() < new Date(q).getTime()) return { ...out, quiet: true };
  const actions = cadenceActions(st.input);
  out.actions = actions.length;
  const pending = (
    chatId: string | undefined,
    personId: string | undefined,
    kinds: string[],
    sinceMs: number,
  ) =>
    st.input.drafts.some(
      (d) =>
        kinds.includes(d.kind) &&
        (chatId ? d.chatId === chatId : d.personId === personId) &&
        (['draft', 'approved', 'scheduled', 'sending'].includes(d.status) ||
          now.getTime() - new Date(d.createdAt).getTime() < sinceMs),
    );

  for (const a of actions) {
    try {
      if (a.kind === 'send_due' && a.draftId) {
        const id = await s.queue.enqueue({
          kind: 'send.draft',
          userId,
          payload: { draftId: a.draftId },
          dedupeKey: `send:${a.draftId}`,
        });
        if (id !== null) out.queued++;
        continue;
      }
      if (a.kind === 'stage_timer' && a.chatId && a.toStage) {
        await moveChat(db, userId, a.chatId, a.toStage, a.reason, now);
        out.moved++;
        continue;
      }
      if (a.kind === 'went_quiet' || !a.personId || !a.draftKind) {
        out.skipped++;
        continue;
      }
      const chat = a.chatId ? st.chatsById.get(a.chatId) : undefined;
      if (a.kind === 'bump' && pending(a.chatId, a.personId, ['bump'], 2 * DAY)) {
        out.skipped++;
        continue;
      }
      // a reply that asked the student something holds the bumps until they answer (plan 29 §B2.3)
      if (a.kind === 'bump' && st.awaitingStudent.has(a.personId)) {
        out.skipped++;
        continue;
      }
      if (a.kind === 'thank_you' && pending(a.chatId, a.personId, ['thank_you'], 7 * DAY)) {
        out.skipped++;
        continue;
      }
      if (a.kind === 'nurture' && pending(undefined, a.personId, ['nurture', 'reengage'], 7 * DAY)) {
        out.skipped++;
        continue;
      }
      const channel = chat?.outreachChannel === 'linkedin' ? 'linkedin' : 'gmail';
      const req: ComposeRequest = {
        userId,
        personId: a.personId,
        kind: a.draftKind,
        channel,
        goalId: a.goalId ?? null,
        chatId: a.chatId ?? null,
        reason: a.reason,
        actor: 'agent',
        orbitStarted: true,
      };
      // nobody waits on a follow-up: the model's turn goes through Message Batches when it can (plan 35 C2), and
      // the draft and the ladder below run when the answer comes (batchJobs.ts `compose.cadence`)
      const b = await composeDraftBatched(s, req, {
        handler: 'compose.cadence',
        dedupeKey: `cadence:${userId}:${a.personId}:${a.draftKind}:${a.chatId ?? ''}`,
      });
      if (b.batched) {
        if (b.duplicate) out.skipped++;
        else out.batched = (out.batched ?? 0) + 1;
        continue;
      }
      const { draft } = b.result;
      out.drafted++;
      st.input.drafts.push({
        id: draft.id,
        personId: draft.person_id,
        chatId: draft.chat_id ?? undefined,
        kind: draft.kind as MessageKind,
        status: 'draft',
        createdAt: now.toISOString(),
      });
      const step = await cadenceLadder(
        s,
        userId,
        st,
        { draftKind: a.draftKind, goalId: a.goalId ?? null, personId: a.personId },
        channel,
        draft,
      );
      if (step === 'approved') out.approved++;
      else if (step === 'capped') out.skipped++;
    } catch (e) {
      if (e instanceof HttpError) {
        out.skipped++;
        continue;
      }
      throw e;
    }
  }
  return out;
}
