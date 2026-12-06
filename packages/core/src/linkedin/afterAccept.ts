/**
 * A LinkedIn message kept for after a connection request is accepted.
 *
 * Two ways lead here. A free LinkedIn account can put a note on only a few connection requests a month: when the note
 * is refused (or the student chooses it), Orbit sends the request with no note and keeps the note as the first message
 * to send once the person accepts. Or the chat's LinkedIn card sends the note with the request and keeps the follow-up
 * (step 2, "Follow up") for after they accept. Either way the message is a draft marked by its `error` code, so no new
 * column or status is needed and both the server (orbit.drafts.error) and the browser (OutboundMessage.error) read
 * the same mark:
 *
 *   DRAFT_AFTER_ACCEPT  the request went (or one was already out); the words wait
 *   DRAFT_ACCEPTED      they accepted; the words are a ready message for the student to send (no note limit now)
 *
 * The one exception to "every LinkedIn message is a fresh tap" (the owner's rule of thumb, docs/pacing.md): the press
 * that sends the request also approves these exact words (their hash) to go on their own once the person accepts,
 * about 5 to 15 minutes after the accept (`afterAcceptSendAt`), never sooner than AFTER_ACCEPT_MIN_DELAY_MS. It goes
 * through every normal check at its time, and stays a draft for the student's tap when the words changed since, the
 * person wrote first, the approval is older than AFTER_ACCEPT_APPROVAL_DAYS, or Orbit noticed the accept too late.
 * Any message that follows a connection request waits at least AFTER_ACCEPT_MIN_DELAY_MS after the accept, a tap too.
 */
import { messageHash } from '../safety/rules';
import type { OutboundMessage, Person } from '../types';

export const DRAFT_AFTER_ACCEPT = 'linkedin_after_accept';
export const DRAFT_ACCEPTED = 'linkedin_accepted';

/** A message that follows a connection request goes at least this long after the person accepted (to read human). */
export const AFTER_ACCEPT_MIN_DELAY_MS = 5 * 60_000;
/** On top of the minimum, a random wait of up to this: the follow-up goes 5 to 15 minutes after the accept. */
export const AFTER_ACCEPT_JITTER_MS = 10 * 60_000;
/** How long the press on the request approves the follow-up for: past this, it waits for a new tap. */
export const AFTER_ACCEPT_APPROVAL_DAYS = 30;
/** An accept Orbit only notices later than this (a sync that was off) is not followed by a surprise send: it waits. */
export const AFTER_ACCEPT_NOTICE_MS = 2 * 3_600_000;
/**
 * Without an account the browser sees an accept only while the app is open, checking every ten minutes or so. When
 * the check before this one was longer ago than this, the app was closed: the follow-up waits for a tap instead.
 */
export const AFTER_ACCEPT_LOCAL_GAP_MS = 25 * 60_000;

/**
 * Where a kept message stands: `waiting` until they accept, `accepted` once they have (the server said so, or the
 * browser already sees them as a connection), undefined for any other draft.
 */
export function afterAcceptState(
  draft: Pick<OutboundMessage, 'channel' | 'status' | 'error'>,
  person?: Pick<Person, 'linkedinConnectedOn'>,
): 'waiting' | 'accepted' | undefined {
  if (draft.channel !== 'linkedin' || draft.status !== 'draft') return undefined;
  if (draft.error === DRAFT_ACCEPTED) return 'accepted';
  if (draft.error !== DRAFT_AFTER_ACCEPT) return undefined;
  return person?.linkedinConnectedOn ? 'accepted' : 'waiting';
}

/** The reason line on a message that became ready: "Jane accepted your request". */
export function acceptedLine(firstName: string | undefined): string {
  return `${firstName?.trim() || 'They'} accepted your request`;
}

/** The hash an after-accept approval binds: the LinkedIn message's exact words (the server's `messageHash`). */
export function afterAcceptHash(body: string): string {
  return messageHash({ channel: 'linkedin', subject: null, body: body.trim() });
}

/** The wait after the accept: the minimum plus a random part of the jitter window (5 to 15 minutes). */
export function afterAcceptDelay(random: () => number = Math.random): number {
  const r = Math.min(Math.max(random(), 0), 0.999_999);
  return AFTER_ACCEPT_MIN_DELAY_MS + Math.floor(r * AFTER_ACCEPT_JITTER_MS);
}

/**
 * When an approved follow-up goes: 5 to 15 minutes after the accept. An accept noticed late goes the same wait after
 * it was noticed (still at least 5 minutes after the accept); one noticed later than AFTER_ACCEPT_NOTICE_MS does not
 * go on its own at all (undefined: it waits for the student's tap).
 */
export function afterAcceptSendAt(
  acceptedAt: Date,
  noticedAt: Date,
  random: () => number = Math.random,
): Date | undefined {
  const accepted = Math.min(acceptedAt.getTime(), noticedAt.getTime());
  if (!Number.isFinite(accepted)) return undefined;
  if (noticedAt.getTime() - accepted > AFTER_ACCEPT_NOTICE_MS) return undefined;
  const delay = afterAcceptDelay(random);
  const fromAccept = accepted + delay;
  return new Date(fromAccept >= noticedAt.getTime() ? fromAccept : noticedAt.getTime() + delay);
}

