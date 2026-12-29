/**
 * Replies (§8, plan 29 §B2.3): the list of inbound replies to the user's outreach, a reply drafted in their voice
 * (with free slots when they want to meet), and the next step per class, from the one class table in core
 * (`REPLY_NEXT_ACTION`): `maybeAutoReply` closes what should close (a decline: the chat declined and the student
 * told; an unsubscribe also marks do not contact) and raises Needs you for a question (no draft until the student answers). It drafts an
 * answer on its own only for someone in a group the student wrote to with Send to many, whose funnel has its own
 * words; every draft waits for the student's press, since Orbit never sends on its own (`autonomyAllows` says no).
 * `answerReply` takes the student's one line for a question and drafts the reply around it.
 */

import { funnelFor, funnelReply, type ReplyFunnel } from '@orbit/core/email/funnel';
import { holdsQuestion, REPLY_NEXT_ACTION } from '@orbit/core/email/nextAction';
import type { ReplyClass } from '@orbit/core/email/replyClass';
import { autonomyAllows } from '@orbit/core/safety/rules';
import type { ReplyItem } from '@orbit/core/server/api';
import { stripQuotedReply } from '@orbit/core/text/email';
import type { ClaudeResult } from '../claude.ts';
import {
  type ComposeFrozen,
  type ComposeRequest,
  type ComposeResult,
  composeDraft,
  composeDraftBatched,
  composeFromBatch,
  loadReplyMessage,
  type OnWords,
} from '../compose/compose.ts';
import type { DraftMeta, DraftRow } from '../compose/drafts.ts';
import type { ComposeOutput } from '../compose/prompts.ts';
import type { Db } from '../db.ts';
import { HttpError } from '../http.ts';
import { isColdPitchPerson } from '../ingest/coldPitch.ts';
import { firstNameOf, iso, num } from '../rows.ts';
import { type AgentConfig, makeServices, type Services } from '../services.ts';
import { moveChat } from '../slots/slots.ts';
import { NO_SOURCES, type SourcesInUse } from '../sources/states.ts';
import { mailIfAway, raiseCard, settleCard } from './cards.ts';

export const REPLY_WINDOW_DAYS = 30;

/** The dedupe key of the Needs you card for one reply. */
export const needsYouKey = (messageId: string) => `needs_you:${messageId}`;

/**
 * Replies to the student's own outreach, newest first, last 30 days: only conversations the student wrote in before the
 * message came (a cold pitch or a connection note is inbox mail, never a reply), one row per conversation (its latest
 * classified message, with how many came in the window), with the person, their face and any draft answering it.
 */
