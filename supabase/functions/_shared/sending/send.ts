/**
 * Approval and sending (§8.3–8.5, §14.6, §16.3).
 *
 * Approve: the user's approval binds the exact words (messageHash in the audit log). A draft with [ASK USER: …]
 * cannot be approved; LinkedIn needs `confirm: true` from a tap, recorded as a fresh approval that the send checks
 * is at most 15 minutes old; nothing on LinkedIn is ever scheduled or auto-sent.
 *
 * Approve, by level (16 §8.3, plan 29 §B4): at level 0 the student sends, so an approval without a time goes out at
 * once; at level 1 or 2 (the goal's level when it has one) it is scheduled for the recipient's next send window.
 *
 * Send: claimed with one `update … set status = 'sending' where status = 'approved' returning *`, so two workers or
 * two taps send once. Before the provider call: the review window (`review_until`) and the pause
 * (`autopilot_paused_until`) put it back in the queue a little later; a newer inbound message cancels it
 * (`replied`); the hard rules (`checkSend`) hold or forbid it; what Orbit approved itself must pass the voice check
 * (and, for a first message, the judge) or it falls back to approval as "didn't sound like you"; the cap table in
 * core (`SEND_CAPS`: Gmail 15 and LinkedIn 10 a day by hand, 30 sales first touches, 5 on Orbit's own, invites 15 a
 * day and 60 a week, or the student's own lower limit) pushes it to the next window. Afterwards: sent_at, provider_message_id, the chat moves,
 * and the audit log records it (`draft.sent`, or `draft.auto_sent` for one Orbit approved itself). A 429 or 5xx
 * hands it back as approved for the queue to retry.
 *
 * The owner's stop buttons (switches.ts, Settings → Launch): while `sends` is off nothing goes out at all, and while
 * `auto_sends` is off nothing Orbit approved itself does. A held email stays approved and queued (`sends_paused`,
 * `auto_sends_paused`), is looked at again every few minutes and at once when the owner turns the switch back on,
 * and is still claimed by one job only, so it is neither lost nor sent twice. A LinkedIn, Instagram or X message goes
 * only on a fresh tap, so one stopped by `sends` goes back to a draft for the student to send again.
 *
 * Instagram (plan 43 §4 "Sending") follows LinkedIn's rule: every message needs the student's tap, confirmed within
 * 15 minutes, never sent on Orbit's own, at most INSTAGRAM_PER_DAY a day. It goes out from the student's own account
 * through Unipile, paid from the account's rolling budget as the student's own request, and is written as an outbound
 * message in the personal lane at once (the touch), keyed so the webhook's copy of it is not stored twice.
 *
 * X (plan 43 §5 "Sending") follows the same rule: the student's tap, confirmed within 15 minutes, never on Orbit's
 * own, at most X_PER_DAY a day. `sendXMessage` first checks that the person accepts DMs from the student
 * (`receives_your_dm`) and charges both reads to the student's X budget; the sent DM is written in the personal lane
 * at once (the touch).
 *
 * Messages (`imessage`): a draft moved to Messages is the student's handoff. The server keeps it but never sends it:
 * approving one is refused, and a send job that finds one holds it as a draft.
 *
 * Instagram and X go out only while the source is offered and on for the student (`sourceIsOn`); otherwise the draft
 * waits with the source's note, as the Off state pauses it.
 */
import { FIRST_TOUCH_KINDS } from '@orbit/core/drafts/compose';
import { placeholderIn } from '@orbit/core/drafts/validate';
import { cancelIfReplied } from '@orbit/core/pipeline/cadence';
import { checkSend, messageHash, type SafetyViolation, SEND_CAPS } from '@orbit/core/safety/rules';
import type { DraftApproveRequest, ServerDraft } from '@orbit/core/server/api';
import { VOICE_HOLD_REASON } from '@orbit/core/style/voice';
import type { CoffeeChat } from '@orbit/core/types';
import { firstTouchSendGate } from '../autopilot/plan.ts';
import { historyWith } from '../compose/compose.ts';
import { type DraftMeta, type DraftRow, draftById, loadDraft, toServerDraft } from '../compose/drafts.ts';
import { askUserMarkers } from '../compose/prompts.ts';
import { nextSendWindow } from '../compose/window.ts';
import { base64url } from '../crypto.ts';
import type { Db } from '../db.ts';
import { HttpError } from '../http.ts';
import { breakerHolds, goalPaused, tripBreaker } from '../replies/breaker.ts';
import { iso } from '../rows.ts';
import type { Services } from '../services.ts';
import { moveChat } from '../slots/slots.ts';
import { SocialBudgetSpent, SocialSignInNeeded } from '../social/adapter.ts';
import { fillChatWords, storeSocialChat } from '../social/chats.ts';
import { adapterFor, connectedAccount } from '../social/factory.ts';
import { InstagramCallFailed } from '../social/instagram.ts';
import { attachedAccount } from '../social/lookup.ts';
import { sendXMessage, X_SEND_REASONS } from '../social/x/send.ts';
import { sourceIsOn } from '../sources/states.ts';
import { draftNote } from '../sources/switch.ts';
import { checkBuiltAddress, keepRealEmail } from '../sourcing/ondemand.ts';
import {
  AUTO_SENDS_PAUSED,
  actionOn,
  SENDS_PAUSED,
  SENDS_PAUSED_TAP,
  SWITCH_RECHECK_SEC,
} from '../switches.ts';
import { recordDraftEdit, voiceGate } from '../voice/voice.ts';
import { validZone, zonedTime } from '../zones.ts';
import { draftFiles } from './files.ts';
import { buildMime } from './mime.ts';
import {
  gmailSend,
  gmailSentCopy,
  gmailThreadHasNewerInbound,
  linkedinSend,
  type SendOutcome,
} from './transport.ts';

/** A LinkedIn send needs the user's tap on that message within this window. */
export const LINKEDIN_CONFIRM_MS = 15 * 60_000;
/** Instagram messages a day, every one a tap (plan 43 §4). */
export const INSTAGRAM_PER_DAY = 10;
/** X messages a day, every one a tap (plan 43 §5). */
export const X_PER_DAY = 10;
/** The channels where every message needs the student's own tap, and nothing goes on Orbit's own. */
const TAP_CHANNELS: ReadonlySet<string> = new Set(['linkedin', 'instagram', 'x']);
const isTap = (channel: string) => TAP_CHANNELS.has(channel);
const channelName = (channel: string) =>
  channel === 'instagram' ? 'Instagram' : channel === 'x' ? 'X' : 'LinkedIn';
/** What the student is told when they try to have the server send a draft that goes by Messages. */
export const IMESSAGE_HANDOFF_TEXT = 'Texts go from Messages on your Mac. Open it in Messages to send it.';
/** A send held by the pause is looked at again this often, until the pause ends. */
export const PAUSE_RECHECK_SEC = 15 * 60;
/** A draft still 'sending' this long after its claim was left by a worker that died mid-send. */
export const STUCK_SENDING_MS = 10 * 60_000;
/** How long a send Gmail could not confirm keeps waiting to ask Gmail before the student is asked to check. */
export const UNCONFIRMED_WAIT_MS = 2 * 60 * 60_000;

type UserRow = Record<string, unknown> & {
  email: string;
  full_name: string | null;
  first_name: string | null;
  timezone: string;
  autonomy_level: number;
  settings: Record<string, unknown>;
};

async function loadUser(db: Db, userId: string): Promise<UserRow | undefined> {
  const [u] = await db.sql<UserRow>`
    select email, full_name, first_name, timezone, autonomy_level, settings from orbit.users where id = ${userId}::uuid`;
  return u;
}

/** The level a draft runs at: its goal's, when the goal has one, else the student's (16 §8.3). */
async function effectiveLevel(db: Db, goalId: string | null, userLevel: number): Promise<number> {
  if (goalId) {
    const [g] = await db.sql<{ autonomy_level: number | null }>`
      select autonomy_level from orbit.goals where id = ${goalId}::uuid`;
    if (g?.autonomy_level !== null && g?.autonomy_level !== undefined) return Number(g.autonomy_level);
  }
  return Number(userLevel) || 0;
}

