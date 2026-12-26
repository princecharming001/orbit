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
import { article, roleNoun, schoolShort, shortOrg } from '../drafts/phrasing';
import { messageHash } from '../safety/rules';
import type { CoffeeChat, OutboundMessage, Person } from '../types';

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

/**
 * Taken off the pipeline and not put back: they had a card, and every card of theirs is archived (only the student
 * archives one: Remove from pipeline, or "not networking"). Nothing of Orbit's goes to them on its own and nothing
 * lists them as under way: a message kept for after their connection request keeps its words but waits for the
 * student's own tap, and Coming up no longer names them. The server holds the same rule where it sends
 * (sending/requests.ts). Putting the card back (Undo, or adding them again) lifts it.
 */
export function offPipeline(chats: readonly Pick<CoffeeChat, 'stage'>[]): boolean {
  return chats.length > 0 && chats.every((c) => c.stage === 'archived');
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
 * What a follow-up for after they accept can be written from. Every field is optional: the message uses each fact it
 * has and leaves out a sentence it has nothing true for, so it never leaves a gap or makes a fact up.
 */
export interface FollowUpFacts {
  first?: string;
  company?: string;
  /** their job title as LinkedIn has it ("Product Manager II") */
  title?: string;
  /**
   * what a warm-up learned (the post the student engaged with, "onboarding new analysts"): named only when the note
   * on the request does not already name it, so the two never say the same thing twice
   */
  hook?: string;
  /** the note that goes with the request, when there is one */
  note?: string;
  /** the school they went to when it is the student's school too ("Berkeley") */
  sharedSchool?: string;
  /** the student: their year ("sophomore"), school ("Berkeley") and what they are going for ("product management") */
  me?: { year?: string; school?: string; aim?: string };
}

/** "product manager" from "Product Manager II": a short plain role that reads in "you're a ___ at X", else nothing. */
function plainRoleOf(title: string | undefined, org: string | undefined): string | undefined {
  const role = roleNoun(title);
  if (!role || role.split(/\s+/).length > 4 || !/^[a-z][a-z&'/., -]*$/i.test(role)) return undefined;
  if (
    /\b(at|for|with|student|self|freelanc\w*|retired|unemployed|seeking|looking|open to|n\/a|none|founder|owner|ceo)\b/i.test(
      role,
    )
  )
    return undefined;
  return org && role.toLowerCase().includes(org.toLowerCase()) ? undefined : role;
}

/** "a product manager", but "head of analytics": a one-of-a-kind role reads with no article. */
function aRole(role: string): string {
  return /^(?:head|director|vp|vice president|chief|general manager)\b/i.test(role)
    ? role
    : `${article(role)} ${role}`;
}

/** What the student is going for, kept short enough to read in "trying to get into ___". */
function aimOf(aim: string | undefined): string | undefined {
  const a = aim
    ?.trim()
    .replace(/[.!]+$/, '')
    .replace(/^(?:get(?:ting)? into|break(?:ing)? into|work(?:ing)? in)\s+/i, '');
  return a && a.split(/\s+/).length <= 5 ? a : undefined;
}

/**
 * The follow-up Orbit writes by default for after they accept, in a student's voice: short, casual, and built from
 * the concrete facts it has (the post a warm-up engaged with, a school they share, their role and company, the
 * student's year and what they are going for), one specific question, a small time ask and an easy out. It never
 * opens with a stock line, never asks to "pick your brain", and never says "happy to work around your schedule"
 * (docs/research/linkedin-messages.md).
 *
 * When a note goes with the request, the note already said who the student is and why them, so the follow-up is a
 * thank-you and the specific question (naming the hook only when the note did not). With no note, the follow-up is
 * the whole first message: the tie, who the student is, the question and the ask. Empty when there is no first name
 * to write to: an honest follow-up needs someone to address.
 */
export function followUpWords(o: FollowUpFacts): string {
  const first = o.first?.trim();
  if (!first) return '';
  const hook = o.hook
    ?.trim()
    .replace(/^(their|your|the|a)\s+post\s+(about|on)\s+/i, '')
    .replace(/[.\s]+$/, '');
  const note = o.note?.trim() ?? '';
  const noteHas = (x: string | undefined) => !!x && note.toLowerCase().includes(x.toLowerCase());
  const org = o.company?.trim() ? (shortOrg(o.company.trim()) ?? o.company.trim()) : undefined;
  const role = plainRoleOf(o.title, org);
  const school = o.sharedSchool?.trim() ? schoolShort(o.sharedSchool) || o.sharedSchool.trim() : undefined;
  const aim = aimOf(o.me?.aim);
  const year = o.me?.year?.trim() || undefined;
  const mySchool = o.me?.school?.trim() ? schoolShort(o.me.school) || o.me.school.trim() : undefined;
  const ask = "Any chance you'd have 15 min in the next couple weeks?";

  if (note) {
    // the note said who and why: thank them, say the one thing it did not, and ask the specific question
    const about = hook && !noteHas(hook) ? `I read your post about ${hook}.` : '';
    const how =
      school && org
        ? `how you made the jump from ${school} to ${role ? `${role} at ${org}` : org}`
        : role && org
          ? `how you ended up as ${aRole(role)} at ${org}`
          : org
            ? `how you ended up at ${org}`
            : hook
              ? 'how you think about it'
              : '';
    const advice = aim ? `what you'd tell someone trying to get into ${aim}` : '';
    const want = how
      ? `${how}${advice ? `, and ${advice}` : ''}`
      : advice || "what you wish you'd known when you were starting out";
    return [`Hey ${first}, thanks for accepting.`, about, `Would love to hear ${want}.`, ask]
      .filter(Boolean)
      .join(' ');
  }

  // no note went: this is the first thing they read from the student, so it carries the tie and who is writing
  // the tie opens the message right after the name, the way a student would write it ("Hey Matthew, saw you went
  // from Berkeley to Stripe."); a stock "thanks for connecting" only stands in when there is nothing true to say
  const tie = hook
    ? `I read your post about ${hook}.`
    : school && org
      ? `saw you went from ${school} to ${role ? `${role} at ${org}` : org}.`
      : role && org
        ? `saw you're ${aRole(role)} at ${org}.`
        : org
          ? `saw you're at ${org}.`
          : '';
  const who = year ?? (mySchool || aim ? 'student' : undefined);
  const where = school ? ` at ${school}${org && !hook ? ' now' : ' too'}` : mySchool ? ` at ${mySchool}` : '';
  const me = who ? `I'm ${article(who)} ${who}${where}${aim ? `, trying to get into ${aim}` : ''}.` : '';
  const question = hook
    ? 'Would love to ask you a couple of questions about it.'
    : school && org
      ? 'Would love to hear how you made the jump.'
      : org
        ? 'Would love to hear how you ended up there and what the work is actually like.'
        : "Would love to hear what you wish you'd known when you were starting out.";
  return [
    tie ? `Hey ${first}, ${tie}` : `Hey ${first}, thanks for connecting.`,
    me,
    question,
    ask,
    'No worries if not.',
  ]
    .filter(Boolean)
    .join(' ');
}

/** Sentences Orbit's default follow-up is made of: dropped when the note it joins already asks for time. */
const DEFAULT_FOLLOW_SENTENCE =
  /^(?:would love to (?:hear|ask)|any chance you'?d have|would you have \d+ min|no worries if|i read your post about|saw you(?:'re| went| work)|i'm an? [^.]{0,60}(?:there now|trying to get into|at [^.]+)|happy to work around)/i;

/** The follow-up's own greeting and thank-you: "Hey Jane, thanks for accepting." or "Thanks for connecting, Jane." */
const THANKED =
  /^(?:(?:hey|hi|hello)\s+[^,.\n]{1,40},\s*)?thanks?(?: you)? for (?:connecting|accepting)[^.?!\n]*[.!]?\s*/i;

/** A greeting that opens a message: "Hey Jane, " */
const GREETED = /^(?:hey|hi|hello)\s+[^,.\n]{1,40},\s*/i;

/**
 * The note and the follow-up as the one message kept for after they accept, when the request went with no note (the
 * monthly notes ran out, or the student chose it). Two greetings and two asks back to back read like a template, so
 * the follow-up's own greeting and thank-you become a "thanks for connecting" after the note's greeting, and the
 * follow-up's default sentences go when the note already asks for time. Words the student wrote into the follow-up
 * themselves stay, after the note.
 */
export function joinNoteAndFollowUp(note: string, follow: string): string {
  const n = note.trim();
  const f = follow.trim();
  if (!f) return n;
  if (!n) return f;
  const thanks = THANKED.test(f);
  let rest = f.replace(THANKED, '').trim();
  // a follow-up that opens on its own greeting ("Hey Jane, saw you went...") loses it: the note already greeted them
  const ownGreet = rest.match(GREETED);
  if (ownGreet) rest = rest.slice(ownGreet[0].length).replace(/^\p{Ll}/u, (c) => c.toUpperCase());
  if (/\?|\b\d+\s*(?:min|mins|minutes)\b|\b(?:call|chat|coffee)\b/i.test(n))
    rest = rest
      .split(/(?<=[.?!])\s+/)
      .filter((s) => s.trim() && !DEFAULT_FOLLOW_SENTENCE.test(s.trim()))
      .join(' ')
      .trim();
  let head = n;
  if (thanks && !/thanks? (?:you )?for (?:connecting|accepting)/i.test(n)) {
    const greet = n.match(/^((?:hey|hi|hello|dear)\s+[^,.\n]{1,40}),\s*/i);
    head = greet
      ? `${greet[1]}, thanks for connecting. ${n.slice(greet[0].length).replace(/^\p{Ll}/u, (c) => c.toUpperCase())}`
      : `Thanks for connecting. ${n}`;
  }
  return rest ? `${head}\n\n${rest}` : head;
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