export async function listReplies(
  db: Db,
  userId: string,
  now: Date,
  src: SourcesInUse = NO_SOURCES,
): Promise<ReplyItem[]> {
  const rows = await db.sql<{
    id: string;
    thread_external_id: string;
    from_person_id: string | null;
    display_name: string | null;
    org_raw: string | null;
    org_name: string | null;
    from_addr: string | null;
    provider: 'gmail' | 'linkedin';
    reply_class: ReplyClass;
    reply_confidence: number | null;
    sent_at: Date;
    snippet: string | null;
    body_text: string | null;
    extraction: Record<string, unknown> | null;
    answer: string | null;
    draft_id: string | null;
    outcome: string | null;
    offered: { draftId: string; slots: unknown } | null;
    photo_url: string | null;
    linkedin_url: string | null;
    n: number;
  }>`
    select * from (
    select m.id, p.photo_url, p.linkedin_url,
           row_number() over (partition by m.thread_id order by m.sent_at desc) as rn,
           (count(*) over (partition by m.thread_id))::int as n, t.external_id as thread_external_id, m.from_person_id, p.display_name, p.org_raw, o.name as org_name,
           m.from_addr, m.provider, m.reply_class, m.reply_confidence, m.sent_at, m.snippet, m.body_text, m.extraction,
           m.answer,
           (select d.id from orbit.drafts d
             where d.user_id = m.user_id and d.ask->>'replyToMessageId' = m.id::text
               and d.status not in ('discarded', 'cancelled')
             order by d.created_at desc limit 1) as draft_id,
           (select d.outcome from orbit.drafts d
             where d.user_id = m.user_id and d.status = 'sent' and d.replied_at = m.sent_at
               and d.person_id = m.from_person_id
             order by d.sent_at desc limit 1) as outcome,
           (select jsonb_build_object('draftId', d.id, 'slots', coalesce(d.offered_slots, d.ask->'slots'))
              from orbit.drafts d
             where d.user_id = m.user_id and d.status = 'sent' and d.person_id = m.from_person_id
               and d.sent_at <= m.sent_at and (d.offered_slots is not null or d.ask->'slots' is not null)
             order by d.sent_at desc limit 1) as offered
      from orbit.messages m
      join orbit.threads t on t.id = m.thread_id
      left join orbit.people p on p.id = m.from_person_id
      left join orbit.organizations o on o.id = p.org_id
     where m.user_id = ${userId}::uuid and m.direction = 'in' and m.reply_class is not null
       and m.provider <> all(${src.excluded.providers}::text[])
       and (p.id is null or orbit.person_in_use(p.sources, p.source_account, ${src.hidden}::text[]))
       -- a cold pitch answered with a quick no is not a reply to the student's outreach
       and (p.id is null or p.cold_pitch->>'verdict' is distinct from 'pitch')
       and m.sent_at >= ${new Date(now.getTime() - REPLY_WINDOW_DAYS * 86_400_000)}::timestamptz
       and exists (
         select 1 from orbit.messages o
          where o.thread_id = m.thread_id and o.user_id = m.user_id and o.direction = 'out' and o.sent_at < m.sent_at)
    ) x
     where rn = 1
     order by sent_at desc
     limit 100`;
  return rows.map((r) => ({
    messageId: r.id,
    threadId: r.thread_external_id,
    personId: r.from_person_id,
    personName: r.display_name ?? r.from_addr?.split('@')[0] ?? 'Someone',
    photoUrl: r.photo_url ?? null,
    linkedinUrl: r.linkedin_url ?? null,
    count: num(r.n) || 1,
    company: r.org_name ?? r.org_raw ?? null,
    channel: r.provider,
    replyClass: r.reply_class,
    confidence: num(r.reply_confidence),
    receivedAt: iso(r.sent_at)!,
    snippet: (r.snippet ?? r.body_text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
    draftId: r.draft_id,
    question: questionOf(r.extraction, r.body_text ?? r.snippet ?? ''),
    answer: r.answer,
    outcome: (r.outcome as ReplyItem['outcome']) ?? null,
    offered:
      r.offered && Array.isArray(r.offered.slots) && r.offered.slots.length
        ? {
            draftId: r.offered.draftId,
            slots: r.offered.slots.filter((x): x is string => typeof x === 'string'),
          }
        : null,
  }));
}

/** The question a reply asked, from the classifier's extraction, else the first sentence ending in a question mark. */
export function questionOf(extraction: Record<string, unknown> | null, text: string): string | null {
  const llm = (extraction?.llm as { question?: string | null } | undefined)?.question;
  if (typeof llm === 'string' && llm.trim()) return llm.trim();
  const own = extraction?.question;
  if (typeof own === 'string' && own.trim()) return own.trim();
  const body = stripQuotedReply(text);
  const sentence = body
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .find((s) => s.endsWith('?'));
  return sentence ?? (holdsQuestion(body) ? body.trim().slice(0, 200) : null);
}

/** The compose request for a reply to one inbound message. Throws HttpError when no reply is drafted. */
function replyRequest(
  m: Awaited<ReturnType<typeof loadReplyMessage>>,
  userId: string,
  actor: 'user' | 'agent',
  brief?: string,
): ComposeRequest {
  if (m.reply_class === 'unsubscribe')
    throw new HttpError(409, 'unsubscribe', 'they asked not to be contacted; no reply is drafted');
  if (!m.from_person_id) throw new HttpError(409, 'unknown_sender', 'Orbit does not know who sent this yet');
  return {
    userId,
    personId: m.from_person_id,
    kind: 'reply',
    channel: m.provider,
    replyToMessageId: m.id,
    actor,
    ...(brief ? { brief } : {}),
  };
}

/** The group's own words for an interested reply, filled in for this person; none when the group leaves it to Orbit. */
async function groupWords(db: Db, userId: string, personId: string): Promise<string | undefined> {
  const [u] = await db.sql<{
    full_name: string | null;
    settings: Record<string, unknown>;
    first_name: string | null;
    org: string | null;
  }>`
    select u.full_name, u.settings, p.first_name, p.org_raw as org
      from orbit.users u join orbit.people p on p.user_id = u.id and p.id = ${personId}::uuid
     where u.id = ${userId}::uuid`;
  const funnel = funnelFor(u?.settings?.reply_funnels as ReplyFunnel[] | undefined, personId);
  if (!u || !funnel) return undefined;
  return funnelReply(funnel, {
    first: u.first_name,
    company: u.org,
    link: typeof u.settings?.scheduling_link === 'string' ? u.settings.scheduling_link : undefined,
    signOff: (u.full_name ?? '').split(/\s+/)[0] || undefined,
  });
}

/** Whether the message a draft answers asks something the group's own words would not answer. */
async function asksMore(db: Db, userId: string, messageId: string | undefined): Promise<boolean> {
  if (!messageId) return false;
  const [m] = await db.sql<{ body_text: string | null }>`
    select body_text from orbit.messages where id = ${messageId}::uuid and user_id = ${userId}::uuid`;
  return !!m?.body_text && holdsQuestion(m.body_text);
}

/** A reply in the user's voice to one inbound message (§8.3). */
export async function draftReply(
  s: Services,
  userId: string,
  messageId: string,
  actor: 'user' | 'agent' = 'user',
  o: { onWords?: OnWords } = {},
): Promise<ComposeResult> {
  const m = await loadReplyMessage(s.db, userId, messageId);
  return composeDraft(s, replyRequest(m, userId, actor), o);
}

/**
 * Whether Orbit may act on a reply without being asked. `theirOutreach`: the student wrote in this conversation before
 * the message came. `drafts`: the person is in a group the student wrote to with Send to many, whose funnel has its
 * own words (plan 38), the only time a reply is drafted without being asked. The assist and autopilot modes and the
 * "answer simple replies" switch are gone: a level or switch stored from before counts for nothing.
 */
export async function draftsOnItsOwn(
  db: Db,
  userId: string,
  m: { id: string; thread_id: string; sent_at: Date | string; from_person_id: string | null },
): Promise<{ theirOutreach: boolean; drafts: boolean }> {
  const [r] = await db.sql<{ wrote: boolean; settings: Record<string, unknown> | null }>`
    select (select settings from orbit.users where id = ${userId}::uuid) as settings,
           exists (
             select 1 from orbit.messages o
              where o.thread_id = ${m.thread_id}::uuid and o.user_id = ${userId}::uuid and o.direction = 'out'
                and o.sent_at < ${new Date(m.sent_at)}::timestamptz) as wrote`;
  const inFunnel =
    !!m.from_person_id &&
    !!funnelFor(r?.settings?.reply_funnels as ReplyFunnel[] | undefined, m.from_person_id);
  return { theirOutreach: !!r?.wrote, drafts: inFunnel };
}

/** Classes that get a draft answer without being asked: the class table's rows with `drafts` (plan 29 §B2.3). */
export const DRAFT_CLASSES: ReadonlySet<ReplyClass> = new Set(
  (Object.keys(REPLY_NEXT_ACTION) as ReplyClass[]).filter((c) => REPLY_NEXT_ACTION[c].drafts),
);

export type AutoReplyOutcome =
  | { action: 'none'; reason: string }
  | { action: 'unsubscribed' }
  | { action: 'closed'; reason: 'decline' }
  | { action: 'needs_you'; suggestionId: string }
  | { action: 'drafted'; draftId: string; reasons: string[] }
  /** the answer is written through Message Batches (plan 35 C2); batchJobs.ts carries on from here when it comes */
  | { action: 'batched' };

/**
 * After a reply is classified (classify.message calls this, and funnel.reply for interested and scheduling): the
 * class table's next step. Unsubscribe and decline close the person's chats and tell the student (only an
 * unsubscribe marks do not contact and cancels their drafts); a question raises Needs you and drafts nothing; a class with a draft gets
 * one when the person is in a Send to many group (unless the message was read from the user's history, before Orbit;
 * a newer message in the thread retires the untouched draft answering an earlier one). Nothing is ever approved or
 * sent here: the draft waits for the student. Idempotent per message.
 */
export async function maybeAutoReply(
  db: Db,
  userId: string,
  messageId: string,
  deps: {
    services?: Services;
    config?: AgentConfig;
    now?: () => Date;
    /** the message was read from the user's history (a backfill): an unsubscribe counts, nothing is drafted */
    history?: boolean;
  } = {},
): Promise<AutoReplyOutcome> {
  const s = deps.services ?? makeServices(deps.config ?? { env: {} }, { db, now: deps.now });
  const now = s.now();
  const m = await loadReplyMessage(db, userId, messageId);
  const cls = m.reply_class as ReplyClass | null;
  if (!cls) return { action: 'none', reason: 'not_classified' };
  const step = REPLY_NEXT_ACTION[cls];
  // someone who only pitched the student is never a card, a draft or a closing note (ingest/coldPitch.ts)
  if (m.from_person_id && (await isColdPitchPerson(db, userId, m.from_person_id, now)))
    return { action: 'none', reason: 'cold_pitch' };

  if (cls === 'decline' || cls === 'unsubscribe') {
    if (m.from_person_id) await closeOnReply(s, userId, m.id, m.from_person_id, cls, now, deps.history);
    return cls === 'unsubscribe' ? { action: 'unsubscribed' } : { action: 'closed', reason: 'decline' };
  }
  if (!m.from_person_id) return { action: 'none', reason: 'unknown_sender' };
  // it came before Orbit: the user dealt with it then, or can ask for a draft from the replies list
  if (deps.history) return { action: 'none', reason: 'history' };
  const own = await draftsOnItsOwn(db, userId, m);
  // a cold pitch or a connection note: the student never wrote to them, so it is inbox mail with nothing to act on
  if (!own.theirOutreach) return { action: 'none', reason: 'not_their_outreach' };

  if (step.action === 'needs_you') {
    const [full] = await db.sql<{
      body_text: string | null;
      snippet: string | null;
      extraction: unknown;
      answer: string | null;
    }>`
      select body_text, snippet, extraction, answer from orbit.messages where id = ${m.id}::uuid`;
    // answered already: the answer drafts the reply (answerReply did, or does now)
    if (full?.answer) return { action: 'none', reason: 'answered' };
    const id = await raiseNeedsYou(s, userId, {
      messageId: m.id,
      personId: m.from_person_id,
      question:
        questionOf(
          full?.extraction as Record<string, unknown> | null,
          full?.body_text ?? full?.snippet ?? '',
        ) ?? 'They asked you something.',
      now,
    });
    return { action: 'needs_you', suggestionId: id };
  }
  // thanks needs no answer beyond the table's acknowledgement; an out-of-office is followed up by cadence after the
  // return date; "other" waits for the student to ask
  if (!step.drafts) return { action: 'none', reason: `class ${cls}` };
  // drafts are the student's choice: nothing is drafted until they tap Draft reply or ask the chat, except for a
  // Send to many group, whose funnel has its words ready
  if (!own.drafts) return { action: 'none', reason: 'not_asked' };

  const [existing] = await db.sql<DraftRow>`
    select * from orbit.drafts
     where user_id = ${userId}::uuid and ask->>'replyToMessageId' = ${m.id}
       and status not in ('discarded', 'cancelled')
     order by created_at desc limit 1`;
  let draft: DraftRow;
  if (existing) {
    if (existing.status !== 'draft') return { action: 'none', reason: 'answered' };
    draft = existing;
  } else {
    // one answer per conversation: a newer message in the thread retires the draft answering an earlier one, unless
    // the user already changed it (an edit moves updated_at on)
    await db.sql`
      update orbit.drafts d set status = 'cancelled', cancel_reason = 'superseded'
       where d.user_id = ${userId}::uuid and d.kind = 'reply' and d.status = 'draft'
         and d.updated_at < d.created_at + interval '2 seconds'
         and d.ask->>'replyToMessageId' in (
           select id::text from orbit.messages
            where user_id = ${userId}::uuid and thread_id = ${m.thread_id}::uuid and id <> ${m.id}::uuid)`;
    // nobody is waiting on an answer the student did not ask for: written at half price within the day (plan 35 C2)
    try {
      // what the group says to an interested person is what the student wants said; it goes with the answer to
      // anything else they asked (keepForStudent puts the words in as they are when there is nothing else)
      const words =
        cls === 'interested' && (await asksMore(db, userId, m.id))
          ? await groupWords(db, userId, m.from_person_id)
          : undefined;
      const r = await composeDraftBatched(s, replyRequest(m, userId, 'agent', words), {
        handler: 'compose.auto_reply',
        payload: { messageId: m.id, cls },
        dedupeKey: `reply:${m.id}`,
      });
      if (r.batched) return { action: 'batched' };
      draft = r.result.draft;
    } catch (e) {
      if (e instanceof HttpError) return { action: 'none', reason: e.code };
      throw e;
    }
  }
  return keepForStudent(s, userId, draft, cls);
}

/**
 * A batched auto reply's answer (batchJobs.ts): skipped (`null`, the answer unused) when a newer message came in the
 * thread since, someone already answered, or the person is no longer to be written to; otherwise the draft is
 * written from the answer and kept for the student (`keepForStudent`) as it would have been then.
 */
export async function autoReplyFromBatch(
  s: Services,
  userId: string,
  payload: { messageId: string; cls: ReplyClass; req: ComposeRequest; frozen?: ComposeFrozen },
  answer: () => Promise<ClaudeResult<ComposeOutput>>,
): Promise<AutoReplyOutcome | null> {
  const db = s.db;
  const m = await loadReplyMessage(db, userId, payload.messageId);
  const [state] = await db.sql<{ newer: boolean; answered: boolean; dnc: boolean }>`
    select exists (select 1 from orbit.messages o
                    where o.user_id = ${userId}::uuid and o.thread_id = ${m.thread_id}::uuid and o.id <> ${m.id}::uuid
                      and o.sent_at > ${new Date(m.sent_at)}::timestamptz) as newer,
           exists (select 1 from orbit.drafts d
                    where d.user_id = ${userId}::uuid and d.ask->>'replyToMessageId' = ${m.id}
                      and d.status not in ('discarded', 'cancelled')) as answered,
           coalesce((select do_not_contact from orbit.people where id = ${m.from_person_id}::uuid), false) as dnc`;
  if (!state || state.newer || state.answered || state.dnc) return null;
  try {
    const draft = (await composeFromBatch(s, payload.req, payload.frozen, await answer())).draft;
    return keepForStudent(s, userId, draft, payload.cls);
  } catch (e) {
    if (e instanceof HttpError) return { action: 'none', reason: e.code };
    throw e;
  }
}

/**
 * A reply draft Orbit wrote without being asked, kept for the student: an interested reply from someone in a Send to
 * many group gets that group's words (the booking link, or the student's own), not three times (plan 38 §G); one that
 * also asked something gets the answer and those words in one message. It is never approved here. Orbit never sends on its own (AUTO_SENDS_ALLOWED in core): `autonomyAllows` says no to every
 * message, whatever autonomy level, "answer simple replies" switch or pause a student has stored from before.
 */
export async function keepForStudent(
  s: Services,
  userId: string,
  draft: DraftRow,
  cls: ReplyClass,
): Promise<AutoReplyOutcome> {
  const db = s.db;
  const words = cls === 'interested' ? await groupWords(db, userId, draft.person_id) : undefined;
  if (words && words !== draft.body) {
    // a reply that also asked something keeps the answer Orbit wrote around the group's words, as long as the link
    // they are there for is in it; a template cannot answer, so it is the group's words as they are
    const links = words.match(/https?:\/\/\S+/g) ?? [];
    const answers =
      draft.generated_by === 'llm' &&
      links.every((l) => draft.body.includes(l.replace(/[.,)]+$/, ''))) &&
      (await asksMore(db, userId, draft.ask?.replyToMessageId));
    if (!answers) {
      const [kept] = await db.sql<DraftRow>`
        update orbit.drafts set body = ${words}, ask = coalesce(ask, '{}'::jsonb) - 'slots', plan = null
         where id = ${draft.id}::uuid and status = 'draft' returning *`;
      if (kept) draft = kept;
    }
  }
  const verdict = autonomyAllows({
    kind: 'reply',
    channel: draft.channel,
    personId: draft.person_id,
    subject: draft.subject,
    body: draft.body,
  });
  return { action: 'drafted', draftId: draft.id, reasons: verdict.reasons };
}