/** ISO text in settings that is still ahead of `now`, else undefined. */
function aheadOf(settings: Record<string, unknown>, key: string, now: Date): Date | undefined {
  const v = settings?.[key];
  if (typeof v !== 'string') return undefined;
  const t = new Date(v);
  return Number.isNaN(t.getTime()) || t.getTime() <= now.getTime() ? undefined : t;
}

/** The student's own daily limit for a channel, never above the cap table. */
function ownCap(settings: Record<string, unknown>, key: string, tableCap: number): number {
  const v = Number(settings?.[key]);
  return Number.isFinite(v) && v >= 1 ? Math.min(Math.floor(v), tableCap) : tableCap;
}

const hashOf = (d: Pick<DraftRow, 'channel' | 'subject' | 'body'>) =>
  messageHash({ channel: d.channel, subject: d.subject, body: d.body });

async function audit(
  db: Db,
  userId: string,
  actor: 'user' | 'agent' | 'system',
  action: string,
  draftId: string,
  details: Record<string, unknown>,
) {
  await db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${userId}::uuid, ${actor}, ${action}, 'drafts', ${draftId}, ${details}::jsonb)`;
}

async function goalKindOf(db: Db, goalId: string | null): Promise<string | null> {
  if (!goalId) return null;
  const [g] = await db.sql<{ kind: string }>`select kind from orbit.goals where id = ${goalId}::uuid`;
  return g?.kind ?? null;
}

async function postalAddress(db: Db, userId: string): Promise<string> {
  const [u] = await db.sql<{ settings: Record<string, unknown> }>`
    select settings from orbit.users where id = ${userId}::uuid`;
  const v = u?.settings?.postal_address;
  return typeof v === 'string' ? v.trim() : '';
}

/** A sales first touch on Gmail is commercial email: it needs the postal address and the opt-out footer. */
async function salesFirstTouch(db: Db, d: DraftRow): Promise<boolean> {
  return (
    d.channel === 'gmail' &&
    FIRST_TOUCH_KINDS.has(d.kind as never) &&
    (await goalKindOf(db, d.goal_id)) === 'sales'
  );
}

// ---- approve ---------------------------------------------------------------------------------------------------

export async function approveDraft(
  s: Services,
  userId: string,
  req: Partial<DraftApproveRequest>,
): Promise<ServerDraft> {
  const db = s.db;
  // a message the student wrote in the app: kept as their draft first, so this tap sends it like any other
  if (req.write) await keepWrittenDraft(db, userId, req);
  let d = await loadDraft(db, userId, req.draftId);
  if (d.status === 'sending' || d.status === 'sent') return toServerDraft(d);
  // a draft the student stopped themselves (an undo) can be approved again; one Orbit cancelled cannot
  const undone = d.status === 'cancelled' && d.cancel_reason === 'user';
  if (!['draft', 'approved', 'scheduled', 'failed'].includes(d.status) && !undone)
    throw new HttpError(409, 'not_approvable', `a ${d.status} draft cannot be approved`);
  // the words as the student left them (plan 29 §B2.4): approved as edited, and the edit kept for the voice
  if (req.body !== undefined || req.subject !== undefined) d = await applyEdit(db, d, req);
  const text = `${d.subject ?? ''}\n${d.body}`;
  const needs = askUserMarkers(text);
  const gap = needs.length ? undefined : placeholderIn(text);
  if (needs.length || gap)
    throw new HttpError(
      409,
      'needs_input',
      `fill in what the draft asks for first: ${needs.length ? needs.join('; ') : gap}`,
    );
  const [p] = await db.sql<{ do_not_contact: boolean; timezone: string | null }>`
    select do_not_contact, timezone from orbit.people where id = ${d.person_id}::uuid`;
  if (p?.do_not_contact) throw new HttpError(409, 'do_not_contact', 'they asked not to be contacted');
  // a draft moved to Messages is the student's to send from Messages: the server never sends it
  if ((d.channel as string) === 'imessage') throw new HttpError(409, 'handoff_only', IMESSAGE_HANDOFF_TEXT);
  if (isTap(d.channel) && req.confirm !== true)
    throw new HttpError(
      409,
      'needs_confirmation',
      `every ${channelName(d.channel)} message needs your tap to send`,
    );
  if ((await salesFirstTouch(db, d)) && !(await postalAddress(db, userId)))
    throw new HttpError(
      409,
      'needs_postal_address',
      'add a postal address in Settings before the first sales email',
    );

  const now = s.now();
  const u = await loadUser(db, userId);
  const level = await effectiveLevel(db, d.goal_id, u?.autonomy_level ?? 0);
  let sendAt: Date;
  if (isTap(d.channel)) sendAt = now;
  else if (req.sendAt) {
    const t = new Date(req.sendAt);
    if (Number.isNaN(t.getTime())) throw new HttpError(400, 'bad_request', 'sendAt must be an ISO time');
    sendAt = t.getTime() < now.getTime() ? now : t;
  } else if (level >= 1) {
    // level 1 (16 §8.3): one tap schedules the send for the recipient's next window
    const tz = validZone(p?.timezone) ?? validZone(u?.timezone) ?? 'America/New_York';
    sendAt = new Date(nextSendWindow(now, tz, d.channel, s.random).notBefore);
  } else {
    // level 0: the student sends, so approving is sending, after the undo window when the app asks for one
    const undoSec = Math.max(0, Math.min(60, Math.floor(Number(req.undoSec) || 0)));
    sendAt = new Date(now.getTime() + undoSec * 1000);
  }
  const [row] = await db.sql<DraftRow>`
    update orbit.drafts set status = 'approved', send_at = ${sendAt}::timestamptz, error = null,
                            cancel_reason = null, autonomy_level = ${level}::smallint
     where id = ${d.id}::uuid and user_id = ${userId}::uuid
       and (status in ('draft', 'approved', 'scheduled', 'failed') or (status = 'cancelled' and cancel_reason = 'user'))
    returning *`;
  if (!row) return toServerDraft((await draftById(db, d.id))!);
  await recordDraftEdit(db, row).catch(() => false);
  const hash = hashOf(row);
  await audit(db, userId, 'user', 'draft.approve', row.id, {
    hash,
    send_at: iso(sendAt),
    channel: row.channel,
    level,
  });
  if (isTap(row.channel)) await audit(db, userId, 'user', 'draft.confirm', row.id, { hash });

  if (sendAt.getTime() <= now.getTime()) {
    try {
      await sendDraft(s, row.id);
    } catch (e) {
      if (!(e instanceof SendRetry)) throw e;
      // the provider is busy: the queue tries again in a minute
      await s.queue.enqueue(
        {
          kind: 'send.draft',
          userId,
          payload: { draftId: row.id },
          dedupeKey: `send:${row.id}:retry:${iso(now)}`,
        },
        { delaySec: 60 },
      );
    }
  } else {
    await s.queue.enqueue(
      {
        kind: 'send.draft',
        userId,
        payload: { draftId: row.id },
        dedupeKey: `send:${row.id}:${iso(sendAt)}`,
      },
      { delaySec: Math.ceil((sendAt.getTime() - now.getTime()) / 1000) },
    );
  }
  return toServerDraft((await draftById(db, row.id))!);
}

/** `generated_by` on a draft the student wrote themselves in the app: their words, never Orbit's. */
export const WRITTEN_BY_STUDENT = 'user';

/**
 * A message the student wrote in the app (on a person's page, in Drafts) that the server does not hold: kept as their
 * draft under the id the app gave it, so the tap that carries it sends it through the same checks, limits and accounts
 * as a draft Orbit composed. Only LinkedIn (on its tap, `confirm`) and email are written this way, and only for one of
 * the student's own people. An email goes to the person's address: one the student typed fills it in when Orbit had
 * none, and one that differs is refused, never sent somewhere the student did not see. A draft the server already
 * holds is left as it is, except the student's own words a rule stopped last time: this tap is a new try, checked
 * afresh as it goes.
 */
export async function keepWrittenDraft(
  db: Db,
  userId: string,
  req: Partial<DraftApproveRequest>,
): Promise<void> {
  const w = req.write;
  const id = req.draftId;
  if (!w || typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return;
  const email = w.channel === 'gmail';
  const [had] = await db.sql<{
    user_id: string;
    status: string;
    generated_by: string;
    cancel_reason: string | null;
  }>`select user_id, status, generated_by, cancel_reason from orbit.drafts where id = ${id}::uuid`;
  if (had) {
    if (
      had.user_id === userId &&
      had.generated_by === WRITTEN_BY_STUDENT &&
      had.status === 'cancelled' &&
      had.cancel_reason !== 'user' &&
      (req.confirm === true || email)
    )
      await db.sql`
        update orbit.drafts set status = 'draft', cancel_reason = null, error = null
         where id = ${id}::uuid and user_id = ${userId}::uuid and status = 'cancelled'`;
    // anyone else's id is not found below, as for any draft that is not the student's
    return;
  }
  if (w.channel !== 'linkedin' && !email)
    throw new HttpError(400, 'bad_request', 'write.channel is linkedin or gmail');
  if (!email && req.confirm !== true)
    throw new HttpError(409, 'needs_confirmation', 'every LinkedIn message needs your tap to send');
  const body = req.body;
  if (typeof body !== 'string' || !body.trim() || body.length > 20_000)
    throw new HttpError(400, 'bad_request', 'body must be the message, at most 20,000 characters');
  // someone merged into another person since is that person now
  const [p] = await db.sql<{ id: string; primary_email: string | null; email_confidence: string | null }>`
    select q.id, q.primary_email, q.email_confidence
      from orbit.people p join orbit.people q on q.id = coalesce(p.merged_into, p.id)
     where p.id = ${w.personId}::uuid and p.user_id = ${userId}::uuid and p.deleted_at is null`;
  if (!p) throw new HttpError(404, 'person_not_found', 'Orbit does not have this person on your account yet');
  let subject: string | null = null;
  if (email) {
    const to = w.to?.trim().toLowerCase();
    const theirs = p.primary_email?.trim().toLowerCase();
    // an address Orbit built, guessed or found invalid is not one to hold the student to: the one they wrote to
    // takes its place, and is theirs from now on
    const replaceable = !!to && !!theirs && to !== theirs && BUILT_OR_BAD.has(p.email_confidence ?? '');
    if (replaceable) await keepRealEmail(db, userId, p.id, w.to!);
    else if (to && theirs && to !== theirs)
      throw new HttpError(
        409,
        'recipient_differs',
        `Orbit has ${p.primary_email} for them, not ${w.to}. Change their email on their page, then send.`,
      );
    if (!to && !theirs) throw new HttpError(409, 'no_email', 'Orbit has no email address for them yet');
    // the address the student wrote to becomes theirs when Orbit had none
    if (to && !theirs)
      await db.sql`
        update orbit.people set primary_email = ${w.to!.trim()}
         where id = ${p.id}::uuid and user_id = ${userId}::uuid and primary_email is null`;
    const s = typeof req.subject === 'string' ? req.subject.trim() : '';
    if (s.length > 200) throw new HttpError(400, 'bad_request', 'subject must be at most 200 characters');
    // a new email needs a subject; a reply takes its thread's
    if (!s && !w.threadId) throw new HttpError(409, 'needs_subject', 'Add a subject line.');
    subject = s || null;
  }
  const [row] = await db.sql<{ id: string }>`
    insert into orbit.drafts (id, user_id, person_id, channel, kind, subject, body, thread_external_id, in_reply_to,
                              status, autonomy_level, generated_by)
    values (${id}::uuid, ${userId}::uuid, ${p.id}::uuid, ${w.channel}, ${w.kind}, ${subject}, ${body.trim()},
            ${email ? (w.threadId ?? null) : null}, ${email ? (w.inReplyTo ?? null) : null}, 'draft',
            0::smallint, ${WRITTEN_BY_STUDENT})
    on conflict (id) do nothing
    returning id`;
  if (row)
    await audit(db, userId, 'user', 'draft.write', id, {
      kind: w.kind,
      channel: w.channel,
      hash: messageHash({ channel: w.channel, subject, body: body.trim() }),
    });
}

/** An approval that carries the student's words: the body (and subject) as they left them, checked first. */
async function applyEdit(db: Db, d: DraftRow, req: Partial<DraftApproveRequest>): Promise<DraftRow> {
  const body = req.body === undefined ? d.body : req.body;
  if (typeof body !== 'string' || !body.trim() || body.length > 20_000)
    throw new HttpError(400, 'bad_request', 'body must be the message, at most 20,000 characters');
  const subject = req.subject === undefined ? d.subject : req.subject;
  if (subject !== null && (typeof subject !== 'string' || subject.length > 200))
    throw new HttpError(400, 'bad_request', 'subject must be text of at most 200 characters, or null');
  if (body.trim() === d.body.trim() && (subject ?? null) === (d.subject ?? null)) return d;
  const [row] = await db.sql<DraftRow>`
    update orbit.drafts set body = ${body.trim()}, subject = ${subject ?? null}
     where id = ${d.id}::uuid
       and (status in ('draft', 'approved', 'scheduled', 'failed') or (status = 'cancelled' and cancel_reason = 'user'))
     returning *`;
  return row ?? d;
}

export async function cancelDraft(db: Db, userId: string, draftId: unknown): Promise<ServerDraft> {
  const d = await loadDraft(db, userId, draftId);
  if (d.status === 'sending' || d.status === 'sent')
    throw new HttpError(409, 'too_late', 'it has already gone out');
  const [row] = await db.sql<DraftRow>`
    update orbit.drafts set status = 'cancelled', cancel_reason = 'user'
     where id = ${d.id}::uuid and status in ('draft', 'approved', 'scheduled', 'failed') returning *`;
  if (row) await audit(db, userId, 'user', 'draft.cancel', d.id, {});
  return toServerDraft(row ?? (await draftById(db, d.id))!);
}

export async function discardDraft(db: Db, userId: string, draftId: unknown): Promise<ServerDraft> {
  const d = await loadDraft(db, userId, draftId);
  if (d.status === 'sending' || d.status === 'sent')
    throw new HttpError(409, 'too_late', 'it has already gone out');
  const [row] = await db.sql<DraftRow>`
    update orbit.drafts set status = 'discarded'
     where id = ${d.id}::uuid and status in ('draft', 'approved', 'scheduled', 'failed', 'cancelled') returning *`;
  if (row) await audit(db, userId, 'user', 'draft.discard', d.id, {});
  return toServerDraft(row ?? (await draftById(db, d.id))!);
}

/** How an address was found when it is Orbit's own work or known to be wrong, never the student's or the person's. */
const BUILT_OR_BAD = new Set(['pattern', 'guess', 'invalid']);

// ---- send ------------------------------------------------------------------------------------------------------

export type SendResult =
  /** `addressUnconfirmed`: it went to an address Orbit built or guessed that no verifier could confirm */
  | { status: 'sent'; providerMessageId: string; addressUnconfirmed?: true }
  | { status: 'cancelled'; reason: string }
  | { status: 'held'; reason: string }
  | { status: 'failed'; error: string }
  | { status: 'skipped'; reason: string };

/** Thrown for a 429 or 5xx so the queue retries; the draft is approved again. */
export class SendRetry extends Error {
  constructor(code: string) {
    super(code);
    this.name = 'SendRetry';
  }
}

/** Sends one approved draft whose time has come. Safe to call twice: only one call claims it. */
export async function sendDraft(s: Services, draftId: string): Promise<SendResult> {
  const db = s.db;
  const now = s.now();
  const [d] = await db.sql<DraftRow>`
    update orbit.drafts set status = 'sending'
     where id = ${draftId}::uuid and status = 'approved'
       and (send_at is null or send_at <= ${new Date(now.getTime() + 1000)}::timestamptz)
    returning *`;
  if (!d) return { status: 'skipped', reason: 'not_claimed' };
  const userId = d.user_id;

  const settle = async (
    status: 'approved' | 'draft' | 'failed' | 'cancelled',
    fields: Record<string, unknown>,
  ) => {
    await db.sql`
      update orbit.drafts set status = ${status},
             error = ${(fields.error as string | undefined) ?? null},
             cancel_reason = ${(fields.cancel_reason as string | undefined) ?? null},
             send_at = coalesce(${(fields.send_at as Date | undefined) ?? null}::timestamptz, send_at)
       where id = ${d.id}::uuid`;
  };
  /** Back in the queue, approved as it was, to be looked at again at `at` (never dead-lettered: nothing failed). */
  const later = async (reason: string, at: Date) => {
    await settle('approved', { error: reason, send_at: at });
    await s.queue.enqueue(
      {
        kind: 'send.draft',
        userId,
        payload: { draftId: d.id },
        dedupeKey: `send:${d.id}:${reason}:${iso(at)}`,
      },
      { delaySec: Math.max(1, Math.ceil((at.getTime() - now.getTime()) / 1000)) },
    );
    await audit(db, userId, 'system', 'draft.hold', d.id, { reason, until: iso(at) });
    return { status: 'held' as const, reason };
  };

  /**
   * Held by one of the owner's stop buttons: approved as it was, looked at again in a few minutes (and at once when
   * the switch is turned back on, `resumePausedSends`). One audit row for the whole pause, not one per look.
   */
  const pausedByOrbit = async (reason: typeof SENDS_PAUSED | typeof AUTO_SENDS_PAUSED) => {
    const at = new Date(now.getTime() + SWITCH_RECHECK_SEC * 1000);
    await settle('approved', { error: reason, send_at: at });
    await s.queue.enqueue(
      {
        kind: 'send.draft',
        userId,
        payload: { draftId: d.id },
        dedupeKey: `send:${d.id}:${reason}:${iso(at)}`,
      },
      { delaySec: SWITCH_RECHECK_SEC },
    );
    if (d.error !== reason) await audit(db, userId, 'system', 'draft.hold', d.id, { reason });
    return { status: 'held' as const, reason };
  };

  // a draft that goes by Messages is never sent by the server (plan 43 §6): it waits for the student's handoff
  if ((d.channel as string) === 'imessage') {
    await settle('draft', { error: 'imessage_handoff' });
    await audit(db, userId, 'system', 'draft.hold', d.id, { reason: 'imessage_handoff' });
    return { status: 'held', reason: 'imessage_handoff' };
  }
  // the owner's stop button for every send: an email waits approved and goes when it is on again; a message that
  // needs a fresh tap (LinkedIn, Instagram, X) goes back to a draft, since nothing on those is ever sent later
  if (!(await actionOn(db, 'sends'))) {
    if (!isTap(d.channel)) return pausedByOrbit(SENDS_PAUSED);
    await settle('draft', { error: SENDS_PAUSED_TAP });
    await audit(db, userId, 'system', 'draft.hold', d.id, { reason: SENDS_PAUSED_TAP });
    return { status: 'held', reason: SENDS_PAUSED_TAP };
  }
  // Instagram and X go out only while the source is offered and on: otherwise the draft waits, as Off pauses it
  const channel = d.channel as string;
  if (channel === 'instagram' || channel === 'x') {
    const source = channel;
    const env = [
      ...(s.env.extraSources ?? []),
      ...(source === 'x' && s.env.x?.offered ? ['x' as const] : []),
    ];
    if (!(await sourceIsOn(db, userId, source, env))) {
      await settle('draft', { error: draftNote(source, 'off') });
      await audit(db, userId, 'system', 'draft.hold', d.id, { reason: 'source_off', source });
      return { status: 'held', reason: 'source_off' };
    }
  }
  // [ASK USER: …], or any other blank left for the user (one with its brackets deleted too), never goes out
  if (
    askUserMarkers(`${d.subject ?? ''}\n${d.body}`).length ||
    placeholderIn(`${d.subject ?? ''}\n${d.body}`)
  ) {
    await settle('draft', { error: 'needs_input' });
    return { status: 'held', reason: 'needs_input' };
  }

  // 0. the review window (plan 29 §B2.2): not before it, whoever approved
  const review = d.review_until ? new Date(d.review_until) : undefined;
  if (review && !Number.isNaN(review.getTime()) && review.getTime() > now.getTime())
    return later('review_window', review);

  // 1. a newer inbound message cancels it (§9.3)
  const [person] = await db.sql<{
    display_name: string;
    first_name: string | null;
    primary_email: string | null;
    title: string | null;
    headline: string | null;
    do_not_contact: boolean;
    linkedin_member_id: string | null;
    linkedin_slug: string | null;
    linkedin_connected_on: string | null;
    email_confidence: string | null;
    email_checked_at: Date | null;
  }>`
    select display_name, first_name, primary_email, title, headline, do_not_contact, linkedin_member_id,
           linkedin_slug, linkedin_connected_on, email_confidence, email_checked_at
      from orbit.people where id = ${d.person_id}::uuid`;
  if (!person) {
    await settle('failed', { error: 'no_person' });
    return { status: 'failed', error: 'no_person' };
  }
  const history = await historyWith(db, userId, d.person_id);
  const createdAt = iso(d.created_at)!;
  const replied = cancelIfReplied(
    { personId: d.person_id, createdAt },
    history.map((h) => ({
      personId: d.person_id,
      direction: h.direction,
      at: h.at,
      channel: 'email' as const,
    })),
  );
  let live: boolean | undefined;
  if (!replied.cancel && d.channel === 'gmail' && d.thread_external_id)
    live = await gmailThreadHasNewerInbound(s, userId, d.thread_external_id, new Date(createdAt));
  if (replied.cancel || live) {
    await settle('cancelled', { cancel_reason: 'replied' });
    await audit(db, userId, 'system', 'draft.cancel', d.id, { reason: 'replied' });
    return { status: 'cancelled', reason: 'replied' };
  }

  // 2. who approved these exact words
  const approvals = await db.sql<{
    actor: string;
    action: string;
    details: { hash?: string };
    created_at: Date;
  }>`
    select actor, action, details, created_at from orbit.audit_log
     where user_id = ${userId}::uuid and target_table = 'drafts' and target_id = ${d.id}
       and action in ('draft.approve', 'draft.confirm', 'draft.auto_approve', 'draft.send_unconfirmed')
     order by created_at desc`;
  // an earlier try may have gone out without Orbit hearing so: Gmail is asked for that copy before a second one
  const unconfirmed = approvals.some((a) => a.action === 'draft.send_unconfirmed');
  const hash = hashOf(d);
  const userApproved = approvals.some((a) => a.action === 'draft.approve' && a.details?.hash === hash);
  const agentApproved = approvals.some((a) => a.action === 'draft.auto_approve' && a.details?.hash === hash);
  const u = await loadUser(db, userId);
  if (!u) {
    await settle('failed', { error: 'no_user' });
    return { status: 'failed', error: 'no_user' };
  }
  // the owner's stop button for what Orbit sends on its own: it waits approved until the switch is on again
  if (agentApproved && !userApproved && !(await actionOn(db, 'auto_sends')))
    return pausedByOrbit(AUTO_SENDS_PAUSED);
  // the pause (plan 29 §B2.7): what Orbit chose a time for (its own approval, or a level 1 or 2 window) waits;
  // a level 0 tap is the student sending, and goes
  const paused = aheadOf(u.settings, 'autopilot_paused_until', now);
  if (paused && ((agentApproved && !userApproved) || Number(d.autonomy_level) >= 1))
    return later(
      'autopilot_paused',
      new Date(Math.min(paused.getTime(), now.getTime() + PAUSE_RECHECK_SEC * 1000)),
    );
  // the breaker's pause for this goal (plan 29 §B2.7): outreach Orbit approved itself waits as a draft until it is
  // lifted; a reply inside a live thread still goes
  if (agentApproved && !userApproved && breakerHolds(d.kind) && goalPaused(u.settings, d.goal_id, now)) {
    await settle('draft', { error: 'goal_paused' });
    await audit(db, userId, 'system', 'draft.hold', d.id, { reason: 'goal_paused', goalId: d.goal_id });
    return { status: 'held', reason: 'goal_paused' };
  }
  // an autopilot first message (plan 29 §B2.2, §B6): Orbit's own approval stands for it only once the first-message
  // rung is earned and while every condition about the person still holds; a tap in the evening batch is the
  // student's own approval and goes like any other
  const firstTouchStanding = d.auto_rung === 'first_touch' && agentApproved && !userApproved;
  if (firstTouchStanding) {
    const gate = await firstTouchSendGate(s, userId, d);
    if (!gate.go && 'later' in gate) return later(gate.later, gate.until);
    // someone who asked not to be contacted, or looks under 18, is never written to: cancelled, as the hard rules do
    if (!gate.go && (gate.rule === 'do_not_contact' || gate.rule === 'minor')) {
      await settle('cancelled', { cancel_reason: gate.rule });
      await audit(db, userId, 'system', 'draft.blocked', d.id, { rule: gate.rule });
      return { status: 'cancelled', reason: gate.rule };
    }
    if (!gate.go) {
      await settle('draft', { error: gate.hold });
      await audit(db, userId, 'system', 'draft.hold', d.id, { reason: gate.hold });
      return { status: 'held', reason: gate.hold };
    }
  }
  // LinkedIn is never sent on Orbit's own (plan 29 §B6): only a fresh tap below sends it
  if (isTap(d.channel) && agentApproved && !userApproved) {
    const reason = `${d.channel}_never_auto`;
    await settle('draft', { error: reason });
    await audit(db, userId, 'system', 'draft.hold', d.id, { reason });
    return { status: 'held', reason };
  }
  if (isTap(d.channel)) {
    const fresh = approvals.some(
      (a) =>
        a.action === 'draft.confirm' &&
        a.actor === 'user' &&
        a.details?.hash === hash &&
        now.getTime() - new Date(a.created_at).getTime() <= LINKEDIN_CONFIRM_MS,
    );
    if (!fresh) {
      const reason = `${d.channel}_needs_fresh_approval`;
      await settle('draft', { error: reason });
      await audit(db, userId, 'system', 'draft.hold', d.id, { reason });
      return { status: 'held', reason };
    }
  }
  if (!userApproved && !agentApproved) {
    await settle('draft', { error: 'not_approved' });
    return { status: 'held', reason: 'not_approved' };
  }

  // 3. hard rules (§14.6)
  const meta = (d.ask ?? {}) as DraftMeta;
  const violations: SafetyViolation[] = checkSend(
    { kind: d.kind as never, channel: d.channel, personId: d.person_id, subject: d.subject, body: d.body },
    {
      now,
      userEmails: [u.email],
      userName: u.full_name ?? u.first_name ?? '',
      recipient: {
        doNotContact: person.do_not_contact,
        title: person.title ?? undefined,
        headline: person.headline ?? undefined,
      },
      history,
      schedulingLink:
        typeof u.settings?.scheduling_link === 'string' ? u.settings.scheduling_link : undefined,
      offeredSlots: meta.slots,
      timeZone: u.timezone,
      approvedHash: userApproved ? hash : undefined,
    },
    // the earned rung is the student's standing approval of a first message, and nothing else it covers
  ).filter((v) => !(firstTouchStanding && v.rule === 'first_message_needs_approval'));
  const forbidden = violations.find((v) => v.kind === 'forbidden');
  if (forbidden) {
    await settle('cancelled', { cancel_reason: forbidden.rule });
    await audit(db, userId, 'system', 'draft.blocked', d.id, { rule: forbidden.rule });
    return { status: 'cancelled', reason: forbidden.rule };
  }
  if (violations.length) {
    // an agent approval does not cover anything a hard rule says needs the user
    await settle('draft', { error: `needs_approval:${violations.map((v) => v.rule).join(',')}` });
    return { status: 'held', reason: violations[0]!.rule };
  }
  if ((await salesFirstTouch(db, d)) && (!(await postalAddress(db, userId)) || !meta.footer)) {
    await settle('draft', { error: 'needs_postal_address' });
    return { status: 'held', reason: 'needs_postal_address' };
  }
  // 3b. the voice (plan 29 §B6): what Orbit approved itself must sound like the student, and a first message must
  // also pass the judge; otherwise it falls back to approval with the reason in their words
  if (agentApproved && !userApproved) {
    const gate = await voiceGate(s, u, d, { firstMessage: FIRST_TOUCH_KINDS.has(d.kind as never) });
    if (!gate.ok) {
      await settle('draft', { error: 'voice' });
      await audit(db, userId, 'system', 'draft.hold', d.id, {
        reason: 'voice',
        text: VOICE_HOLD_REASON,
        problems: gate.problems,
        ...(gate.score !== undefined ? { score: gate.score } : {}),
      });
      return { status: 'held', reason: 'voice' };
    }
  }

  // 4. caps (the table in core, or the student's own lower limit)
  const cap = await capReached(db, userId, d, now, u, agentApproved && !userApproved);
  if (cap) {
    const next = new Date(
      nextSendWindow(new Date(now.getTime() + 86_400_000), u.timezone, d.channel, s.random).notBefore,
    );
    await settle(isTap(d.channel) ? 'draft' : 'approved', { error: cap, send_at: next });
    await audit(db, userId, 'system', 'draft.hold', d.id, { reason: cap, until: iso(next) });
    return { status: 'held', reason: cap };
  }

  // 5. send
  let out: SendOutcome & { chatId?: string };
  let guessedAddress = false;
  if (d.channel === 'gmail') {
    if (!person.primary_email) {
      await settle('failed', { error: 'no_email' });
      return { status: 'failed', error: 'no_email' };
    }
    // an address Orbit built or guessed for a sourced person is verified once, here and not at search time (plan 35
    // C3); a bad one holds the message for the student instead of bouncing
    const address = await checkBuiltAddress(s, userId, {
      id: d.person_id,
      email: person.primary_email,
      confidence: person.email_confidence,
      checkedAt: person.email_checked_at,
    });
    if (address === 'invalid') {
      await settle('draft', { error: 'email_invalid' });
      await audit(db, userId, 'system', 'draft.hold', d.id, { reason: 'email_invalid' });
      return { status: 'held', reason: 'email_invalid' };
    }
    // still a guess (a server that takes any address, or nothing to check it with): it goes, and the result says so
    guessedAddress = address === 'unconfirmed';
    const copy = unconfirmed
      ? await gmailSentCopy(s, userId, {
          to: person.primary_email,
          draftId: d.id,
          since: new Date(createdAt),
          subject: d.subject,
          body: d.body,
        })
      : null;
    if (copy === undefined) {
      // Gmail cannot say whether the earlier try went: wait and ask again rather than risk a second copy, but not
      // forever (a Sent mail Orbit may not read, or one that keeps failing): after UNCONFIRMED_WAIT_MS it stops and
      // asks the student to look, so a send never stalls without a word
      const first = approvals
        .filter((a) => a.action === 'draft.send_unconfirmed')
        .reduce((t, a) => Math.min(t, new Date(a.created_at).getTime()), now.getTime());
      if (now.getTime() - first >= UNCONFIRMED_WAIT_MS) {
        await settle('failed', { error: 'gmail_unconfirmed' });
        await audit(db, userId, 'system', 'draft.failed', d.id, { error: 'gmail_unconfirmed' });
        return { status: 'failed', error: 'gmail_unconfirmed' };
      }
      await settle('approved', { error: 'send_unconfirmed' });
      throw new SendRetry('send_unconfirmed');
    }
    const subject = d.subject ?? (await threadSubject(db, userId, d.thread_external_id)) ?? '';
    const refs = d.in_reply_to ?? (await lastMessageId(db, userId, d.thread_external_id));
    // a friend's intro passed on (plan 29 §A4) carries the friend in cc, so the reply reaches them without the
    // contact's address ever crossing to them
    const forward = d.kind === 'forward_intro' ? (d.via as { cc?: string; ccName?: string } | null) : null;
    // the files attached to it (a resume); one that is gone stops the send rather than going without it
    const files = await draftFiles(db, userId, d.attachments);
    if (!files) {
      await settle('failed', { error: 'attachment_missing' });
      await audit(db, userId, 'system', 'draft.failed', d.id, { error: 'attachment_missing' });
      return { status: 'failed', error: 'attachment_missing' };
    }
    const mime = buildMime({
      from: u.email,
      fromName: u.full_name ?? undefined,
      to: person.primary_email,
      toName: person.display_name,
      ...(forward?.cc ? { cc: forward.cc, ccName: forward.ccName } : {}),
      subject: d.subject ? subject : subject && !/^re:/i.test(subject) ? `Re: ${subject}` : subject,
      body: d.body,
      inReplyTo: refs,
      references: refs,
      draftId: d.id,
      date: now,
      attachments: files,
    });
    out = copy
      ? { ok: true, providerMessageId: copy.id, threadId: copy.threadId }
      : await gmailSend(
          s,
          userId,
          base64url(new TextEncoder().encode(mime)),
          d.thread_external_id,
          files.length ? mime : undefined,
        );
  } else if (d.channel === ('instagram' as string)) {
    const ig = await instagramSend(s, userId, d, now);
    if (!ig.ok && !ig.retry && ig.error === 'instagram_busy') {
      await settle('draft', { error: ig.error });
      await audit(db, userId, 'system', 'draft.hold', d.id, { reason: ig.error });
      return { status: 'held', reason: ig.error };
    }
    out = ig;
  } else if (d.channel === ('x' as string)) {
    const x = await xSend(s, userId, d, now);
    // a refusal the student can act on (not accepting, the spending limit, slow down): back to a draft with it
    if (!x.ok && !x.retry && x.error !== 'x_not_connected' && x.error !== 'x_unconfigured') {
      await settle('draft', { error: x.error });
      await audit(db, userId, 'system', 'draft.hold', d.id, {
        reason: x.error,
        text: X_SEND_REASONS[x.error.replace(/^x_/, '') as keyof typeof X_SEND_REASONS] ?? undefined,
      });
      return { status: 'held', reason: x.error };
    }
    out = x;
  } else {
    const [acct] = await db.sql<{ external_account_id: string | null }>`
      select external_account_id from orbit.integration_accounts
       where user_id = ${userId}::uuid and provider = 'linkedin' and status = 'active'`;
    if (!acct?.external_account_id) {
      await settle('failed', { error: 'linkedin_not_connected' });
      return { status: 'failed', error: 'linkedin_not_connected' };
    }
    const chatId = d.thread_external_id ?? (await linkedinChatId(db, userId, d.person_id));
    const attendee = chatId
      ? null
      : await linkedinAttendee(db, userId, d.person_id, person.linkedin_member_id);
    const li = await linkedinSend(s, {
      accountId: acct.external_account_id,
      chatId,
      attendeeId: attendee,
      slug: person.linkedin_slug,
      connected: !!person.linkedin_connected_on,
      text: d.body,
      // connection requests have their own day and week (the cap table), counted as they go
      beforeInvite: () => inviteCapReached(db, userId, now),
    });
    if (li.ok && li.invited) await audit(db, userId, 'user', 'linkedin.invite', d.id, { at: iso(now) });
    // the member LinkedIn resolved is kept, so the next message needs no lookup
    if (li.ok && li.memberId && !person.linkedin_member_id)
      await db.sql`
        update orbit.people set linkedin_member_id = ${li.memberId}
         where id = ${d.person_id}::uuid and linkedin_member_id is null`.catch(() => undefined);
    out = li;
  }
  if (!out.ok) {
    // the provider may have taken it: remembered, so the next try looks for the copy before sending again
    if (out.ambiguous)
      await audit(db, userId, 'system', 'draft.send_unconfirmed', d.id, { error: out.error, at: iso(now) });
    // LinkedIn cannot be asked what went: never resent on Orbit's own, the student checks the chat and taps again
    if (out.retry && out.ambiguous && isTap(d.channel)) {
      const error = `${d.channel}_unconfirmed`;
      await settle('failed', { error });
      await audit(db, userId, 'system', 'draft.failed', d.id, { error, cause: out.error });
      return { status: 'failed', error };
    }
    if (out.retry) {
      await settle('approved', { error: out.error });
      throw new SendRetry(out.error);
    }
    await settle('failed', { error: out.error });
    await audit(db, userId, 'system', 'draft.failed', d.id, { error: out.error });
    // a Gmail send error trips the breaker for the goal (plan 29 §B2.7): nothing more goes on its own until the
    // student has looked
    if (d.channel === 'gmail')
      await tripBreaker(db, userId, {
        goalId: d.goal_id,
        reason: 'send_error',
        personId: d.person_id,
        personName: person.display_name,
        now,
      }).catch(() => undefined);
    return { status: 'failed', error: out.error };
  }

  // 6. record
  const threadId = out.chatId ?? out.threadId ?? d.thread_external_id;
  await db.sql`
    update orbit.drafts set status = 'sent', sent_at = ${now}::timestamptz, provider_message_id = ${out.providerMessageId},
                            thread_external_id = ${threadId ?? null}, error = null
     where id = ${d.id}::uuid`;
  // the record (plan 29 §B2.7): a send Orbit approved itself is `draft.auto_sent`, with the rung that earned it
  const auto = agentApproved && !userApproved;
  await audit(db, userId, auto ? 'agent' : 'user', auto ? 'draft.auto_sent' : 'draft.sent', d.id, {
    channel: d.channel,
    kind: d.kind,
    ...(auto ? { rung: d.auto_rung ?? d.kind, level: Number(d.autonomy_level) } : {}),
  });
  if (d.chat_id) await afterSend(db, userId, d, now);
  const via = d.via as { introRequestId?: string; friendAskId?: string } | null;
  if (d.kind === 'intro_request' && via?.introRequestId)
    await db.sql`update orbit.intro_requests set asked_at = ${now}::timestamptz where id = ${via.introRequestId}::uuid`;
  // the friend's forward went out: the ask on both students' lists says so (plan 29 §A4)
  if (d.kind === 'forward_intro' && via?.friendAskId)
    await db.sql`
      update orbit.friend_intro_asks set status = 'forwarded', forwarded_message_id = ${d.id}::uuid,
             answered_at = coalesce(answered_at, ${now}::timestamptz)
       where id = ${via.friendAskId}::uuid and friend_user_id = ${userId}::uuid`;
  return {
    status: 'sent',
    providerMessageId: out.providerMessageId,
    ...(guessedAddress ? { addressUnconfirmed: true as const } : {}),
  };
}

/** The chat after a send: last outbound, first outreach, bump count, and outreach_sent for a first message. */
async function afterSend(db: Db, userId: string, d: DraftRow, now: Date) {
  const [c] = await db.sql<{ stage: string; data: Partial<CoffeeChat> }>`
    select stage, data from orbit.chats where id = ${d.chat_id}::uuid`;
  if (!c) return;
  const at = now.toISOString();
  const data: Partial<CoffeeChat> = {
    ...c.data,
    lastOutboundAt: at,
    outreachChannel: (d.channel === 'gmail'
      ? 'email'
      : d.channel === ('instagram' as string)
        ? 'instagram'
        : d.channel === ('x' as string)
          ? 'x'
          : 'linkedin') as CoffeeChat['outreachChannel'],
  };
  if (!data.firstOutreachAt && d.kind !== 'forwardable_blurb' && d.kind !== 'intro_request')
    data.firstOutreachAt = at;
  if (d.kind === 'bump') data.bumpCount = (data.bumpCount ?? 0) + 1;
  await db.sql`update orbit.chats set data = ${data}::jsonb where id = ${d.chat_id}::uuid`;
  if (
    ['identified', 'warming'].includes(c.stage) &&
    d.kind !== 'forwardable_blurb' &&
    d.kind !== 'intro_request'
  )
    await moveChat(db, userId, d.chat_id!, 'outreach_sent', `${d.kind} sent`, now);
}

/**
 * The cap that stops this send, if any: the table in core (plan 29 §B2.1), or the student's own lower daily limit.
 * By hand: LinkedIn 10 a day, a sales goal's first touches by email 30 a day, every other email 15 a day. On Orbit's
 * own (`auto`): also at most 5 a day, and first messages 3 a day and 12 a week; LinkedIn never.
 */
async function capReached(
  db: Db,
  userId: string,
  d: DraftRow,
  now: Date,
  u: Pick<UserRow, 'timezone' | 'settings'>,
  auto: boolean,
): Promise<string | null> {
  const zone = validZone(u.timezone) ?? 'America/New_York';
  const key = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(now);
  const dayStart = zonedTime(key, 0, 0, zone);
  const weekStart = new Date(dayStart.getTime() - 6 * 86_400_000);
  // sends claimed earlier by another worker and not yet recorded count too, so two at once never pass a cap
  // together (the earlier claim goes first; the later one waits for the next window)
  const [f] = await db.sql<{ n: number; first: number }>`
    select count(*)::int as n,
           count(*) filter (where o.kind in ('first_touch', 'warm_first_touch', 'outreach'))::int as first
      from orbit.drafts o, orbit.drafts me
     where me.id = ${d.id}::uuid and o.user_id = ${userId}::uuid and o.status = 'sending'
       and o.channel = ${d.channel} and o.id <> me.id and (o.updated_at, o.id) < (me.updated_at, me.id)`;
  const inFlight = f?.n ?? 0;
  const inFlightFirst = f?.first ?? 0;
  if (auto) {
    if (isTap(d.channel)) return `${d.channel}_never_auto`;
    const [a] = await db.sql<{ day: number; week_first: number; day_first: number }>`
      select count(*) filter (where created_at >= ${dayStart}::timestamptz)::int as day,
             count(*) filter (where created_at >= ${dayStart}::timestamptz
                                and details->>'kind' in ('first_touch', 'warm_first_touch', 'outreach'))::int as day_first,
             count(*) filter (where details->>'kind' in ('first_touch', 'warm_first_touch', 'outreach'))::int as week_first
        from orbit.audit_log
       where user_id = ${userId}::uuid and action = 'draft.auto_sent' and created_at >= ${weekStart}::timestamptz`;
    if ((a?.day ?? 0) + inFlight >= SEND_CAPS.autoPerDay) return 'auto_daily_cap';
    if (FIRST_TOUCH_KINDS.has(d.kind as never)) {
      if ((a?.day_first ?? 0) + inFlightFirst >= SEND_CAPS.autoFirstTouchesPerDay)
        return 'auto_first_touch_daily_cap';
      if ((a?.week_first ?? 0) + inFlightFirst >= SEND_CAPS.autoFirstTouchesPerWeek)
        return 'auto_first_touch_weekly_cap';
    }
  }
  if (d.channel === 'linkedin') {
    const [r] = await db.sql<{ n: number }>`
      select count(*)::int as n from orbit.drafts
       where user_id = ${userId}::uuid and channel = 'linkedin' and status = 'sent'
         and sent_at >= ${dayStart}::timestamptz`;
    const cap = ownCap(u.settings, 'daily_send_cap_linkedin', SEND_CAPS.linkedinPerDay);
    return (r?.n ?? 0) + inFlight >= cap ? 'linkedin_daily_cap' : null;
  }
  if (d.channel === ('instagram' as string)) {
    const [r] = await db.sql<{ n: number }>`
      select count(*)::int as n from orbit.drafts
       where user_id = ${userId}::uuid and channel = 'instagram' and status = 'sent'
         and sent_at >= ${dayStart}::timestamptz`;
    const cap = ownCap(u.settings, 'daily_send_cap_instagram', INSTAGRAM_PER_DAY);
    return (r?.n ?? 0) + inFlight >= cap ? 'instagram_daily_cap' : null;
  }
  if (d.channel === ('x' as string)) {
    const [r] = await db.sql<{ n: number }>`
      select count(*)::int as n from orbit.drafts
       where user_id = ${userId}::uuid and channel = 'x' and status = 'sent'
         and sent_at >= ${dayStart}::timestamptz`;
    const cap = ownCap(u.settings, 'daily_send_cap_x', X_PER_DAY);
    return (r?.n ?? 0) + inFlight >= cap ? 'x_daily_cap' : null;
  }
  if (await salesFirstTouch(db, d)) {
    const [r] = await db.sql<{ n: number }>`
      select count(*)::int as n from orbit.drafts dr join orbit.goals g on g.id = dr.goal_id
       where dr.user_id = ${userId}::uuid and dr.channel = 'gmail' and dr.status = 'sent' and g.kind = 'sales'
         and dr.kind in ('first_touch', 'warm_first_touch', 'outreach') and dr.sent_at >= ${dayStart}::timestamptz`;
    return (r?.n ?? 0) + inFlightFirst >= SEND_CAPS.gmailSalesFirstTouchesPerDay
      ? 'gmail_sales_daily_cap'
      : null;
  }
  const [r] = await db.sql<{ n: number }>`
    select count(*)::int as n from orbit.drafts dr
     where dr.user_id = ${userId}::uuid and dr.channel = 'gmail' and dr.status = 'sent'
       and dr.sent_at >= ${dayStart}::timestamptz
       and not (dr.kind in ('first_touch', 'warm_first_touch', 'outreach')
                and exists (select 1 from orbit.goals g where g.id = dr.goal_id and g.kind = 'sales'))`;
  const cap = ownCap(u.settings, 'daily_send_cap_gmail', SEND_CAPS.gmailPerDay);
  return (r?.n ?? 0) + inFlight >= cap ? 'gmail_daily_cap' : null;
}

/**
 * Drafts left 'sending' by a worker that died between the claim and the record (the isolate's CPU or wall-clock
 * limit, a crash): an email goes back in the queue marked unconfirmed, so the next try asks Gmail for the copy first
 * and sends only if there is none; a LinkedIn message, which cannot be looked up, fails for the student to check.
 * Run from the hourly cadence scan. Returns how many were recovered.
 */
export async function recoverStuckSends(s: Services, userId: string): Promise<number> {
  const db = s.db;
  const now = s.now();
  const stuck = await db.sql<{ id: string; channel: string }>`
    select id, channel from orbit.drafts
     where user_id = ${userId}::uuid and status = 'sending'
       and updated_at < ${new Date(now.getTime() - STUCK_SENDING_MS)}::timestamptz`;
  let n = 0;
  for (const d of stuck) {
    const email = d.channel === 'gmail';
    const [row] = await db.sql<{ id: string }>`
      update orbit.drafts
         set status = ${email ? 'approved' : 'failed'},
             error = ${email ? 'send_interrupted' : `${d.channel}_unconfirmed`},
             send_at = case when ${email} then ${now}::timestamptz else send_at end
       where id = ${d.id}::uuid and status = 'sending'
         and updated_at < ${new Date(now.getTime() - STUCK_SENDING_MS)}::timestamptz
      returning id`;
    if (!row) continue;
    n++;
    await audit(db, userId, 'system', 'draft.send_unconfirmed', d.id, {
      error: 'send_interrupted',
      at: iso(now),
    });
    if (email)
      await s.queue.enqueue({
        kind: 'send.draft',
        userId,
        payload: { draftId: d.id },
        dedupeKey: `send:${d.id}:recover:${iso(now)}`,
      });
    else await audit(db, userId, 'system', 'draft.failed', d.id, { error: `${d.channel}_unconfirmed` });
  }
  return n;
}

/**
 * The owner turned `sends` or `auto_sends` back on: every send a switch was holding is due now and queued, so it
 * goes without waiting for its next look. One still held by the other switch is held again when its job runs.
 * Returns how many were queued.
 */
export async function resumePausedSends(db: Db, queue: Services['queue'], now: Date): Promise<number> {
  const rows = await db.sql<{ id: string; user_id: string }>`
    update orbit.drafts set send_at = ${now}::timestamptz
     where status = 'approved' and error in (${SENDS_PAUSED}, ${AUTO_SENDS_PAUSED})
    returning id, user_id`;
  for (const r of rows)
    await queue.enqueue({
      kind: 'send.draft',
      userId: r.user_id,
      payload: { draftId: r.id },
      dedupeKey: `send:${r.id}:resume:${iso(now)}`,
    });
  return rows.length;
}

/**
 * LinkedIn invites: 15 a day and 60 a week, counted from the audit log (invites go out only on a tap). Asked by
 * `sendDraft` just before a message goes as a connection request, which writes the `linkedin.invite` row it counts.
 */
export async function inviteCapReached(db: Db, userId: string, now: Date): Promise<string | null> {
  const [r] = await db.sql<{ day: number; week: number }>`
    select count(*) filter (where created_at >= ${new Date(now.getTime() - 86_400_000)}::timestamptz)::int as day,
           count(*)::int as week
      from orbit.audit_log
     where user_id = ${userId}::uuid and action = 'linkedin.invite'
       and created_at >= ${new Date(now.getTime() - 7 * 86_400_000)}::timestamptz`;
  if ((r?.day ?? 0) >= SEND_CAPS.linkedinInvitesPerDay) return 'linkedin_invite_daily_cap';
  if ((r?.week ?? 0) >= SEND_CAPS.linkedinInvitesPerWeek) return 'linkedin_invite_weekly_cap';
  return null;
}

async function threadSubject(
  db: Db,
  userId: string,
  threadExternalId: string | null,
): Promise<string | null> {
  if (!threadExternalId) return null;
  const [t] = await db.sql<{ subject: string | null }>`
    select subject from orbit.threads where user_id = ${userId}::uuid and external_id = ${threadExternalId}`;
  return t?.subject ?? null;
}

async function lastMessageId(
  db: Db,
  userId: string,
  threadExternalId: string | null,
): Promise<string | null> {
  if (!threadExternalId) return null;
  const [m] = await db.sql<{ rfc_message_id: string | null }>`
    select m.rfc_message_id from orbit.messages m join orbit.threads t on t.id = m.thread_id
     where t.user_id = ${userId}::uuid and t.external_id = ${threadExternalId} and m.rfc_message_id is not null
     order by m.sent_at desc limit 1`;
  return m?.rfc_message_id ?? null;
}

async function linkedinChatId(db: Db, userId: string, personId: string): Promise<string | null> {
  const [t] = await db.sql<{ external_id: string }>`
    select external_id from orbit.threads
     where user_id = ${userId}::uuid and provider = 'linkedin' and ${personId}::uuid = any(participant_person_ids)
     order by last_at desc nulls last limit 1`;
  return t?.external_id ?? null;
}

async function linkedinAttendee(
  db: Db,
  userId: string,
  personId: string,
  memberId: string | null,
): Promise<string | null> {
  const [i] = await db.sql<{ value_raw: string | null; value_norm: string }>`
    select value_raw, value_norm from orbit.person_identities
     where user_id = ${userId}::uuid and person_id = ${personId}::uuid and kind in ('unipile_attendee', 'linkedin_member')
     order by (kind = 'unipile_attendee') desc limit 1`;
  return i?.value_raw ?? i?.value_norm ?? memberId;
}

/**
 * One Instagram message from the student's own account, after their tap (plan 43 §4 "Sending"): into the one-to-one
 * chat they have with the person, or a new chat with the account attached to them. Paid from the account's rolling
 * budget as the student's own request; a full window holds it as a draft for the student to send again. The sent
 * message is written in the personal lane at once (the touch), with its words, since the student wrote to them from
 * Orbit, and the person's chat is filled in.
 */
async function instagramSend(
  s: Services,
  userId: string,
  d: DraftRow,
  now: Date,
): Promise<SendOutcome & { chatId?: string }> {
  const db = s.db;
  const account = await connectedAccount(db, userId, 'instagram');
  if (account?.status !== 'active') return { ok: false, retry: false, error: 'instagram_not_connected' };
  const adapter = adapterFor(
    db,
    { fetch: s.fetch, unipile: { apiKey: s.env.unipileKey, baseUrl: s.env.unipileBase }, now: () => now },
    'instagram',
    account,
    'student',
  );
  if (!adapter) return { ok: false, retry: false, error: 'unipile_unconfigured' };
  const [t] = await db.sql<{ external_id: string; social_account_id: string | null }>`
    select external_id, social_account_id from orbit.threads
     where user_id = ${userId}::uuid and provider = 'instagram' and participant_count <= 1
       and ${d.person_id}::uuid = any(participant_person_ids)
     order by last_at desc nulls last limit 1`;
  const chatId = d.thread_external_id ?? t?.external_id;
  const accountId = t?.social_account_id ?? (await attachedAccount(db, userId, 'instagram', d.person_id));
  if (!chatId && !accountId) return { ok: false, retry: false, error: 'instagram_no_account' };
  try {
    const r = await adapter.send({ chatId: chatId ?? undefined, accountId: accountId ?? undefined }, d.body);
    await storeSocialChat(
      db,
      userId,
      'instagram',
      { chatId: r.chatId, participants: 2, others: accountId ? [{ accountId }] : [] },
      [
        {
          messageId: r.messageId,
          chatId: r.chatId,
          at: now.toISOString(),
          fromStudent: true,
          senderAccountId: account.socialAccountId ?? '',
          text: d.body,
          hasWords: true,
        },
      ],
      { now },
    );
    await db.sql`
      update orbit.messages set body_text = ${d.body}, snippet = ${d.body.slice(0, 200)}
       where user_id = ${userId}::uuid and provider = 'instagram' and external_id = ${r.messageId}`;
    await fillChatWords(db, userId, d.person_id, s.queue).catch(() => 0);
    return { ok: true, providerMessageId: r.messageId, chatId: r.chatId };
  } catch (e) {
    if (e instanceof SocialBudgetSpent) return { ok: false, retry: false, error: 'instagram_busy' };
    if (e instanceof SocialSignInNeeded) return { ok: false, retry: false, error: 'instagram_sign_in' };
    if (e instanceof InstagramCallFailed) {
      if (e.status === 'network') return { ok: false, retry: true, error: 'network', ambiguous: true };
      if (e.status === 429 || e.status >= 500)
        return { ok: false, retry: true, error: `unipile_${e.status}`, ambiguous: e.status >= 500 };
      return { ok: false, retry: false, error: `unipile_${e.status}` };
    }
    throw e;
  }
}

/**
 * One X DM (plan 43 §5 "Sending"), after the student's fresh tap (checked above): to the person's attached X account,
 * through `sendXMessage`, which checks they accept DMs from the student and charges the student's X budget. The sent
 * DM is written in the personal lane at once (the touch), with its words, since the student wrote it from Orbit.
 */
async function xSend(
  s: Services,
  userId: string,
  d: DraftRow,
  now: Date,
): Promise<SendOutcome & { chatId?: string }> {
  const db = s.db;
  const cfg = s.env.x;
  if (!cfg?.clientId || !cfg.clientSecret) return { ok: false, retry: false, error: 'x_unconfigured' };
  const [acct] = await db.sql<{ social_account_id: string | null; status: string }>`
    select social_account_id, status from orbit.integration_accounts
     where user_id = ${userId}::uuid and provider = 'x'`;
  if (acct?.status !== 'active' || !acct.social_account_id)
    return { ok: false, retry: false, error: 'x_not_connected' };
  const accountId = await attachedAccount(db, userId, 'x', d.person_id);
  if (!accountId) return { ok: false, retry: false, error: 'x_no_account' };
  const r = await sendXMessage(db, userId, accountId, d.body, { cfg, fetch: s.fetch, now: s.now });
  if (!r.ok) return { ok: false, retry: false, error: `x_${r.code}` };
  await storeSocialChat(
    db,
    userId,
    'x',
    { chatId: r.chatId, participants: 2, others: [{ accountId }] },
    [
      {
        messageId: r.messageId,
        chatId: r.chatId,
        at: now.toISOString(),
        fromStudent: true,
        senderAccountId: acct.social_account_id,
        text: d.body,
        hasWords: true,
      },
    ],
    { now },
  );
  await db.sql`
    update orbit.messages set body_text = ${d.body}, snippet = ${d.body.slice(0, 200)}
     where user_id = ${userId}::uuid and provider = 'x' and external_id = ${r.messageId}`;
  await fillChatWords(db, userId, d.person_id, s.queue).catch(() => 0);
  return { ok: true, providerMessageId: r.messageId, chatId: r.chatId };
}

/**
 * The note the draft box shows before an Instagram message (plan 43 §4): a message to someone who does not follow
 * the student lands in their requests. Read from the student's own followers list once it was read to the end.
 */
export async function instagramRequestNote(db: Db, userId: string, personId: string): Promise<string | null> {
  const [r] = await db.sql<{ followed: boolean; complete: boolean; account: string | null }>`
    select exists (select 1 from orbit.social_follows f
                    where f.platform = 'instagram' and f.owner_user_id = ${userId}::uuid
                      and f.followed_id = i.social_account_id and f.follower_id = l.account_id) as followed,
           exists (select 1 from orbit.social_list_reads r
                    where r.platform = 'instagram' and r.owner_user_id = ${userId}::uuid
                      and r.account_id = i.social_account_id and r.list = 'followers'
                      and r.ended and (r.total is null or r.rows_read >= 0.9 * r.total)) as complete,
           l.account_id as account
      from orbit.integration_accounts i
      join orbit.social_links l on l.user_id = i.user_id and l.platform = 'instagram' and l.person_id = ${personId}::uuid
     where i.user_id = ${userId}::uuid and i.provider = 'instagram' and i.social_account_id is not null
     limit 1`;
  if (!r?.account || r.followed || !r.complete) return null;
  return 'They do not follow you on Instagram, so this lands in their message requests.';
}
