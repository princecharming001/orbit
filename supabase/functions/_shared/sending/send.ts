/**
 * Approval and sending (§8.3–8.5, §14.6, §16.3).
 *
 * Approve: the user's approval binds the exact words (messageHash in the audit log). A draft with [ASK USER: …]
 * cannot be approved; LinkedIn needs `confirm: true` from a tap, recorded as a fresh approval that the send checks
 * is at most 15 minutes old. The one exception is Send to many's one click (`paced`): the student approves every
 * LinkedIn message listed with one press, each with the time Orbit paced it for (core safety/linkedinPace.ts), and the
 * confirmation is recorded as theirs with the time of the click. Such a message waits for its time and is checked
 * again right before it goes: still the words approved, no reply since, not do-not-contact, a cold pitch or hidden,
 * a gap after the last LinkedIn send, the run's pause, the student's daytime, the day's limits (what does not fit goes
 * the next morning, as does a connection request over its own lower day) and the swarm limit for a profile lookup.
 * Nothing on LinkedIn is ever sent on Orbit's own.
 *
 * Approve: the student sends, so an approval without a time goes out at once (after the undo window the app asks
 * for), and one with a time the student set waits for it. Orbit never sends on its own (AUTO_SENDS_ALLOWED in core):
 * whatever autonomy level a student or a goal has stored from before, every draft is approved and sent at level 0.
 *
 * Send: claimed with one `update … set status = 'sending' where status = 'approved' returning *`, so two workers or
 * two taps send once. Before the provider call: a newer inbound message cancels it (`replied`); a draft only Orbit
 * ever approved (an autopilot, trust ladder or automatic reply approval left from before) goes back to a draft for
 * the student, since nothing goes without their press; the hard rules (`checkSend`) hold or forbid it; the cap table in core (`SEND_CAPS`: Gmail 15
 * and LinkedIn 10 a day, 30 sales first touches, invites 15 a day and 60 a week, or the student's own lower limit)
 * pushes it to the next window. Afterwards: sent_at, provider_message_id, the chat moves, and the audit log records
 * it (`draft.sent`). A 429 or 5xx hands it back as approved for the queue to retry.
 *
 * Pacing (PACING_ENABLED in core, docs/pacing.md) is off: Orbit never picks a send time itself. An approval with a
 * later `sendAt` needs `pickedTime` (the student's own Schedule send, email only, kept as `ask.send_time`), a paced
 * approval is refused, and at send time an approval Orbit timed (an older paced batch) goes back to a draft
 * (`not_sent_later`) for the student's own Send, a paced LinkedIn message needs a fresh tap like any other, and a daily
 * limit puts the message back as a draft with the reason instead of moving it to the next send window.
 *
 * Past the safe amount (`pastSafe`, docs/plan/47-outreach-commands.md §8): the student chose, on that press, to send
 * more than SEND_CAPS today. Kept on the approval (`past_safe`) and honoured only when it is their newest approval of
 * these words and at most PAST_SAFE_FRESH_MS old: OVER_CAPS then holds instead, over the last 24 hours. It lifts the
 * Gmail, LinkedIn message and connection request numbers and nothing else: not the sales limit, Instagram's or X's,
 * and none of the rules above. Never with a time to send at, a paced approval or a follow-up kept for after an accept.
 *
 * The owner's stop button (switches.ts, Settings → Launch): while `sends` is off nothing goes out at all. A held email
 * stays approved and queued (`sends_paused`), is looked at again every few minutes and at once when the owner turns
 * the switch back on, and is still claimed by one job only, so it is neither lost nor sent twice. A LinkedIn,
 * Instagram or X message goes only on a fresh tap, so one stopped by `sends` goes back to a draft for the student to
 * send again. (`auto_sends` has nothing left to hold: the code refuses Orbit's own approvals whatever it says.)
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
 * After a connection request (core linkedin/afterAccept.ts, docs/pacing.md): the one exception to the fresh tap. The
 * press that sent the request may also approve the follow-up's exact words (`afterAccept`, recorded as `draft.approve`
 * and `draft.confirm` with `after_accept`, and on the draft as `ask.after_accept`). When the person accepts,
 * sending/requests.ts approves it for 5 to 15 minutes later (`ask.send_time = 'after_accept'`). At its time it goes
 * without a fresh tap only when that approval is the student's, for these words, at most AFTER_ACCEPT_APPROVAL_DAYS
 * old, and the person is a connection now; every other check holds as for any send (the stop button, do-not-contact,
 * a cold pitch or hidden, the unanswered limit, the day's limit, which puts it back as a draft). They wrote first:
 * it is a ready draft again. Any LinkedIn message that follows an accept (`ask.accepted_at`), a tap too, waits until
 * AFTER_ACCEPT_MIN_DELAY_MS after the accept.
 *
 * Messages (`imessage`): a draft moved to Messages is the student's handoff. The server keeps it but never sends it:
 * approving one is refused, and a send job that finds one holds it as a draft.
 *
 * Instagram and X go out only while the source is offered and on for the student (`sourceIsOn`); otherwise the draft
 * waits with the source's note, as the Off state pauses it.
 */
import { FIRST_TOUCH_KINDS } from '@orbit/core/drafts/compose';
import { placeholderIn } from '@orbit/core/drafts/validate';
import {
  afterAcceptApprovalHolds,
  afterAcceptEarliest,
  DRAFT_ACCEPTED,
  DRAFT_AFTER_ACCEPT,
} from '@orbit/core/linkedin/afterAccept';
import { linkedinReach } from '@orbit/core/linkedin/reach';
import { cancelIfReplied } from '@orbit/core/pipeline/cadence';
import {
  LINKEDIN_PACE,
  nextPaceDaytime,
  nextPaceMorning,
  pacedApprovalHolds,
  pacedSlot,
} from '@orbit/core/safety/linkedinPace';
import { PACING_ENABLED, SCHEDULE_MAX_DAYS, SCHEDULE_MIN_LEAD_MS } from '@orbit/core/safety/pacing';
import {
  checkSend,
  messageHash,
  OVER_CAPS,
  PAST_SAFE_FRESH_MS,
  type SafetyViolation,
  SEND_CAPS,
} from '@orbit/core/safety/rules';
import type { DraftApproveRequest, ServerDraft } from '@orbit/core/server/api';
import type { CoffeeChat } from '@orbit/core/types';
import { type Behind, behindOrNow } from '../behind.ts';
import { historyWith } from '../compose/compose.ts';
import { type DraftMeta, type DraftRow, draftById, loadDraft, toServerDraft } from '../compose/drafts.ts';
import { askUserMarkers } from '../compose/prompts.ts';
import { nextSendWindow } from '../compose/window.ts';
import { base64url } from '../crypto.ts';
import type { Db } from '../db.ts';
import { ownEmails, primaryGoogleId } from '../googleAccounts.ts';
import { HttpError } from '../http.ts';
import { recordLinkedinSend } from '../ingest/linkedin.ts';
import { loadSelf } from '../ingest/util.ts';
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
import { recordDraftEdit } from '../voice/voice.ts';
import { validZone, zonedTime } from '../zones.ts';
import { copyOf, envelopeHash } from './envelope.ts';
import { draftFiles } from './files.ts';
import { buildMime } from './mime.ts';
import { linkedinReachOf, linkedinThreadFacts } from './reach.ts';
import { markRequestSent, requestOut, studentWroteSince } from './requests.ts';
import {
  gmailSend,
  gmailSentCopy,
  gmailThreadHasNewerInbound,
  linkedinSend,
  type SendOutcome,
} from './transport.ts';

/** A later `sendAt` than this is a planned time, not the undo window (which is at most 60 seconds). */
const SOON_MS = 90_000;

/** Why a send Orbit timed itself did not go, with pacing off: it waits for the student's own Send. */
export const NOT_SENT_LATER = 'not_sent_later';

/**
 * With pacing off: the newest approval of these words was for a later time the student did not pick (Orbit planned
 * it: a paced batch, the chat's plan, from an older build).
 */