/**
 * A decline or an unsubscribe (plan 29 §B2.3): their chats move to declined and the student is told through a card.
 * Only an explicit request to stop (`unsubscribe`) marks the person do not contact and cancels every unsent draft to
 * them: "no thanks" or "not now" is one reading of one reply, so the drafts and the flag are left alone, and the move
 * to Declined is one they can take back. Nothing written before the reply goes out either way: the send path cancels
 * a message older than their reply (`replied`). A reply read from the history still closes, but raises no card: it
 * was dealt with before Orbit.
 */
export async function closeOnReply(
  s: Services,
  userId: string,
  messageId: string,
  personId: string,
  cls: 'decline' | 'unsubscribe',
  now: Date,
  history = false,
): Promise<void> {
  const db = s.db;
  const reason = cls === 'unsubscribe' ? 'asked not to be contacted' : 'declined';
  const [p] = await db.sql<{
    display_name: string;
    first_name: string | null;
    org_raw: string | null;
    org_name: string | null;
    do_not_contact: boolean;
  }>`
    select p.display_name, p.first_name, p.org_raw, o.name as org_name, p.do_not_contact
      from orbit.people p left join orbit.organizations o on o.id = p.org_id
     where p.id = ${personId}::uuid and p.user_id = ${userId}::uuid`;
  if (!p) return;
  if (cls === 'unsubscribe' && !p.do_not_contact) {
    await db.sql`update orbit.people set do_not_contact = true where id = ${personId}::uuid and user_id = ${userId}::uuid`;
    await db.sql`
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      values (${userId}::uuid, 'agent', 'person.do_not_contact', 'people', ${personId}, ${{ source: 'reply', reply_class: cls }}::jsonb)`;
  }
  // only an explicit request to stop cancels what waits for them. After a plain no every draft stays as it is, and
  // nothing written before their reply goes out: the send path holds it back on its own (`replied`)
  if (cls === 'unsubscribe')
    await db.sql`
      update orbit.drafts set status = 'cancelled', cancel_reason = ${cls}
       where user_id = ${userId}::uuid and person_id = ${personId}::uuid
         and status in ('draft', 'approved', 'scheduled')`;
  const chats = await db.sql<{ id: string; goal_id: string | null }>`
    select id, goal_id from orbit.chats where user_id = ${userId}::uuid and person_id = ${personId}::uuid
       and archived_at is null`;
  for (const c of chats) await moveChat(db, userId, c.id, 'declined', reason, now);
  if (history) return;
  const company = p.org_name ?? p.org_raw ?? null;
  await raiseCard(db, userId, {
    kind: 'needs_you',
    dedupeKey: `closed:${messageId}`,
    reasonText:
      cls === 'unsubscribe'
        ? `${p.display_name} asked to stop. Moved to Declined and marked do not contact.`
        : `${p.display_name} said no. Moved to Declined.`,
    personId,
    chatId: chats[0]?.id ?? null,
    messageId,
    signals: { replyClass: cls, closed: true },
    payload: { replyClass: cls, closed: true, personName: p.display_name, company },
    priority: 0.6,
    now,
    notify: {
      kind: 'reply_received',
      title: `${p.display_name} ${cls === 'unsubscribe' ? 'asked to stop' : 'declined'}`,
      link: `/people/${personId}`,
    },
  });
}