/** The soonest any message may follow the accept: AFTER_ACCEPT_MIN_DELAY_MS after it. */
export function afterAcceptEarliest(acceptedAt: string | Date): Date {
  return new Date(new Date(acceptedAt).getTime() + AFTER_ACCEPT_MIN_DELAY_MS);
}

/** Whether a press on the request still approves the follow-up: made at most AFTER_ACCEPT_APPROVAL_DAYS ago. */
export function afterAcceptApprovalHolds(approvedAt: string | Date, now: Date): boolean {
  const t = new Date(approvedAt).getTime();
  return (
    Number.isFinite(t) &&
    t <= now.getTime() + 60_000 &&
    now.getTime() - t <= AFTER_ACCEPT_APPROVAL_DAYS * 86_400_000
  );
}

/**
 * Whether this draft goes on its own once they accept: approved with the request, for these exact words, recently
 * enough. Words changed since the press need a new tap.
 */
export function afterAcceptApproved(
  o: Pick<OutboundMessage, 'afterAccept' | 'bodyDraft' | 'bodyFinal'>,
  now = new Date(),
): boolean {
  const a = o.afterAccept;
  if (!a?.hash) return false;
  return (
    a.hash === afterAcceptHash(o.bodyFinal ?? o.bodyDraft) && afterAcceptApprovalHolds(a.approvedAt, now)
  );
}

/** Approved, but the words changed since the press: it waits for a tap once they accept. */
export function afterAcceptEdited(
  o: Pick<OutboundMessage, 'afterAccept' | 'bodyDraft' | 'bodyFinal'>,
): boolean {
  return !!o.afterAccept?.hash && o.afterAccept.hash !== afterAcceptHash(o.bodyFinal ?? o.bodyDraft);
}

/** An approved follow-up waiting for its time after the accept (queued here, or held by the server). */
export function sendsAfterAccept(
  o: Pick<OutboundMessage, 'channel' | 'status' | 'sendAt' | 'afterAccept' | 'acceptedAt'>,
): boolean {
  return (
    o.channel === 'linkedin' &&
    !!o.afterAccept &&
    !!o.acceptedAt &&
    !!o.sendAt &&
    (o.status === 'queued' || o.status === 'approved')
  );
}

/** "3:45 pm" in the student's zone. */
export function clockWords(at: Date, timeZone?: string): string {
  return at
    .toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...(timeZone ? { timeZone } : {}) })
    .replace(/\s/g, ' ')
    .toLowerCase();
}

/**
 * The follow-up Orbit writes by default for after they accept: a thank-you and one small ask. `hook` is what a
 * warm-up learned (the post the student engaged with, "onboarding new analysts"): it is named only when the note on
 * the request does not already name it, so the two never say the same thing twice. Empty when there is no first name
 * to write to: an honest follow-up needs someone to address.
 */
export function followUpWords(o: {
  first?: string;
  company?: string;
  hook?: string;
  /** the note that goes with the request, when there is one */
  note?: string;
}): string {
  const first = o.first?.trim();
  if (!first) return '';
  const hook = o.hook
    ?.trim()
    .replace(/^(their|your|the|a)\s+post\s+(about|on)\s+/i, '')
    .replace(/[.\s]+$/, '');
  const named = !!hook && !!o.note && o.note.toLowerCase().includes(hook.toLowerCase());
  const about = hook && !named ? ` I read your post about ${hook}.` : '';
  const at = o.company?.trim() ? ` at ${o.company.trim()}` : '';
  return `Thanks for connecting, ${first}.${about} Would you have 15 minutes in the next couple of weeks to tell me about your work${at}? Happy to work around your schedule.`;
}

/** The plan's line for a warm-up's follow-up: when it goes. */
export function followUpGoesLine(first: string): string {
  return `Goes 5 to 15 minutes after ${first.trim() || 'they'} accept${first.trim() ? 's' : ''}.`;
}

/** Step 2 of the chat's LinkedIn card when the note goes from Orbit: the follow-up goes on its own after the accept. */
export function afterAcceptStepLine(first: string): string {
  return `Sends on its own about 5 minutes after ${first} accepts. Edit or cancel any time.`;
}

/** A kept message while the request waits: on its own after the accept, or for a tap (changed since, or never approved). */
export function afterAcceptWaitLine(first: string, approved: boolean, edited = false): string {
  if (approved) return `Request sent. This sends on its own about 5 minutes after ${first} accepts.`;
  if (edited) return `You changed this, so it waits for your tap once ${first} accepts.`;
  return `Request sent. This message waits until ${first} accepts.`;
}

/** Drafts, Scheduled: "Sends about 3:45 pm, after Bach accepted". */
export function afterAcceptScheduledLine(first: string, sendAt: Date, timeZone?: string): string {
  return `Sends about ${clockWords(sendAt, timeZone)}, after ${first} accepted`;
}

/** A tap within 5 minutes of the accept: "Sends at 3:42 pm, 5 minutes after Bach accepted". */
export function afterAcceptTapLine(first: string, sendAt: Date, timeZone?: string): string {
  return `Sends at ${clockWords(sendAt, timeZone)}, 5 minutes after ${first} accepted`;
}

/** An approved follow-up that did not go on its own (the app was closed, or it changed): "Bach accepted. Send it now?" */
export function afterAcceptAskLine(first: string): string {
  return `${first.trim() || 'They'} accepted. Send it now?`;
}
