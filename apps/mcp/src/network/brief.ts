/**
 * Today's cards. The ones the app raised are kept on the server and shown as they are; when the app has not been opened
 * today, the same rules (@orbit/core generateCandidates, selectForBrief) are run here over the same rows, so the
 * assistant and the Today page agree. Nothing is stored: opening the app builds its own, with the same keys.
 */
import {
  type ActionItem,
  type CalendarEvent,
  type Candidate,
  type CoffeeChat,
  type EmailMessage,
  generateCandidates,
  heuristicSignal,
  isQuietDay,
  type PersonFact,
  type Recommendation,
  scoreCandidate,
  selectForBrief,
  type TargetCompany,
  todayKey,
  type UserSettings,
} from '@orbit/core';
import { PULL_BY_NAME, shapeRow } from '../../../../supabase/functions/orbit-api/tables.ts';
import type { Db } from '../db.ts';
import type { World } from './world.ts';

const DAY = 86_400_000;
type Row = Record<string, unknown>;

export interface TodayCard {
  key: string;
  kind: string;
  personId?: string;
  reason: string;
  draftId?: string;
  score: number;
}

/** Rows of one synced table in the shape the app holds them, without empty fields. */
async function rows<T>(db: Db, table: string, where: string, params: unknown[]): Promise<T[]> {
  const t = PULL_BY_NAME.get(table)!;
  const omit = (t.omit ?? []).map((c) => ` - '${c}'`).join('');
  const got = await db.query<{ row: Row }>(
    `select to_jsonb(t)${omit} as row from orbit.${table} t where t.user_id = $1::uuid and ${where}`,
    params,
  );
  return got.map(
    (g) => Object.fromEntries(Object.entries(shapeRow(t, g.row)).filter(([, v]) => v !== null)) as T,
  );
}

type Stored = {
  dedupe_key: string;
  kind: string;
  person_id: string | null;
  reason_text: string;
  status: string;
  draft: string | null;
  score: number;
  open: boolean;
  decided_at: Date | null;
};