export function orbitTimed(approvals: Approval[], hash: string): boolean {
  const last = approvals.find((a) => a.action === 'draft.approve' && a.details?.hash === hash);
  // the student's own time, or their tap held to 5 minutes after an accept: neither is a time Orbit planned
  if (!last || last.details?.picked_time === true || last.details?.after_accept_wait === true) return false;
  const at = typeof last.details?.send_at === 'string' ? Date.parse(last.details.send_at) : Number.NaN;
  if (!Number.isFinite(at)) return false;
  return at - new Date(last.created_at).getTime() > SOON_MS;
}

/** Why a send past the safe amount came back as a draft: the press that allowed it was too long ago. */
export const PAST_SAFE_EXPIRED = 'past_safe_expired';

/**
 * Whether the student chose to go past the safe amount for these words: their newest approval of them says so, and it
 * is still fresh. `expired` when it was too long ago, so the ordinary limits hold again.
 */
export function pastSafeOf(approvals: Approval[], hash: string, now: Date): 'fresh' | 'expired' | undefined {
  const last = approvals.find(
    (a) => a.action === 'draft.approve' && a.actor === 'user' && a.details?.hash === hash,
  );
  if (last?.details?.past_safe !== true) return undefined;
  return now.getTime() - new Date(last.created_at).getTime() <= PAST_SAFE_FRESH_MS ? 'fresh' : 'expired';
}

/** A LinkedIn send needs the user's tap on that message within this window (a paced one: its own, longer). */
export const LINKEDIN_CONFIRM_MS = 15 * 60_000;
/** How far behind the server's clock a paced approval's click time may be and still be believed. */
export const PACED_CLICK_SKEW_MS = 10 * 60_000;
/** The codes that hold a paced message for the next morning instead of failing it: the day's limits. */
const PACED_ROLL_CODES: ReadonlySet<string> = new Set([
  'linkedin_daily_cap',
  'linkedin_invite_daily_cap',
  'linkedin_invite_weekly_cap',
]);
const DAY_MS = 86_400_000;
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
/** A draft still 'sending' this long after its claim was left by a worker that died mid-send. */
export const STUCK_SENDING_MS = 10 * 60_000;
/** When the queue looks at a draft whose send started behind the answer: long past any send that is going well. */
export const BEHIND_JOB_SEC = 60;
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

/** The daily limits only pacing's controls set (Settings, Sending limits): with pacing off the cap table alone holds. */
const PACING_CAPS = new Set(['daily_send_cap_gmail', 'daily_send_cap_linkedin']);