/** Needs you (plan 29 §B2.3): the card with the question, a notification, and the email when the app is closed. */
export async function raiseNeedsYou(
  s: Services,
  userId: string,
  p: { messageId: string; personId: string; question: string; now: Date },
): Promise<string> {
  const [person] = await s.db.sql<{
    display_name: string;
    first_name: string | null;
    org_raw: string | null;
    photo_url: string | null;
  }>`
    select display_name, first_name, org_raw, photo_url from orbit.people where id = ${p.personId}::uuid`;
  const name = person?.display_name ?? 'They';
  const first = person
    ? firstNameOf({ first_name: person.first_name, display_name: person.display_name })
    : 'They';
  const [chat] = await s.db.sql<{ id: string }>`
    select id from orbit.chats where user_id = ${userId}::uuid and person_id = ${p.personId}::uuid and archived_at is null
     order by updated_at desc limit 1`;
  const question = p.question.replace(/\s+/g, ' ').trim().slice(0, 300);
  const id = await raiseCard(s.db, userId, {
    kind: 'needs_you',
    dedupeKey: needsYouKey(p.messageId),
    reasonText: `${name} asked: "${question}" What should I say?`,
    personId: p.personId,
    chatId: chat?.id ?? null,
    messageId: p.messageId,
    signals: { replyClass: 'question' },
    payload: { question, personName: name, replyClass: 'question' },
    priority: 0.85,
    now: p.now,
    notify: {
      kind: 'reply_received',
      title: `${first} asked one thing`,
      body: 'Answer it in one line and Orbit drafts the reply.',
      link: '/inbox?tab=needs_you',
    },
  });
  await mailIfAway(s, userId, {
    personFirstName: first,
    person: person && { name, photoUrl: person.photo_url },
    now: p.now,
  }).catch(() => undefined);
  return id;
}