export async function todayCards(db: Db, userId: string, w: World, now: Date): Promise<TodayCard[]> {
  const at = now.toISOString();
  const [[user], stored] = await Promise.all([
    db.sql<{ timezone: string | null; settings: Row | null; onboarding: Row | null }>`
      select timezone, settings, onboarding from orbit.users where id = ${userId}::uuid`,
    db.sql<Stored>`
      select dedupe_key, kind, person_id, reason_text, status, coalesce(draft_id, draft_ref)::text as draft,
             priority_score as score, decided_at,
             ((status = 'pending' and expires_at > ${at}::timestamptz)
               or (status = 'snoozed' and snoozed_until <= ${at}::timestamptz)) and deferred is not true as open
        from orbit.suggestions
       where user_id = ${userId}::uuid and deleted_at is null and updated_at > ${at}::timestamptz - interval '120 days'`,
  ]);
  const tz = user?.timezone ?? undefined;
  const open = stored
    .filter((s) => s.open)
    .map(
      (s): TodayCard => ({
        key: s.dedupe_key,
        kind: s.kind,
        ...(s.person_id ? { personId: s.person_id } : {}),
        reason: s.reason_text,
        ...(s.draft ? { draftId: s.draft } : {}),
        score: Number(s.score),
      }),
    );
  const [briefed] = await db.sql<{ ok: boolean }>`
    select true as ok from orbit.briefs
     where user_id = ${userId}::uuid and kind <> 'recap' and brief_date = ${todayKey(now, tz)}::date
       and deleted_at is null limit 1`;
  // the app made today's cards already: those are today's cards
  if (briefed) return open.sort((a, b) => b.score - a.score);

  const [chats, events, actionItems, targetCompanies, recs, facts, sent, inbound, talked] = await Promise.all(
    [
      rows<CoffeeChat>(db, 'chats', 'true', [userId]),
      rows<CalendarEvent>(db, 'calendar_events', `t.end_at > $2::timestamptz - interval '60 days'`, [
        userId,
        at,
      ]),
      rows<ActionItem>(db, 'action_items', `t.deleted_at is null and t.status = 'open'`, [userId]),
      rows<TargetCompany & { orgId?: string }>(db, 'target_companies', 't.deleted_at is null', [userId]),
      rows<Recommendation & { score?: number }>(db, 'recommendations', 't.person_id is not null', [userId]),
      rows<PersonFact>(
        db,
        'facts',
        't.deleted_at is null and t.person_id in (select c.person_id from orbit.chats c where c.user_id = $1::uuid)',
        [userId],
      ),
      db.sql<{ person_id: string | null; kind: string; sent_at: Date }>`
      select person_id, kind, sent_at from orbit.drafts
       where user_id = ${userId}::uuid and status = 'sent' and sent_at > ${at}::timestamptz - interval '30 days'`,
      // the newest message from each person on the pipeline
      rows<EmailMessage>(
        db,
        'messages',
        `t.id in (select distinct on (m.from_person_id) m.id from orbit.messages m
                  join orbit.chats c on c.person_id = m.from_person_id and c.user_id = m.user_id
                 where m.user_id = $1::uuid and m.direction <> 'out' and not coalesce(m.is_automated, false)
                 order by m.from_person_id, m.sent_at desc)`,
        [userId],
      ),
      db.sql<{ person_id: string; last: Date }>`
      select person_id, last_contact_at as last from orbit.tie_scores
       where user_id = ${userId}::uuid and last_contact_at is not null`,
    ],
  );
  const own = (user?.settings ?? {}) as Row;
  const settings = {
    userId,
    briefTimeLocal: '07:00',
    briefChannels: ['in_app'],
    quietDays: Array.isArray(own.quiet_days) ? own.quiet_days : [],
    weeklyOutreachTarget: typeof own.weekly_target === 'number' ? own.weekly_target : 4,
    dailySendCapGmail: 15,
    dailySendCapLinkedin: 10,
    perPersonCooldownHours: 72,
    maxBumps: typeof own.max_bumps === 'number' ? own.max_bumps : 2,
    tonePreset: 'warm',
    warmUpEnabled: true,
  } as UserSettings;
  const byPerson = new Map(inbound.map((m) => [m.fromPersonId, m]));
  const lastInboundByChat = new Map<string, EmailMessage>();
  for (const c of chats) {
    const m = byPerson.get(c.personId);
    if (!m) continue;
    const read = m.signal
      ? undefined
      : heuristicSignal(m.bodyText ?? '', 'inbound', new Date(m.sentAt), {
          timeZone: tz,
          awaitingAnswer: true,
        });
    const full = read
      ? { ...m, signal: read.signal, signalConfidence: read.confidence, extraction: read.extraction }
      : m;
    if (full.signal !== 'out_of_office') lastInboundByChat.set(c.id, full);
  }
  const factsByPerson = new Map<string, PersonFact[]>();
  for (const f of facts) factsByPerson.set(f.personId, [...(factsByPerson.get(f.personId) ?? []), f]);
  const dismissCounts = new Map<string, number>();
  for (const s of stored)
    if (
      s.status === 'dismissed' &&
      s.decided_at &&
      now.getTime() - new Date(s.decided_at).getTime() < 60 * DAY
    ) {
      const k = `${s.kind}:${s.person_id ?? ''}`;
      dismissCounts.set(k, (dismissCounts.get(k) ?? 0) + 1);
    }
  const weekStart = new Date(now);
  weekStart.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  weekStart.setHours(0, 0, 0, 0);
  const firsts = sent.filter((d) => /first_touch/.test(d.kind) && new Date(d.sent_at) >= weekStart);
  const cands: Candidate[] = generateCandidates({
    userId,
    now,
    settings,
    people: w.people,
    chats: chats.filter((c) => !c.archivedAt),
    lastInboundByChat,
    events,
    actionItems,
    factsByPerson,
    targetCompanies: targetCompanies.map((t) => ({ ...t, organizationId: t.organizationId ?? t.orgId })),
    // what Find people found is kept in the same table without a score; those are not suggestions from the network
    recommendations: recs.filter((r) => typeof r.score === 'number'),
    dismissCounts,
    outreachSentThisWeek: firsts.length,
    outreachSentToday: firsts.filter((d) => todayKey(new Date(d.sent_at), tz) === todayKey(now, tz)).length,
    setupDoneAt: text(user?.onboarding?.completedAt ?? user?.onboarding?.completed_at),
    freeSlotsIso: [],
    recentlyContacted: new Set(sent.map((d) => d.person_id).filter((x): x is string => !!x)),
    timezone: tz,
    lastConversationByPerson: new Map(talked.map((x) => [x.person_id, new Date(x.last).toISOString()])),
  });
  // a card the student sent, did, dismissed or put off is decided, whoever raises it again
  const decided = new Set(
    stored.filter((s) => !s.open && !['pending', 'expired'].includes(s.status)).map((s) => s.dedupe_key),
  );
  const have = new Set(open.map((c) => c.key));
  const fresh = selectForBrief(
    cands.filter((c) => !decided.has(c.dedupeKey) && !have.has(c.dedupeKey)),
    dismissCounts,
    7,
    {
      orgOf: (id) => {
        const p = w.people.get(id);
        return p?.currentOrganizationId ?? p?.currentOrganizationRaw;
      },
      quiet: isQuietDay(now, settings, tz),
    },
  );
  // a card kept from before stays only while its rule still says so
  const still = new Set(cands.map((c) => c.dedupeKey));
  return [
    ...open.filter((c) => still.has(c.key) || c.draftId),
    ...fresh.map(
      (c): TodayCard => ({
        key: c.dedupeKey,
        kind: c.kind,
        ...(c.personId ? { personId: c.personId } : {}),
        reason: c.reasonText,
        score: scoreCandidate(c, dismissCounts),
      }),
    ),
  ].sort((a, b) => b.score - a.score);
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