/** The student's own daily limit for a channel, never above the cap table. */
function ownCap(settings: Record<string, unknown>, key: string, tableCap: number): number {
  if (!PACING_ENABLED && PACING_CAPS.has(key)) return tableCap;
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

/**
 * A sales first touch on Gmail is commercial email: it needs the postal address and the opt-out footer. A message of a
 * mass outreach batch is never one (plan 47 §0), whatever goal it is on.
 */
const isSalesFirstTouch = (d: DraftRow, goalKind: string | null): boolean =>
  d.channel === 'gmail' && !d.ask?.outreach && FIRST_TOUCH_KINDS.has(d.kind as never) && goalKind === 'sales';

// ---- approve ---------------------------------------------------------------------------------------------------

/** The student's approval of one draft. One that is due now is sent before the answer. */
export async function approveDraft(
  s: Services,
  userId: string,
  req: Partial<DraftApproveRequest>,
): Promise<ServerDraft> {
  return (await approveAndSend(s, userId, req)).draft;
}

/** What an approval is checked against, read with the draft in one query. */
type Checks = { dnc: boolean | null; goal_kind: string | null; postal: string | null };

/** The draft (as `loadDraft`) with what its approval is checked against. */
async function loadForApproval(db: Db, userId: string, draftId: unknown): Promise<[DraftRow, Checks]> {
  if (typeof draftId !== 'string' || !/^[0-9a-f-]{36}$/i.test(draftId))
    throw new HttpError(400, 'bad_request', 'draftId is required');
  const [r] = await db.sql<DraftRow & { checks: Checks }>`
    select d.*, jsonb_build_object(
             'dnc', p.do_not_contact, 'goal_kind', g.kind, 'postal', u.settings->>'postal_address') as checks
      from orbit.drafts d
      join orbit.users u on u.id = d.user_id
      left join orbit.people p on p.id = d.person_id
      left join orbit.goals g on g.id = d.goal_id
     where d.id = ${draftId}::uuid and d.user_id = ${userId}::uuid`;
  if (!r) throw new HttpError(404, 'not_found', 'no such draft');
  const { checks, ...d } = r;
  return [d as DraftRow, checks];
}

/**
 * The approval itself. With `behind`, a draft due now is not waited for: the approval, its audit rows and a job that
 * sends it a minute later are stored in one statement, the send starts at once behind the answer, and `pending` says
 * so. Whichever of the two gets there first claims the draft (sendDraft's one conditional update), so an isolate that
 * dies before the send loses nothing and nothing goes twice.
 */
export async function approveAndSend(
  s: Services,
  userId: string,
  req: Partial<DraftApproveRequest>,
  behind?: Behind,
  /** who it goes to and what goes with it, as the student was shown it (envelope.ts): checked again as it goes */
  envelope?: string,
): Promise<{ draft: ServerDraft; pending?: true }> {
  // the draft changed under the approval (another tab saved other words): read again and checked again, once
  return (
    (await tryApprove(s, userId, req, behind, false, envelope)) ??
    (await tryApprove(s, userId, req, behind, true, envelope)) ?? {
      draft: toServerDraft(await loadDraft(s.db, userId, req.draftId)),
    }
  );
}

async function tryApprove(
  s: Services,
  userId: string,
  req: Partial<DraftApproveRequest>,
  behind: Behind | undefined,
  again: boolean,
  envelope: string | undefined,
): Promise<{ draft: ServerDraft; pending?: true } | undefined> {
  const db = s.db;
  // past the safe amount only on a press that sends now, never for a time to come
  const pastSafe = req.pastSafe === true;
  if (pastSafe && (req.sendAt !== undefined || req.pickedTime || req.paced || req.afterAccept))
    throw new HttpError(
      409,
      'past_safe_now_only',
      'going past the safe amount is for messages you send now, not for later ones',
    );
  // a message the student wrote in the app: kept as their draft first, so this tap sends it like any other
  if (req.write && !again) await keepWrittenDraft(db, userId, req);
  const [stored, checks] = await loadForApproval(db, userId, req.draftId);
  if (stored.status === 'sending' || stored.status === 'sent') return { draft: toServerDraft(stored) };
  // a draft the student stopped themselves (an undo) can be approved again; one Orbit cancelled cannot
  const undone = stored.status === 'cancelled' && stored.cancel_reason === 'user';
  if (!['draft', 'approved', 'scheduled', 'failed'].includes(stored.status) && !undone)
    throw new HttpError(409, 'not_approvable', `a ${stored.status} draft cannot be approved`);
  // the words as the student left them (plan 29 §B2.4): approved as edited, and the edit kept for the voice
  const d = editOf(stored, req);
  let sendAt: Date;
  let plan: ReturnType<typeof planApproval>;
  const now = s.now();
  try {
    plan = planApproval(d, checks, req, now);
    sendAt = plan.sendAt;
  } catch (e) {
    // refused: the student's words are kept all the same
    if (d !== stored) await saveEdit(db, d);
    throw e;
  }
  // the follow-up for after a connection request: approved by this press to go once they accept, nothing sent now
  if (plan.afterAccept) {
    const kept = d === stored ? d : await saveEdit(db, d);
    return { draft: await approveAfterAccept(s, userId, kept) };
  }
  const { paced, picked, heldForAccept } = plan;
  // the student sends: approving is sending, after the undo window when the app asks for one, or at the time they set.
  // Level 0 always, whatever an older assist or autopilot setting left stored on the student or the goal.
  const level = 0;
  const hash = hashOf(d);
  // the student's own click, with its time: what lets a paced message pass the send's check for their approval
  const clicked = paced ? { paced: true, clicked_at: iso(clickTime(req.clickedAt, now)) } : {};
  const logs = [
    {
      action: 'draft.approve',
      details: {
        hash,
        send_at: iso(sendAt),
        channel: d.channel,
        level,
        ...clicked,
        ...(picked ? { picked_time: true } : {}),
        ...(heldForAccept ? { after_accept_wait: true } : {}),
        ...(pastSafe ? { past_safe: true } : {}),
        ...(envelope ? { envelope } : {}),
      },
    },
    ...(isTap(d.channel)
      ? [
          {
            action: 'draft.confirm',
            details: { hash, ...(paced ? { ...clicked, send_at: iso(sendAt) } : {}) },
          },
        ]
      : []),
  ];
  const due = sendAt.getTime() <= now.getTime();
  // its job: at its time, or for one sent behind the answer a minute from now, in case the isolate dies before it went
  const job =
    due && !behind
      ? null
      : {
          kind: 'send.draft',
          userId,
          payload: { draftId: d.id },
          dedupeKey: due ? `send:${d.id}:behind:${iso(now)}` : `send:${d.id}:${iso(sendAt)}`,
        };
  const delaySec = due ? BEHIND_JOB_SEC : Math.ceil((sendAt.getTime() - now.getTime()) / 1000);
  // One statement: the words, the approval, its audit rows and its job, all or nothing. The hash is of the words this
  // approval read, so it holds only while they are the draft's words (or are written by it).
  // Whose time it is, kept on the draft (`ask.send_time`): the student's own pick, or gone with any other approval.
  const [done] = await db.sql<DraftRow & { queued: unknown }>`
    with row as (
      update orbit.drafts set status = 'approved', send_at = ${sendAt}::timestamptz, error = null,
                              cancel_reason = null, autonomy_level = ${level}::smallint,
                              body = ${d.body}, subject = ${d.subject ?? null},
                              ask = case when ${picked}::boolean
                                         then coalesce(ask, '{}'::jsonb) || '{"send_time":"student"}'::jsonb
                                         else ask - 'send_time' end
       where id = ${d.id}::uuid and user_id = ${userId}::uuid
         and (${d !== stored}::boolean
              or (body = ${stored.body} and subject is not distinct from ${stored.subject ?? null}))
         and (status in ('draft', 'approved', 'scheduled', 'failed') or (status = 'cancelled' and cancel_reason = 'user'))
      returning *),
    logged as (
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      select row.user_id, 'user', l->>'action', 'drafts', row.id::text, l->'details'
        from row, jsonb_array_elements(${JSON.stringify(logs)}::jsonb) l)
    select row.*, case when ${!!job}::boolean
                       then orbit.enqueue('orbit_send', ${job ?? {}}::jsonb, ${delaySec}::int) end as queued
      from row`;
  if (!done) return undefined;
  const { queued: _, ...rest } = done;
  const row = rest as DraftRow;
  // the student's edit, kept for their voice: nothing about the answer or the send waits for it
  const edit = () => recordDraftEdit(db, row);
  if (due && behind) {
    behind(Promise.all([edit().catch(() => false), sendNow(s, row, now)]));
    return { draft: toServerDraft(row), pending: true };
  }
  await Promise.all([behindOrNow(behind, edit), due ? sendNow(s, row, now) : undefined]);
  return { draft: toServerDraft(due ? (await draftById(db, row.id))! : row) };
}

/** Sends an approved draft now; a busy provider leaves it to the queue, which tries again in a minute. */
async function sendNow(s: Services, row: DraftRow, now: Date): Promise<void> {
  try {
    await sendDraft(s, row.id);
  } catch (e) {
    if (!(e instanceof SendRetry)) throw e;
    await s.queue.enqueue(
      {
        kind: 'send.draft',
        userId: row.user_id,
        payload: { draftId: row.id },
        dedupeKey: `send:${row.id}:retry:${iso(now)}`,
      },
      { delaySec: 60 },
    );
  }
}

/** Whether this approval holds, and when the draft goes: every rule that can refuse it, none of them a read. */
function planApproval(
  d: DraftRow,
  checks: Checks,
  req: Partial<DraftApproveRequest>,
  now: Date,
): { sendAt: Date; paced: boolean; picked: boolean; heldForAccept: boolean; afterAccept?: true } {
  const text = `${d.subject ?? ''}\n${d.body}`;
  const needs = askUserMarkers(text);
  const gap = needs.length ? undefined : placeholderIn(text);
  if (needs.length || gap)
    throw new HttpError(
      409,
      'needs_input',
      `fill in what the draft asks for first: ${needs.length ? needs.join('; ') : gap}`,
    );
  if (checks.dnc) throw new HttpError(409, 'do_not_contact', 'they asked not to be contacted');
  // a draft moved to Messages is the student's to send from Messages: the server never sends it
  if ((d.channel as string) === 'imessage') throw new HttpError(409, 'handoff_only', IMESSAGE_HANDOFF_TEXT);
  if (isTap(d.channel) && req.confirm !== true)
    throw new HttpError(
      409,
      'needs_confirmation',
      `every ${channelName(d.channel)} message needs your tap to send`,
    );
  if (req.afterAccept === true)
    return { sendAt: now, paced: false, picked: false, heldForAccept: false, afterAccept: true };
  // Send to many's one click: only LinkedIn, always with the press (`confirm`) and the time it was paced for
  const paced = req.paced === true;
  // pacing off: Orbit never times a send itself, and LinkedIn is never paced
  if (paced && !PACING_ENABLED)
    throw new HttpError(409, 'pacing_off', 'Orbit no longer paces messages: send each one yourself');
  // a time the student picked (Schedule send): only an email, at least two minutes ahead, within the limit
  const picked = req.pickedTime === true && typeof req.sendAt === 'string';
  if (picked && isTap(d.channel))
    throw new HttpError(409, 'schedule_email_only', 'only emails can be scheduled');
  if (paced && d.channel !== 'linkedin')
    throw new HttpError(409, 'not_paced', 'only LinkedIn messages are paced');
  if (paced && typeof req.sendAt !== 'string')
    throw new HttpError(400, 'bad_request', 'a paced message needs the time it goes (sendAt)');
  if (isSalesFirstTouch(d, checks.goal_kind) && !checks.postal?.trim())
    throw new HttpError(
      409,
      'needs_postal_address',
      'add a postal address in Settings before the first sales email',
    );

  let sendAt: Date;
  // a message that follows an accepted request goes at least 5 minutes after the accept, a tap too
  const earliest =
    d.channel === 'linkedin' && typeof d.ask?.accepted_at === 'string'
      ? afterAcceptEarliest(d.ask.accepted_at)
      : undefined;
  const heldForAccept = isTap(d.channel) && !paced && !!earliest && earliest > now;
  if (isTap(d.channel) && !paced) sendAt = heldForAccept ? earliest! : now;
  else if (req.sendAt) {
    const t = new Date(req.sendAt);
    if (Number.isNaN(t.getTime())) throw new HttpError(400, 'bad_request', 'sendAt must be an ISO time');
    if (picked && t.getTime() - now.getTime() < SCHEDULE_MIN_LEAD_MS)
      throw new HttpError(400, 'bad_request', 'pick a time later than now');
    if (picked && t.getTime() - now.getTime() > SCHEDULE_MAX_DAYS * 86_400_000)
      throw new HttpError(400, 'bad_request', `pick a time in the next ${SCHEDULE_MAX_DAYS} days`);
    // a later time Orbit chose (an older app's plan) is not taken: only the student's own pick waits
    if (!PACING_ENABLED && !picked && t.getTime() - now.getTime() > SOON_MS)
      throw new HttpError(409, 'pick_a_time', 'Orbit does not pick send times: send it now, or pick a time');
    if (paced && t.getTime() - now.getTime() > LINKEDIN_PACE.approvalDays * 86_400_000)
      throw new HttpError(400, 'bad_request', 'a paced message goes within two weeks of the click');
    sendAt = t.getTime() < now.getTime() ? now : t;
  } else {
    const undoSec = Math.max(0, Math.min(60, Math.floor(Number(req.undoSec) || 0)));
    sendAt = new Date(now.getTime() + undoSec * 1000);
  }
  return { sendAt, paced, picked, heldForAccept };
}

/** The time of the student's click: theirs when it is a time just before now, else the server's own. */
function clickTime(said: unknown, now: Date): Date {
  const t = typeof said === 'string' ? Date.parse(said) : Number.NaN;
  return Number.isFinite(t) && t <= now.getTime() + 5_000 && now.getTime() - t <= PACED_CLICK_SKEW_MS
    ? new Date(Math.min(t, now.getTime()))
    : now;
}

/**
 * The press that sent a connection request approves the follow-up's exact words to go once the person accepts
 * (core linkedin/afterAccept.ts): only a LinkedIn draft, to someone with a request out who is not a connection yet.
 * The draft waits (DRAFT_AFTER_ACCEPT); nothing is sent now. Its words are approved as they stand.
 */
async function approveAfterAccept(s: Services, userId: string, d: DraftRow): Promise<ServerDraft> {
  const db = s.db;
  if (d.channel !== 'linkedin')
    throw new HttpError(409, 'not_linkedin', 'only a LinkedIn message waits for a request to be accepted');
  if (!['draft', 'failed'].includes(d.status) && !(d.status === 'cancelled' && d.cancel_reason === 'user'))
    throw new HttpError(409, 'not_approvable', `a ${d.status} draft cannot be approved`);
  const [p] = await db.sql<{
    id: string;
    linkedin_slug: string | null;
    linkedin_member_id: string | null;
    linkedin_connected_on: Date | null;
  }>`
    select id, linkedin_slug, linkedin_member_id, linkedin_connected_on
      from orbit.people where id = ${d.person_id}::uuid and user_id = ${userId}::uuid`;
  if (!p) throw new HttpError(404, 'person_not_found', 'Orbit does not have this person on your account yet');
  if (p.linkedin_connected_on)
    throw new HttpError(409, 'already_connected', 'you are connected already: send it now');
  if (!(await requestOut(db, userId, p)))
    throw new HttpError(409, 'no_request_out', 'there is no connection request out to them');
  const row = await recordAfterAcceptApproval(db, userId, d, s.now());
  return toServerDraft(row ?? (await draftById(db, d.id))!);
}

/**
 * The student's approval of a follow-up for after their connection request (their press on the request): the draft
 * waits marked DRAFT_AFTER_ACCEPT with the hash and time on it (`ask.after_accept`, what the app shows), and the audit
 * log holds the approval the send checks (`draft.approve` and `draft.confirm`, both `after_accept`).
 *
 * `via` says which press it was when it was not the request's own: `{ via: 'warmup', warmupId }` for the follow-up of
 * a warm-up Orbit runs, whose words the student approved by pressing Warm up (or by their last change to them).
 */
export async function recordAfterAcceptApproval(
  db: Db,
  userId: string,
  d: Pick<DraftRow, 'id' | 'channel' | 'subject' | 'body'>,
  now: Date,
  via: Record<string, unknown> = {},
): Promise<DraftRow | undefined> {
  const body = d.body.trim();
  const hash = hashOf({ channel: d.channel, subject: d.subject, body });
  const mark = { after_accept: { hash, approved_at: iso(now) } };
  const [row] = await db.sql<DraftRow>`
    update orbit.drafts set status = 'draft', error = ${DRAFT_AFTER_ACCEPT}, body = ${body}, send_at = null,
                            cancel_reason = null,
                            ask = (coalesce(ask, '{}'::jsonb) - 'send_time' - 'accepted_at') || ${mark}::jsonb
     where id = ${d.id}::uuid and user_id = ${userId}::uuid
       and (status in ('draft', 'failed') or (status = 'cancelled' and cancel_reason = 'user'))
    returning *`;
  if (!row) return undefined;
  await audit(db, userId, 'user', 'draft.approve', d.id, {
    hash,
    channel: d.channel,
    level: 0,
    after_accept: true,
    ...via,
  });
  await audit(db, userId, 'user', 'draft.confirm', d.id, { hash, after_accept: true, ...via });
  return row;
}

/**
 * The student's after-accept approval of these exact words, when it still holds: their own confirmation (`user`),
 * marked `after_accept`, made at most AFTER_ACCEPT_APPROVAL_DAYS ago, and the hash the draft carries.
 */
export function afterAcceptApprovalOf(
  approvals: Approval[],
  hash: string,
  meta: Pick<DraftMeta, 'after_accept'> | null | undefined,
  now: Date,
): { approvedAt: Date } | undefined {
  if (meta?.after_accept?.hash !== hash) return undefined;
  const a = approvals.find(
    (x) =>
      x.action === 'draft.confirm' &&
      x.actor === 'user' &&
      x.details?.after_accept === true &&
      x.details?.hash === hash &&
      afterAcceptApprovalHolds(new Date(x.created_at), now),
  );
  return a ? { approvedAt: new Date(a.created_at) } : undefined;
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

/**
 * An approval that carries the student's words: the draft with the body (and subject) as they left them, checked first.
 * The same draft when nothing changed.
 */
function editOf(d: DraftRow, req: Partial<DraftApproveRequest>): DraftRow {
  if (req.body === undefined && req.subject === undefined) return d;
  const body = req.body === undefined ? d.body : req.body;
  if (typeof body !== 'string' || !body.trim() || body.length > 20_000)
    throw new HttpError(400, 'bad_request', 'body must be the message, at most 20,000 characters');
  const subject = req.subject === undefined ? d.subject : req.subject;
  if (subject !== null && (typeof subject !== 'string' || subject.length > 200))
    throw new HttpError(400, 'bad_request', 'subject must be text of at most 200 characters, or null');
  if (body.trim() === d.body.trim() && (subject ?? null) === (d.subject ?? null)) return d;
  return { ...d, body: body.trim(), subject: subject ?? null };
}

/** The student's words written to the draft on their own, for an approval that went no further. */
async function saveEdit(db: Db, d: DraftRow): Promise<DraftRow> {
  const [row] = await db.sql<DraftRow>`
    update orbit.drafts set body = ${d.body}, subject = ${d.subject ?? null}
     where id = ${d.id}::uuid
       and (status in ('draft', 'approved', 'scheduled', 'failed') or (status = 'cancelled' and cancel_reason = 'user'))
     returning *`;
  return row ?? d;
}

export async function cancelDraft(db: Db, userId: string, draftId: unknown): Promise<ServerDraft> {
  const d = await loadDraft(db, userId, draftId);
  if (d.status === 'sending' || d.status === 'sent')
    throw new HttpError(409, 'too_late', 'it has already gone out');
  // a LinkedIn message waiting to follow an accepted request: a ready draft again ("Jane accepted your request")
  if (d.channel === 'linkedin' && d.status === 'approved' && typeof d.ask?.accepted_at === 'string') {
    const [ready] = await db.sql<DraftRow>`
      update orbit.drafts set status = 'draft', error = ${DRAFT_ACCEPTED}, cancel_reason = null, send_at = null,
                              ask = coalesce(ask, '{}'::jsonb) - 'send_time'
       where id = ${d.id}::uuid and status = 'approved' returning *`;
    if (ready) {
      await audit(db, userId, 'user', 'draft.cancel', d.id, { after_accept: true });
      return toServerDraft(ready);
    }
  }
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
    log?: [action: string, details: Record<string, unknown>],
  ) => {
    // the draft and why, in one statement: never one without the other
    await db.sql`
      with settled as (
        update orbit.drafts set status = ${status},
               error = ${(fields.error as string | undefined) ?? null},
               cancel_reason = ${(fields.cancel_reason as string | undefined) ?? null},
               send_at = coalesce(${(fields.send_at as Date | undefined) ?? null}::timestamptz, send_at)
         where id = ${d.id}::uuid
        returning id)
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      select ${userId}::uuid, 'system', ${log?.[0] ?? ''}, 'drafts', settled.id::text, ${log?.[1] ?? {}}::jsonb
        from settled where ${!!log}::boolean`;
  };
  /**
   * Held by the owner's stop button for sends: approved as it was, looked at again in a few minutes (and at once when
   * the switch is turned back on, `resumePausedSends`). One audit row for the whole pause, not one per look.
   */
  const pausedByOrbit = async (reason: typeof SENDS_PAUSED) => {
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
  /**
   * A paced LinkedIn message that may not go just now (the gap after the last one, the run's pause, the daytime, the
   * day's limits, the swarm limit): still approved by the student, due at `at`, with its own job for that time.
   */
  const pacedLater = async (at: Date, reason: string) => {
    await settle('approved', { send_at: at });
    await s.queue.enqueue(
      { kind: 'send.draft', userId, payload: { draftId: d.id }, dedupeKey: `send:${d.id}:paced:${iso(at)}` },
      { delaySec: Math.max(1, Math.ceil((at.getTime() - now.getTime()) / 1000)) },
    );
    await audit(db, userId, 'system', 'draft.hold', d.id, { reason, until: iso(at), paced: true });
    return { status: 'held' as const, reason };
  };

  // a draft that goes by Messages is never sent by the server (plan 43 §6): it waits for the student's handoff
  if ((d.channel as string) === 'imessage') {
    await settle('draft', { error: 'imessage_handoff' }, ['draft.hold', { reason: 'imessage_handoff' }]);
    return { status: 'held', reason: 'imessage_handoff' };
  }
  // the owner's stop button for every send: an email waits approved and goes when it is on again; a message that
  // needs a fresh tap (LinkedIn, Instagram, X) goes back to a draft, since nothing on those is ever sent later
  if (!(await actionOn(db, 'sends'))) {
    if (!isTap(d.channel)) return pausedByOrbit(SENDS_PAUSED);
    await settle('draft', { error: SENDS_PAUSED_TAP }, ['draft.hold', { reason: SENDS_PAUSED_TAP }]);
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
      await settle('draft', { error: draftNote(source, 'off') }, [
        'draft.hold',
        { reason: 'source_off', source },
      ]);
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

  const meta = (d.ask ?? {}) as DraftMeta;
  // a LinkedIn message that follows an accepted connection request (core linkedin/afterAccept.ts), and one the
  // student approved with the request to go on its own then
  const followsAccept = d.channel === 'linkedin' && typeof meta.accepted_at === 'string';
  const autoAfterAccept = followsAccept && meta.send_time === 'after_accept';
  /** it should not go on its own now: a ready draft again ("Jane accepted your request"), for the student's tap */
  const readyAgain = async (reason: string) => {
    await db.sql`
      update orbit.drafts set status = 'draft', error = ${DRAFT_ACCEPTED}, cancel_reason = null, send_at = null,
                              ask = coalesce(ask, '{}'::jsonb) - 'send_time'
       where id = ${d.id}::uuid`;
    await audit(db, userId, 'system', 'draft.hold', d.id, { reason, after_accept: true });
    return { status: 'held' as const, reason };
  };
  // never sooner than 5 minutes after the accept: still approved, and due then
  if (followsAccept) {
    const earliest = afterAcceptEarliest(meta.accepted_at!);
    if (earliest.getTime() > now.getTime() + 1000) {
      await settle('approved', { send_at: earliest });
      await s.queue.enqueue(
        {
          kind: 'send.draft',
          userId,
          payload: { draftId: d.id },
          dedupeKey: `send:${d.id}:after_accept:${iso(earliest)}`,
        },
        { delaySec: Math.max(1, Math.ceil((earliest.getTime() - now.getTime()) / 1000)) },
      );
      return { status: 'held', reason: 'after_accept_wait' };
    }
  }

  // everything the checks below read, at once: none depends on another
  const [[person], history, approvals, u, own, goalKind] = await Promise.all([
    db.sql<{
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
      from orbit.people where id = ${d.person_id}::uuid`,
    historyWith(db, userId, d.person_id),
    db.sql<Approval>`
      select actor, action, details, created_at from orbit.audit_log
       where user_id = ${userId}::uuid and target_table = 'drafts' and target_id = ${d.id}
         and action in ('draft.approve', 'draft.confirm', 'draft.auto_approve', 'draft.send_unconfirmed')
       order by created_at desc`,
    loadUser(db, userId),
    ownEmails(db, userId),
    goalKindOf(db, d.goal_id),
  ]);
  if (!person) {
    await settle('failed', { error: 'no_person' });
    return { status: 'failed', error: 'no_person' };
  }
  // 1. a newer inbound message cancels it (§9.3)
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
    // they wrote first after accepting: the follow-up stays a draft, and their message comes first
    if (followsAccept) return readyAgain('replied');
    await settle('cancelled', { cancel_reason: 'replied' }, ['draft.cancel', { reason: 'replied' }]);
    return { status: 'cancelled', reason: 'replied' };
  }

  // 2. who approved these exact words
  // an earlier try may have gone out without Orbit hearing so: Gmail is asked for that copy before a second one
  const unconfirmed = approvals.some((a) => a.action === 'draft.send_unconfirmed');
  const hash = hashOf(d);
  const userApproved = approvals.some((a) => a.action === 'draft.approve' && a.details?.hash === hash);
  const agentApproved = approvals.some((a) => a.action === 'draft.auto_approve' && a.details?.hash === hash);
  if (!u) {
    await settle('failed', { error: 'no_user' });
    return { status: 'failed', error: 'no_user' };
  }
  // Orbit never sends on its own (AUTO_SENDS_ALLOWED in core): a draft only Orbit ever approved (an autopilot, trust
  // ladder or automatic reply approval left from before) goes back to a draft for the student, whatever the owner's
  // switches say. Nothing about it changed: it waits for their own press like any other draft.
  if (agentApproved && !userApproved) {
    await settle('draft', { error: 'not_approved' }, [
      'draft.hold',
      { reason: 'not_approved', was: 'agent_approval' },
    ]);
    return { status: 'held', reason: 'not_approved' };
  }
  // Send to many's one click: the student's own confirmation of these exact words, paced, made at most two weeks ago
  // (pacing off: no paced approval counts, so a paced LinkedIn message needs a fresh tap like any other)
  const paced =
    PACING_ENABLED && d.channel === 'linkedin' ? pacedApprovalOf(approvals, hash, now) : undefined;
  // the press on the connection request, for these words, within its days, to someone who is a connection now: the
  // one approval that stands in for a fresh tap. Anything less makes it a ready draft for the student's tap.
  const afterAccepted =
    autoAfterAccept && person.linkedin_connected_on
      ? afterAcceptApprovalOf(approvals, hash, meta, now)
      : undefined;
  if (autoAfterAccept && !afterAccepted) return readyAgain('after_accept_not_approved');
  if (isTap(d.channel)) {
    const fresh = approvals.some(
      (a) =>
        a.action === 'draft.confirm' &&
        a.actor === 'user' &&
        a.details?.hash === hash &&
        now.getTime() - new Date(a.created_at).getTime() <= LINKEDIN_CONFIRM_MS,
    );
    if (!fresh && !paced && !afterAccepted) {
      const reason = `${d.channel}_needs_fresh_approval`;
      await settle('draft', { error: reason }, ['draft.hold', { reason }]);
      return { status: 'held', reason };
    }
  }
  if (!userApproved) {
    await settle('draft', { error: 'not_approved' });
    return { status: 'held', reason: 'not_approved' };
  }
  // pacing off: a send whose time Orbit chose (an older paced batch or the chat's plan) is not sent on its own; it comes
  // back as a draft for the student's own Send. A time the student picked themselves still goes.
  if (!PACING_ENABLED && orbitTimed(approvals, hash)) {
    await settle('draft', { error: NOT_SENT_LATER }, ['draft.hold', { reason: NOT_SENT_LATER }]);
    return { status: 'held', reason: NOT_SENT_LATER };
  }

  // 3. hard rules (§14.6)
  const violations: SafetyViolation[] = checkSend(
    { kind: d.kind as never, channel: d.channel, personId: d.person_id, subject: d.subject, body: d.body },
    {
      now,
      userEmails: [...new Set([u.email, ...own])],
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
  );
  const forbidden = violations.find((v) => v.kind === 'forbidden');
  if (forbidden) {
    await settle('cancelled', { cancel_reason: forbidden.rule }, ['draft.blocked', { rule: forbidden.rule }]);
    return { status: 'cancelled', reason: forbidden.rule };
  }
  if (violations.length) {
    await settle('draft', { error: `needs_approval:${violations.map((v) => v.rule).join(',')}` });
    return { status: 'held', reason: violations[0]!.rule };
  }
  const sales = isSalesFirstTouch(d, goalKind);
  const postal = u.settings?.postal_address;
  if (sales && (!(typeof postal === 'string' && postal.trim()) || !meta.footer)) {
    await settle('draft', { error: 'needs_postal_address' });
    return { status: 'held', reason: 'needs_postal_address' };
  }
  // 3b. a paced message, right before it goes: they wrote back since, or they are now hidden or a cold pitch
  // (do-not-contact is one of the hard rules above). A message the student cancelled was never claimed.
  // the same for a follow-up going on its own after the accept: they wrote first (a ready draft again), or they are
  // hidden or a cold pitch now
  if (afterAccepted) {
    const stop = await pacedStop(db, userId, d);
    if (stop === 'replied') return readyAgain('replied');
    if (await studentWroteSince(db, userId, d.person_id, new Date(meta.accepted_at!)))
      return readyAgain('wrote');
    if (stop) {
      await settle('cancelled', { cancel_reason: stop }, [
        'draft.cancel',
        { reason: stop, after_accept: true },
      ]);
      return { status: 'cancelled', reason: stop };
    }
  }
  if (paced) {
    const stop = await pacedStop(db, userId, d);
    if (stop) {
      await settle('cancelled', { cancel_reason: stop }, ['draft.cancel', { reason: stop, paced: true }]);
      return { status: 'cancelled', reason: stop };
    }
  }
  const zone = validZone(u.timezone) ?? 'America/New_York';
  // 4. caps (the table in core, or the student's own lower limit; past the safe amount on a fresh press that says so)
  const past = pastSafeOf(approvals, hash, now);
  const over = past === 'fresh';
  const reached = await capReached(db, userId, d, now, u, sales, over);
  const cap = reached && past === 'expired' ? PAST_SAFE_EXPIRED : reached;
  // a paced message over the day's limit goes the next morning, still approved
  if (cap && paced) return pacedLater(nextPaceMorning(now, zone, s.random), cap);
  // pacing off: over the day's limit it is a draft again, with the reason; nothing is moved to another day
  if (cap && !PACING_ENABLED) {
    await settle('draft', { error: cap }, ['draft.hold', { reason: cap }]);
    return { status: 'held', reason: cap };
  }
  if (cap) {
    const next = new Date(
      nextSendWindow(new Date(now.getTime() + 86_400_000), u.timezone, d.channel, s.random).notBefore,
    );
    await settle(isTap(d.channel) ? 'draft' : 'approved', { error: cap, send_at: next }, [
      'draft.hold',
      { reason: cap, until: iso(next) },
    ]);
    return { status: 'held', reason: cap };
  }
  // 4b. a paced message keeps its pace: a gap after the last LinkedIn send, the run's pause, the student's daytime,
  // and the swarm limit before a profile lookup
  if (paced) {
    const wait = await pacedWait(s, userId, d, person, now, zone);
    if (wait) return pacedLater(wait.at, wait.reason);
  }

  // 5. send, and only to whom the approval showed
  const shown = approvals.find((a) => a.action === 'draft.approve' && a.details?.hash === hash)?.details
    ?.envelope;
  if (shown && shown !== (await envelopeHash(d, person))) {
    await settle('draft', { error: 'receiver_changed' }, ['draft.hold', { reason: 'receiver_changed' }]);
    return { status: 'held', reason: 'receiver_changed' };
  }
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
      await settle('draft', { error: 'email_invalid' }, ['draft.hold', { reason: 'email_invalid' }]);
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
        await settle('failed', { error: 'gmail_unconfirmed' }, [
          'draft.failed',
          { error: 'gmail_unconfirmed' },
        ]);
        return { status: 'failed', error: 'gmail_unconfirmed' };
      }
      await settle('approved', { error: 'send_unconfirmed' });
      throw new SendRetry('send_unconfirmed');
    }
    // its thread's subject and last message, the thread to put it in, and the files attached to it (a resume)
    const [threadsSubject, refs, thread, files] = await Promise.all([
      d.subject === null ? threadSubject(db, userId, d.thread_external_id) : null,
      d.in_reply_to ?? lastMessageId(db, userId, d.thread_external_id),
      copy ? null : sendThreadId(db, userId, d.thread_external_id),
      draftFiles(db, userId, d.attachments),
    ]);
    const subject = d.subject ?? threadsSubject ?? '';
    // a friend's intro passed on (plan 29 §A4) carries the friend in cc, so the reply reaches them without the
    // contact's address ever crossing to them
    const cc = copyOf(d);
    // an attached file that is gone stops the send rather than going without it
    if (!files) {
      await settle('failed', { error: 'attachment_missing' }, [
        'draft.failed',
        { error: 'attachment_missing' },
      ]);
      return { status: 'failed', error: 'attachment_missing' };
    }
    const mime = buildMime({
      from: u.email,
      fromName: u.full_name ?? undefined,
      to: person.primary_email,
      toName: person.display_name,
      ...(cc ? { cc, ccName: (d.via as { ccName?: string } | null)?.ccName } : {}),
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
          thread,
          files.length ? mime : undefined,
        );
  } else if (d.channel === ('instagram' as string)) {
    const ig = await instagramSend(s, userId, d, now);
    if (!ig.ok && !ig.retry && ig.error === 'instagram_busy') {
      await settle('draft', { error: ig.error }, ['draft.hold', { reason: ig.error }]);
      return { status: 'held', reason: ig.error };
    }
    out = ig;
  } else if (d.channel === ('x' as string)) {
    const x = await xSend(s, userId, d, now);
    // a refusal the student can act on (not accepting, the spending limit, slow down): back to a draft with it
    if (!x.ok && !x.retry && x.error !== 'x_not_connected' && x.error !== 'x_unconfigured') {
      await settle('draft', { error: x.error }, [
        'draft.hold',
        {
          reason: x.error,
          text: X_SEND_REASONS[x.error.replace(/^x_/, '') as keyof typeof X_SEND_REASONS] ?? undefined,
        },
      ]);
      return { status: 'held', reason: x.error };
    }
    out = x;
  } else {
    // the one rule (core linkedin/reach.ts): someone the student can already write to, a connection or anyone with
    // a conversation open whatever their degree, gets a message, into that conversation when Orbit has it, and
    // never a connection request
    const [[acct], reach] = await Promise.all([
      db.sql<{ external_account_id: string | null }>`
        select external_account_id from orbit.integration_accounts
         where user_id = ${userId}::uuid and provider = 'linkedin' and status = 'active'`,
      linkedinReachOf(db, userId, { id: d.person_id, ...person }),
    ]);
    if (!acct?.external_account_id) {
      await settle('failed', { error: 'linkedin_not_connected' });
      return { status: 'failed', error: 'linkedin_not_connected' };
    }
    const chatId = d.thread_external_id ?? reach.chatId ?? null;
    const attendee = chatId
      ? null
      : await linkedinAttendee(db, userId, d.person_id, person.linkedin_member_id);
    const li = await linkedinSend(s, {
      accountId: acct.external_account_id,
      chatId,
      attendeeId: attendee,
      slug: person.linkedin_slug,
      connected: reach.messageable,
      text: d.body,
      // connection requests have their own day and week (the cap table), counted as they go; a paced one also its own
      // lower day. A request already out to them (Connect, a request sent without a note) gets no second one: the
      // words wait for them to accept instead
      beforeInvite: async () =>
        (await requestOut(db, userId, { id: d.person_id, ...person }))
          ? 'linkedin_already_invited'
          : paced
            ? pacedInviteCapReached(db, userId, now, zone)
            : inviteCapReached(db, userId, now, over ? OVER_CAPS : SEND_CAPS),
    });
    // a paced connection request over its day goes the next morning, still approved
    if (paced && !li.ok && PACED_ROLL_CODES.has(li.error))
      return pacedLater(nextPaceMorning(now, zone, s.random), li.error);
    if (li.ok && li.invited) {
      await audit(db, userId, 'user', 'linkedin.invite', d.id, { at: iso(now), note: true });
      // the once-per-person marker Connect writes too: no second request goes to them while this one waits
      await markRequestSent(
        db,
        userId,
        { id: d.person_id, ...person, linkedin_member_id: person.linkedin_member_id ?? li.memberId ?? null },
        now,
        li.providerMessageId.startsWith('invite:') ? null : li.providerMessageId,
      ).catch((e) => console.warn('[orbit send] request marker', e instanceof Error ? e.message : e));
    }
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
      await settle('failed', { error }, ['draft.failed', { error, cause: out.error }]);
      return { status: 'failed', error };
    }
    if (out.retry) {
      await settle('approved', { error: out.error });
      throw new SendRetry(out.error);
    }
    await settle('failed', { error: out.error }, ['draft.failed', { error: out.error }]);
    return { status: 'failed', error: out.error };
  }

  // 6. record
  const threadId = out.chatId ?? out.threadId ?? d.thread_external_id;
  // the person's chat, for a draft kept without one (the student's own words): the send counts on it
  const chatId = d.chat_id ?? (await chatForSent(db, userId, d));
  await db.sql`
    with sent as (
      update orbit.drafts set status = 'sent', sent_at = ${now}::timestamptz,
                              provider_message_id = ${out.providerMessageId},
                              thread_external_id = ${threadId ?? null}, error = null,
                              chat_id = coalesce(chat_id, ${chatId}::uuid)
       where id = ${d.id}::uuid
      returning id)
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    select ${userId}::uuid, 'user', 'draft.sent', 'drafts', sent.id::text,
           ${{
             channel: d.channel,
             kind: d.kind,
             ...(afterAccepted ? { after_accept: true } : {}),
           }}::jsonb
      from sent`;
  // a LinkedIn chat is stored as it is sent, so their answer has a thread and a person to land on. It went out
  // whatever happens here: a failure is logged, never a reason to call the send failed
  if (d.channel === 'linkedin' && out.chatId)
    await db
      .begin(async (tx) =>
        recordLinkedinSend(tx, userId, await loadSelf(tx, userId), {
          chatExternalId: out.chatId!,
          messageId: out.providerMessageId,
          personId: d.person_id,
          chatId,
          text: d.body,
          at: now.toISOString(),
        }),
      )
      .catch((e) => console.warn('[orbit send] linkedin record', e instanceof Error ? e.message : e));
  if (chatId) await afterSend(db, userId, { ...d, chat_id: chatId }, now);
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

/**
 * The chat a sent message counts on, for a draft that has none: a message the student wrote themselves is kept without
 * one (`keepWrittenDraft`), so it never moved its chat (no last outbound, no "outreach sent", nothing for a reply to be
 * measured against). The person's live chat (not declined, silent or archived), and for anything but a first message
 * any open one; the draft's goal first, then the latest, as the browser picks it. None: the browser opens one with
 * the send, and its push links the draft (orbit-api sync.ts).
 */
async function chatForSent(db: Db, userId: string, d: DraftRow): Promise<string | null> {
  const first = FIRST_TOUCH_KINDS.has(d.kind as never);
  const [c] = await db.sql<{ id: string }>`
    select id from orbit.chats
     where user_id = ${userId}::uuid and person_id = ${d.person_id}::uuid and archived_at is null
       and stage <> 'archived' and (not ${first}::boolean or stage not in ('declined', 'no_response'))
     order by (stage not in ('declined', 'no_response')) desc, (goal_id is not distinct from ${d.goal_id}::uuid) desc,
              updated_at desc
     limit 1`;
  return c?.id ?? null;
}

/**
 * The chat after a send: last outbound, first outreach, bump count, and outreach_sent for a first message. Exported for
 * Comments, which opens the author's chat only once a message to them went (comments/dm.ts).
 */
export async function afterSend(db: Db, userId: string, d: DraftRow, now: Date) {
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
 *
 * `over`: the student chose to go past the safe amount (pastSafeOf). Email and LinkedIn messages are then held to
 * OVER_CAPS, over the last 24 hours, so two presses around midnight cannot double it. The other limits stay.
 */
async function capReached(
  db: Db,
  userId: string,
  d: DraftRow,
  now: Date,
  u: Pick<UserRow, 'timezone' | 'settings'>,
  sales: boolean,
  over = false,
): Promise<string | null> {
  const zone = validZone(u.timezone) ?? 'America/New_York';
  const key = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(now);
  const dayStart = zonedTime(key, 0, 0, zone);
  // past the safe amount the ceiling is on everything that channel sent in the last 24 hours, a sales goal's first
  // touches too; the sales limit itself, and Instagram's and X's, stay as they are
  const raised = over && !sales && (d.channel === 'gmail' || d.channel === 'linkedin');
  const since = raised ? new Date(now.getTime() - DAY_MS) : dayStart;
  // what went today, beside the sends claimed earlier by another worker and not yet recorded, so two at once never
  // pass a cap together (the earlier claim goes first; the later one waits for the next window). Both counts are read
  // in one statement: between two, a send that is just being recorded would be in neither.
  const kinds = sales ? 'sales' : d.channel === 'gmail' && !raised ? 'other' : 'all';
  const [r] = await db.sql<{ sent: number; claimed: number; claimed_first: number }>`
    select (select count(*)::int from orbit.drafts dr
             where dr.user_id = ${userId}::uuid and dr.channel = ${d.channel} and dr.status = 'sent'
               and dr.sent_at >= ${since}::timestamptz
               and (${kinds} = 'all' or (${kinds} = 'sales') =
                    (dr.kind in ('first_touch', 'warm_first_touch', 'outreach') and dr.ask->>'outreach' is null
                     and exists (select 1 from orbit.goals g where g.id = dr.goal_id and g.kind = 'sales')))) as sent,
           count(o.id)::int as claimed,
           count(o.id) filter (where o.kind in ('first_touch', 'warm_first_touch', 'outreach'))::int as claimed_first
      from orbit.drafts me
      left join orbit.drafts o on o.user_id = ${userId}::uuid and o.status = 'sending' and o.channel = ${d.channel}
                              and o.id <> me.id and (o.updated_at, o.id) < (me.updated_at, me.id)
     where me.id = ${d.id}::uuid`;
  const sent = r?.sent ?? 0;
  const claimed = r?.claimed ?? 0;
  if (sales)
    return sent + (r?.claimed_first ?? 0) >= SEND_CAPS.gmailSalesFirstTouchesPerDay
      ? 'gmail_sales_daily_cap'
      : null;
  const channel = d.channel as string;
  const table: Record<string, number> = {
    linkedin: SEND_CAPS.linkedinPerDay,
    instagram: INSTAGRAM_PER_DAY,
    x: X_PER_DAY,
    gmail: SEND_CAPS.gmailPerDay,
  };
  const name = channel in table ? channel : 'gmail';
  const cap = raised
    ? name === 'linkedin'
      ? OVER_CAPS.linkedinPerDay
      : OVER_CAPS.gmailPerDay
    : ownCap(u.settings, `daily_send_cap_${name}`, table[name]!);
  return sent + claimed >= cap ? `${name}_daily_cap` : null;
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
 * `caps` is OVER_CAPS when the student chose, on that press, to go past the safe amount.
 */
export async function inviteCapReached(
  db: Db,
  userId: string,
  now: Date,
  caps: { linkedinInvitesPerDay: number; linkedinInvitesPerWeek: number } = SEND_CAPS,
): Promise<string | null> {
  const [r] = await db.sql<{ day: number; week: number }>`
    select count(*) filter (where created_at >= ${new Date(now.getTime() - 86_400_000)}::timestamptz)::int as day,
           count(*)::int as week
      from orbit.audit_log
     where user_id = ${userId}::uuid and action = 'linkedin.invite'
       and created_at >= ${new Date(now.getTime() - 7 * 86_400_000)}::timestamptz`;
  if ((r?.day ?? 0) >= caps.linkedinInvitesPerDay) return 'linkedin_invite_daily_cap';
  if ((r?.week ?? 0) >= caps.linkedinInvitesPerWeek) return 'linkedin_invite_weekly_cap';
  return null;
}

/**
 * A paced day of connection requests: the cap table's day and week, and the paced day's own lower number, counted in
 * the student's own day the way the plan counts it.
 */
async function pacedInviteCapReached(
  db: Db,
  userId: string,
  now: Date,
  zone: string,
): Promise<string | null> {
  const cap = await inviteCapReached(db, userId, now);
  if (cap) return cap;
  const dayStart = zonedTime(new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(now), 0, 0, zone);
  const [r] = await db.sql<{ n: number }>`
    select count(*)::int as n from orbit.audit_log
     where user_id = ${userId}::uuid and action = 'linkedin.invite' and created_at >= ${dayStart}::timestamptz`;
  return (r?.n ?? 0) >= LINKEDIN_PACE.invitesPerDay ? 'linkedin_invite_daily_cap' : null;
}

type Approval = {
  actor: string;
  action: string;
  details: {
    hash?: string;
    envelope?: string;
    paced?: boolean;
    clicked_at?: string;
    send_at?: string;
    picked_time?: boolean;
    after_accept?: boolean;
    /** a tap held until 5 minutes after the accept (at most 5 minutes): still the student's own tap */
    after_accept_wait?: boolean;
    /** the student chose, on that press, to go past the safe daily amount */
    past_safe?: boolean;
  };
  created_at: Date;
};

/**
 * The student's paced approval of these words (Send to many's one click), when it is the newest confirmation of them
 * and still holds: their own (`user`), never Orbit's, with the time of the click. A tap on Send since is a tap.
 */
export function pacedApprovalOf(
  approvals: Approval[],
  hash: string,
  now: Date,
): { clickedAt: Date } | undefined {
  const last = [...approvals]
    .filter((a) => a.action === 'draft.confirm' && a.actor === 'user' && a.details?.hash === hash)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0];
  if (last?.details?.paced !== true) return undefined;
  const clickedAt = new Date(last.details.clicked_at ?? last.created_at);
  if (Number.isNaN(clickedAt.getTime()) || !pacedApprovalHolds(clickedAt, now)) return undefined;
  return { clickedAt };
}

/**
 * Why a paced message stops right before it goes, if it does: they wrote back since it was written (their chat says
 * so, or a one-to-one thread with them ends on their message), or they are now hidden or flagged as a cold pitch.
 * Only reads: how a send records its chat and `lastInboundAt` is the send path's own business.
 */
async function pacedStop(db: Db, userId: string, d: DraftRow): Promise<string | null> {
  const since = d.created_at;
  const [p] = await db.sql<{ hidden: boolean; pitch: boolean }>`
    select hidden_at is not null as hidden, coalesce(cold_pitch->>'verdict' = 'pitch', false) as pitch
      from orbit.people where id = ${d.person_id}::uuid and user_id = ${userId}::uuid`;
  if (p?.pitch) return 'cold_pitch';
  if (p?.hidden) return 'hidden';
  const [r] = await db.sql<{ replied: boolean }>`
    select exists (select 1 from orbit.chats c
                    where c.user_id = ${userId}::uuid and c.person_id = ${d.person_id}::uuid
                      and (c.data->>'lastInboundAt') is not null
                      and (c.data->>'lastInboundAt')::timestamptz > ${since}::timestamptz)
        or exists (select 1 from orbit.threads t
                    where t.user_id = ${userId}::uuid and t.participant_person_ids @> array[${d.person_id}]::uuid[]
                      and coalesce(t.participant_count, 2) <= 2
                      and t.last_direction = 'in' and t.last_at > ${since}::timestamptz) as replied`;
  return r?.replied ? 'replied' : null;
}

/**
 * When a paced message must wait, and why: the gap after the student's last LinkedIn send, the pause after a run,
 * their daytime (`linkedin_paced`), or the swarm limit on the profile lookup a first message needs (`linkedin_busy`).
 * Null when it may go now.
 */
async function pacedWait(
  s: Services,
  userId: string,
  d: DraftRow,
  person: { linkedin_slug: string | null; linkedin_member_id: string | null },
  now: Date,
  zone: string,
): Promise<{ at: Date; reason: string } | null> {
  const db = s.db;
  // the LinkedIn sends just before this one: sent in the last hours, or claimed earlier by another worker
  const recent = await db.sql<{ at: Date }>`
    select case when o.status = 'sending' then ${now}::timestamptz else o.sent_at end as at
      from orbit.drafts o, orbit.drafts me
     where me.id = ${d.id}::uuid and o.user_id = ${userId}::uuid and o.channel = 'linkedin' and o.id <> me.id
       and ((o.status = 'sent' and o.sent_at >= ${new Date(now.getTime() - 6 * 3_600_000)}::timestamptz)
            or (o.status = 'sending' and (o.updated_at, o.id) < (me.updated_at, me.id)))`;
  const slot = pacedSlot({ now, zone, recent: recent.map((r) => new Date(r.at)), random: s.random });
  if (slot.getTime() > now.getTime() + 1000) return { at: slot, reason: 'linkedin_paced' };
  // a first message to someone Orbit knows only by their profile address looks them up: the swarm limit asks first
  if (s.targetTake && person.linkedin_slug && !person.linkedin_member_id) {
    const chat = d.thread_external_id ?? (await linkedinChatId(db, userId, d.person_id));
    const attendee = chat ? null : await linkedinAttendee(db, userId, d.person_id, null);
    if (!chat && !attendee) {
      const [acct] = await db.sql<{ external_account_id: string | null }>`
        select external_account_id from orbit.integration_accounts
         where user_id = ${userId}::uuid and provider = 'linkedin' and status = 'active'`;
      if (acct?.external_account_id) {
        const v = await s.targetTake(acct.external_account_id, person.linkedin_slug, 'send');
        if (!v.allowed) {
          const retry = v.retryAt ? Date.parse(v.retryAt) : Number.NaN;
          const at = Number.isFinite(retry) && retry > now.getTime() ? retry : now.getTime() + 20 * 60_000;
          return { at: nextPaceDaytime(new Date(at), zone, s.random), reason: 'linkedin_busy' };
        }
      }
    }
  }
  return null;
}

/**
 * The Gmail thread a reply goes into. Every message leaves from the primary Google account, and Gmail only knows a
 * thread by the mailbox it is in: a thread another Google account brought in is not one of the primary's, so the
 * reply is sent without it (the In-Reply-To and References headers still tie it to the conversation).
 */
export async function sendThreadId(
  db: Db,
  userId: string,
  threadExternalId: string | null,
): Promise<string | null> {
  if (!threadExternalId) return null;
  const [t] = await db.sql<{ account_id: string | null }>`
    select account_id from orbit.threads
     where user_id = ${userId}::uuid and provider = 'gmail' and external_id = ${threadExternalId} limit 1`;
  if (!t?.account_id) return threadExternalId;
  return t.account_id === (await primaryGoogleId(db, userId)) ? threadExternalId : null;
}

async function threadSubject(
  db: Db,
  userId: string,
  threadExternalId: string | null,
): Promise<string | null> {
  if (!threadExternalId) return null;
  const [t] = await db.sql<{ subject: string | null }>`
    select subject from orbit.threads
     where user_id = ${userId}::uuid and provider = 'gmail' and external_id = ${threadExternalId}`;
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
     where t.user_id = ${userId}::uuid and t.provider = 'gmail' and t.external_id = ${threadExternalId}
       and m.rfc_message_id is not null
     order by m.sent_at desc limit 1`;
  return m?.rfc_message_id ?? null;
}

/** The one-to-one LinkedIn chat stored with this person, as the one rule picks it (never a group, never an ad). */
async function linkedinChatId(db: Db, userId: string, personId: string): Promise<string | null> {
  return linkedinReach({}, { threads: await linkedinThreadFacts(db, userId, personId) }).chatId ?? null;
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
       and participant_person_ids @> array[${d.person_id}]::uuid[]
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