/**
 * POST /replies/answer (plan 29 §B2.3): the student's one line answers what a reply asked. The answer is kept on the
 * message, the Needs you card is done, any draft still asking for it is retired, and the reply is drafted around the
 * answer (the compose prompt carries it; the template writes it in). Never sent on its own: the draft waits for the
 * student's approval, with the answer shown in place.
 */
export async function answerReply(
  s: Services,
  userId: string,
  req: { draftId?: string; messageId?: string; answer: string },
): Promise<ComposeResult> {
  const db = s.db;
  const answer = req.answer.replace(/\s+/g, ' ').trim();
  if (!answer) throw new HttpError(400, 'bad_request', 'an answer is needed');
  if (answer.length > 600) throw new HttpError(400, 'bad_request', 'keep the answer under 600 characters');
  let messageId = req.messageId;
  if (!messageId && req.draftId) {
    const [d] = await db.sql<{ ask: DraftMeta | null }>`
      select ask from orbit.drafts where id = ${req.draftId}::uuid and user_id = ${userId}::uuid`;
    if (!d) throw new HttpError(404, 'not_found', 'no such draft');
    messageId = d.ask?.replyToMessageId;
  }
  if (!messageId) throw new HttpError(400, 'bad_request', 'draftId or messageId is required');
  const m = await loadReplyMessage(db, userId, messageId);
  if (!m.from_person_id) throw new HttpError(409, 'unknown_sender', 'Orbit does not know who sent this yet');
  const now = s.now();
  await db.sql`
    update orbit.messages set answer = ${answer}, answered_at = ${now}::timestamptz
     where id = ${m.id}::uuid and user_id = ${userId}::uuid`;
  // the drafts written without the answer step aside, unless the student made one their own, for the one written around it
  await db.sql`
    update orbit.drafts set status = 'cancelled', cancel_reason = 'answered'
     where user_id = ${userId}::uuid and status = 'draft' and ask->>'replyToMessageId' = ${m.id}
       and (cardinality(needs) > 0 or body ~ '\\[ASK USER'
            or (ask ? 'question' and body is not distinct from body_original))`;
  await settleCard(db, userId, needsYouKey(m.id), 'done', now);
  await db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${userId}::uuid, 'user', 'reply.answer', 'messages', ${m.id}, ${{ chars: answer.length }}::jsonb)`;
  return draftReply(s, userId, m.id, 'user');
}
