/**
 * The warm-up Orbit runs: one press of Warm up starts it, and Orbit's server does the steps from the student's own
 * LinkedIn account over two calendar days. Day 1: a visible profile view, then a like on one recent post. Day 2: the
 * connection request, with the note and the follow-up the student saw from the first minute (or, for someone they
 * can already message, their message put in Drafts for their tap). Orbit posts no comment. This file is the part both
 * sides share and none of it touches the network:
 *
 * - WARMUP_AUTO_CAPS, every limit in one place: how many automated actions a student's account makes a day (and how
 *   many connection requests a day and a week), how far apart, how many on one person, the daytime hours, how often
 *   a failed step is tried again;
 * - the schedule: two calendar days in the student's time zone, weekends included, a random minute inside daytime
 *   hours, counted from the day the profile is viewed. A cap that is full moves a step to the next day, which is the
 *   only way a warm-up takes longer than two days;
 * - the cap verdict the server's counter gives (orbit.warmup_take holds the same rules under a lock);
 * - which post to engage with, and the run as the browser shows it.
 *
 * A run made before this (a view, a like, and a comment the student approved) still reads and still runs its comment
 * step under the old rule: only the exact words the student approved are ever posted.
 */
import type { ID, WarmUpAction, WarmUpPlan } from '../types';
import {
  addDayKey,
  atLocalHour,
  linkedinActivityUrl,
  linkedinMessageUrl,
  linkedinProfileUrl,
  WARMUP_SEND_LABEL,
  wallClock,
  wallKey,
} from './rules';

/**
 * `connect`: the connection request, the run's last step. `message`: the last step for someone who needs no request:
 * nothing is sent, the run ends there and their message waits in Drafts for the student's tap.
 */
export type WarmUpAutoKind = 'view_profile' | 'react_post' | 'comment_post' | 'connect' | 'message';
export const WARMUP_AUTO_KINDS: readonly WarmUpAutoKind[] = [
  'view_profile',
  'react_post',
  'comment_post',
  'connect',
  'message',
];

/**
 * Every limit on the warm-up Orbit runs. LinkedIn tolerates about 100 of each action a day per account (Unipile's
 * guidance) and about 100 connection requests a week; these stay far under it, because the same account also reads
 * profiles and sends messages for the student.
 */
export const WARMUP_AUTO_CAPS = {
  /**
   * automated actions one student's account makes in one of their days, by kind. `connect` is the connection requests
   * warm-ups send in a day; every request the student sends from Orbit, by hand too, also counts toward SEND_CAPS
   * (15 a day, 60 a week), checked just before each one goes. A `message` step sends nothing and is not counted.
   */
  perDay: { view_profile: 15, react_post: 10, comment_post: 4, connect: 10 } as Record<
    Exclude<WarmUpAutoKind, 'message'>,
    number
  >,
  /** connection requests warm-ups send for one student in any seven days */
  connectsPerWeek: 60,
  /** any two automated actions of one student are at least this far apart */
  minGapSeconds: 90,
  /** and up to this much more, at random, so they never fall at fixed intervals */
  gapJitterSeconds: 90,
  /** the like follows the profile view on the same person by at least this long, in minutes */
  likeAfterViewMinutes: 30,
  /** automated actions on one person in one day: the view and the like (a second try does not count twice) */
  perPersonPerDay: 2,
  /** daytime hours in the student's time zone: a step runs from 9:00 up to 17:00, on any day of the week */
  workStartHour: 9,
  workEndHour: 17,
  /** a step that failed is tried once more, then skipped */
  maxAttempts: 2,
  /** how long after a failure the second try comes, in minutes, at random between the two */
  retryAfterMinutes: { min: 45, max: 120 },
  /** the longest comment Orbit posts (LinkedIn's own limit, through Unipile, is 1,250 characters) */
  commentMaxChars: 600,
  /** a post older than this is not engaged with */
  postMaxAgeDays: 45,
  /** how many recent posts the comment writer is shown to choose from */
  postCandidates: 5,
  /**
   * plans a student can ask for in a day (each reads the person's posts on LinkedIn once, and their profile when
   * Orbit does not know them yet); a plan shown again within six hours is not read again and does not count
   */
  previewsPerDay: 25,
} as const;

/**
 * Who a warm-up is worth it for (warmup/activity.ts `warmUpWorthIt`): someone active on LinkedIn, which here means
 * they post themselves, often and lately. Everyone else gets no warm-up stages: one profile view, then the connection
 * request the same day.
 */
export const WARMUP_ACTIVITY = {
  /** at least this many posts of their own (a repost counts only with words of their own on it) */
  minPosts: 2,
  /** in the last this many days */
  windowDays: 30,
  /** and the newest of them no older than this */
  newestWithinDays: 21,
  /** how long a verdict is kept before their posts are read again */
  reuseDays: 14,
  /** someone not active: the request follows the profile view by this many minutes, at random between the two */
  requestAfterViewMinutes: { min: 30, max: 90 },
} as const;

const DAY_MS = 86_400_000;
const MIN_MS = 60_000;

// ---- days and hours -----------------------------------------------------------------------------------------------
// A warm-up counts calendar days: Saturdays, Sundays and holidays are days like any other. Only the hours are kept
// to the daytime, in the student's time zone. (The names say "working" from when steps kept to weekdays.)

/** Whether `now` is inside daytime hours (9:00 up to 17:00), on any day, in the student's time zone. */
export function inWorkingHours(now: Date, tz?: string): boolean {
  const hour = new Date(wallClock(now.getTime(), tz)).getUTCHours();
  return hour >= WARMUP_AUTO_CAPS.workStartHour && hour < WARMUP_AUTO_CAPS.workEndHour;
}

const windowOf = (key: string, tz?: string) => ({
  start: atLocalHour(key, WARMUP_AUTO_CAPS.workStartHour, tz).getTime(),
  end: atLocalHour(key, WARMUP_AUTO_CAPS.workEndHour, tz).getTime(),
});

/** A random minute inside daytime hours on day `key`, not before `fromMs`; undefined when the day has no room left. */
function slotOn(
  key: string,
  tz: string | undefined,
  random: () => number,
  fromMs?: number,
  /** and before this, when given */
  beforeMs?: number,
): Date | undefined {
  const { start, end } = windowOf(key, tz);
  const lo = Math.max(start, fromMs ?? start);
  const minutes = Math.floor((Math.min(end, beforeMs ?? end) - lo) / MIN_MS);
  if (minutes < 1) return undefined;
  return new Date(lo + Math.floor(random() * minutes) * MIN_MS);
}

/** A random minute inside daytime hours tomorrow (the student's tomorrow, whatever day of the week it is). */
export function nextWorkingDaySlot(now: Date, tz?: string, random: () => number = Math.random): Date {
  return slotOn(addDayKey(wallKey(now, tz), 1), tz, random)!;
}

/**
 * `at` when it falls inside daytime hours; otherwise a random minute in the next daytime window (later the same day
 * when `at` is before 9:00, else the next day).
 */
export function whenWorking(at: Date, tz?: string, random: () => number = Math.random): Date {
  if (inWorkingHours(at, tz)) return at;
  const key = wallKey(at, tz);
  const today = slotOn(key, tz, random, at.getTime());
  return today ?? nextWorkingDaySlot(at, tz, random);
}

/**
 * When a failed step is tried again: 45 to 120 minutes later the same day, or, when working hours end first, a random
 * minute the next working day.
 */
export function retrySlot(now: Date, tz?: string, random: () => number = Math.random): Date {
  const { min, max } = WARMUP_AUTO_CAPS.retryAfterMinutes;
  const t = new Date(now.getTime() + Math.round((min + random() * (max - min)) * MIN_MS));
  return wallKey(t, tz) === wallKey(now, tz) && inWorkingHours(t, tz)
    ? t
    : nextWorkingDaySlot(now, tz, random);
}

/** The earliest moment an action may follow the last one: the gap plus a random extra. */
export function afterGap(lastAt: Date | undefined, now: Date, random: () => number = Math.random): Date {
  if (!lastAt) return now;
  const wait =
    (WARMUP_AUTO_CAPS.minGapSeconds + Math.floor(random() * WARMUP_AUTO_CAPS.gapJitterSeconds)) * 1000;
  return new Date(Math.max(now.getTime(), lastAt.getTime() + wait));
}

// ---- the schedule -------------------------------------------------------------------------------------------------

export interface AutoStepPlan {
  /** w1, w2, w3: the ids the manual plan's actions carry */
  id: string;
  seq: number;
  kind: WarmUpAutoKind;
  dueAt: string;
}

export interface AutoSchedule {
  steps: AutoStepPlan[];
  /** when the last step, the connection request, is planned */
  readyAt: string;
}

/**
 * When each step of a run goes: two calendar days, weekends included, every time a random minute inside daytime hours
 * in the student's time zone.
 *
 * Day 1 is today when the student starts in the daytime (the profile view goes one to ten minutes from now), else the
 * next daytime window. The like on one recent post follows the view on day 1, half an hour or more later; with no
 * room left that day it goes on the morning of day 2. No recent post: no like step, and the run carries on. Day 2,
 * the day after the view: the last step, the connection request (`needsRequest`, the default), after the like when
 * that fell on day 2; or `message` for someone the student can already write to, which sends nothing.
 */
export function autoWarmUpSchedule(o: {
  now: Date;
  tz?: string;
  hasPost: boolean;
  /** false: they can be messaged already, so the run ends with the student's message, not a request */
  needsRequest?: boolean;
  /**
   * false: they are not active on LinkedIn (warmup/activity.ts), so there is nothing to warm up with. One profile
   * view, then the last step the same day, 30 to 90 minutes after the view; the next morning when the day has no room
   * left for it.
   */
  active?: boolean;
  random?: () => number;
}): AutoSchedule {
  const random = o.random ?? Math.random;
  const today = wallKey(o.now, o.tz);
  let first: Date | undefined;
  if (inWorkingHours(o.now, o.tz)) {
    // soon, not on the second the button was pressed: one to ten minutes from now, inside the window
    const soon = o.now.getTime() + (1 + Math.floor(random() * 10)) * MIN_MS;
    first = soon < windowOf(today, o.tz).end ? new Date(soon) : undefined;
  } else first = slotOn(today, o.tz, random, o.now.getTime());
  first ??= nextWorkingDaySlot(o.now, o.tz, random);
  const day1 = wallKey(first, o.tz);
  const day2 = addDayKey(day1, 1);
  const steps: AutoStepPlan[] = [{ id: 'w1', seq: 1, kind: 'view_profile', dueAt: first.toISOString() }];
  if (o.active === false) {
    const { min, max } = WARMUP_ACTIVITY.requestAfterViewMinutes;
    const after = first.getTime() + (min + Math.floor(random() * (max - min + 1))) * MIN_MS;
    const send =
      after < windowOf(day1, o.tz).end
        ? new Date(after)
        : slotOn(day2, o.tz, random, undefined, atLocalHour(day2, 12, o.tz).getTime())!;
    steps.push({
      id: 'w2',
      seq: 2,
      kind: o.needsRequest === false ? 'message' : 'connect',
      dueAt: send.toISOString(),
    });
    return { steps, readyAt: send.toISOString() };
  }
  let sendFrom: number | undefined;
  if (o.hasPost) {
    const gap = WARMUP_AUTO_CAPS.likeAfterViewMinutes * MIN_MS;
    let like = slotOn(day1, o.tz, random, first.getTime() + gap);
    if (!like) {
      // the view came late in the day: the like is the next morning, and the request later that day
      const noon = atLocalHour(day2, 12, o.tz).getTime();
      like = slotOn(day2, o.tz, random, undefined, noon)!;
      sendFrom = like.getTime() + gap;
    }
    steps.push({ id: 'w2', seq: 2, kind: 'react_post', dueAt: like.toISOString() });
  }
  const send = slotOn(day2, o.tz, random, sendFrom)!;
  const seq = steps.length + 1;
  steps.push({
    id: `w${seq}`,
    seq,
    kind: o.needsRequest === false ? 'message' : 'connect',
    dueAt: send.toISOString(),
  });
  return { steps, readyAt: send.toISOString() };
}

// ---- the daily caps -----------------------------------------------------------------------------------------------

/** One automated action a student's account took (or tried), as the counter keeps it. */
export interface AutoActionLog {
  kind: WarmUpAutoKind;
  at: string;
  personId: string;
  stepId?: string;
}

export type CapVerdict =
  | { allowed: true }
  | {
      allowed: false;
      /** `gap`: too soon after the last action; `day_cap`: the day's count for this kind is used; `person_day`:
       *  this person already had their actions today; `week_cap`: the week's connection requests are used */
      reason: 'gap' | 'day_cap' | 'person_day' | 'week_cap';
      /** with `gap`: when the gap has passed */
      retryAt?: string;
    };

/**
 * May this action run now? `today` holds the student's automated actions since the start of their day, of every kind.
 * The server asks orbit.warmup_take, which applies the same three rules under a lock and records the action when it
 * is allowed (and counts the week's connection requests itself); this is the rule in one readable place, and what the
 * demo's simulation uses.
 */
export function warmUpCapVerdict(o: {
  kind: WarmUpAutoKind;
  personId: string;
  stepId?: string;
  now: Date;
  today: AutoActionLog[];
  /** the student's last automated action of any kind, when it was before today */
  lastAt?: string;
  /** connection requests warm-ups sent for the student in the last seven days (asked for a `connect`) */
  weekConnects?: number;
}): CapVerdict {
  // nothing is sent for a `message` step, so nothing is counted
  if (o.kind === 'message') return { allowed: true };
  if (o.kind === 'connect' && (o.weekConnects ?? 0) >= WARMUP_AUTO_CAPS.connectsPerWeek)
    return { allowed: false, reason: 'week_cap' };
  const times = [...o.today.map((a) => Date.parse(a.at)), ...(o.lastAt ? [Date.parse(o.lastAt)] : [])].filter(
    (t) => Number.isFinite(t) && t <= o.now.getTime(),
  );
  const last = times.length ? Math.max(...times) : undefined;
  if (last !== undefined && o.now.getTime() - last < WARMUP_AUTO_CAPS.minGapSeconds * 1000)
    return {
      allowed: false,
      reason: 'gap',
      retryAt: new Date(last + WARMUP_AUTO_CAPS.minGapSeconds * 1000).toISOString(),
    };
  if (o.today.filter((a) => a.kind === o.kind).length >= WARMUP_AUTO_CAPS.perDay[o.kind])
    return { allowed: false, reason: 'day_cap' };
  const onPerson = o.today.filter((a) => a.personId === o.personId && (!o.stepId || a.stepId !== o.stepId));
  if (onPerson.length >= WARMUP_AUTO_CAPS.perPersonPerDay) return { allowed: false, reason: 'person_day' };
  return { allowed: true };
}

// ---- the post and the comment -------------------------------------------------------------------------------------

export interface WarmUpPostCandidate {
  /** the id a like or a comment is sent to (LinkedIn's social id, "urn:li:activity:…") */
  id: string;
  url?: string;
  text: string;
  /** ISO, when LinkedIn gave a date */
  at?: string;
  isRepost?: boolean;
  /** a repost they put words of their own on (it counts as a post of theirs when Orbit asks how active they are) */
  ownWords?: boolean;
}

/**
 * The posts worth engaging with, best first: the person's own posts (not reposts) with some words in them, from the
 * last 45 days, newest first. At most five. Empty: the warm-up is the profile view only.
 */
export function warmUpPostCandidates(posts: WarmUpPostCandidate[], now: Date): WarmUpPostCandidate[] {
  const oldest = now.getTime() - WARMUP_AUTO_CAPS.postMaxAgeDays * DAY_MS;
  const seen = new Set<string>();
  return posts
    .filter((p) => {
      if (!p.id || p.isRepost || seen.has(p.id)) return false;
      seen.add(p.id);
      if (p.text.trim().length < 40) return false;
      const t = p.at ? Date.parse(p.at) : Number.NaN;
      // a post with no readable date is kept: LinkedIn lists the newest first
      return !Number.isFinite(t) || (t >= oldest && t <= now.getTime() + DAY_MS);
    })
    .map((p, i) => ({ p, i }))
    .sort((a, b) => {
      const ta = a.p.at ? Date.parse(a.p.at) : Number.NaN;
      const tb = b.p.at ? Date.parse(b.p.at) : Number.NaN;
      if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
      return a.i - b.i;
    })
    .slice(0, WARMUP_AUTO_CAPS.postCandidates)
    .map((x) => x.p);
}

/** The start of a post, cut at a word, for "like their post: …". */
export function postExcerpt(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const at = cut.lastIndexOf(' ');
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.]+$/, '')}…`;
}

const FLATTERY =
  /\b(amazing|awesome|incredible|inspiring|inspirational|brilliant|fantastic|insightful|great (post|insights?|share|read|points?)|love this|loved this|well said|so true|thanks for sharing|couldn'?t agree more|spot on)\b/i;

/**
 * What the writer's text becomes before the student sees it: plain quotes off, no em or en dashes, no exclamation
 * marks, one paragraph. Only ever applied to a draft, never to the text the student approved.
 */
export function tidyWarmUpComment(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/!+/g, '.')
    .replace(/\.{2,}$/g, '.')
    .replace(/,\s*\./g, '.')
    .trim();
}

/** Why a drafted comment is not offered: empty, too long, praise, a link, a hashtag or a mention. Empty: it is fine. */
export function warmUpCommentProblems(text: string): string[] {
  const t = text.trim();
  const out: string[] = [];
  if (!t) out.push('empty');
  if (t.length > WARMUP_AUTO_CAPS.commentMaxChars) out.push('too_long');
  if (FLATTERY.test(t)) out.push('flattery');
  if (/https?:\/\/|www\./i.test(t)) out.push('link');
  if (/(^|\s)#\w/.test(t)) out.push('hashtag');
  if (/(^|\s)@\w/.test(t) || /\{\{\d+\}\}/.test(t)) out.push('mention');
  return out;
}

/**
 * Whether the text the student approved can be posted as it is: some words, not over the length, and none of
 * LinkedIn's mention markers ({{0}}), which would be read as a tag. Returns what is wrong, in words for the sheet.
 */
export function approvedCommentError(text: string): string | undefined {
  if (!text.trim()) return 'Write the comment, or leave it out.';
  if (text.length > WARMUP_AUTO_CAPS.commentMaxChars)
    return `Keep the comment under ${WARMUP_AUTO_CAPS.commentMaxChars} characters.`;
  if (/\{\{\d+\}\}/.test(text)) return 'Take the double braces out of the comment.';
  return undefined;
}

// ---- the run, as the browser shows it -----------------------------------------------------------------------------

export type WarmUpStepStatus = 'pending' | 'running' | 'done' | 'skipped';
export type WarmUpRunStatus = 'running' | 'done' | 'stopped';

/** Why a run stopped before its last step. */
export type WarmUpStopReason =
  | 'cancelled'
  | 'replied'
  | 'messaged'
  | 'connected'
  /** the student sent them a connection request from Orbit (Connect) */
  | 'connect_sent'
  | 'do_not_contact'
  | 'hidden'
  | 'merged'
  | 'person_gone'
  | 'linkedin_disconnected'
  | 'linkedin_parked'
  | 'linkedin_sign_in'
  | 'linkedin_changed'
  | 'setting_off'
  /** Orbit no longer runs warm-up steps itself (AUTO_WARMUP_ENABLED): the steps left are the student's */
  | 'by_hand'
  /** LinkedIn would not take the request and it reads as a limit or a restriction on the account: nothing else goes */
  | 'linkedin_restricted'
  /** they read as someone pitching the student: Orbit sends them no request */
  | 'cold_pitch';

/** Why a step did not run, or how it ended. */
export type WarmUpStepNote =
  | 'post_gone'
  | 'failed'
  | 'unconfirmed'
  | 'already_reacted'
  | 'stopped'
  | 'no_profile'
  /** the comment came due without the student's OK of its words, so nothing was posted */
  | 'not_approved'
  /** the student skipped the comment */
  | 'left_out'
  /** the request went with no note: LinkedIn took none */
  | 'sent_no_note'
  /** LinkedIn may have the request, with no answer: Orbit did not try again, so it is never sent twice */
  | 'request_unconfirmed'
  /** LinkedIn would not take the request */
  | 'request_refused'
  /** a request to them was already waiting on LinkedIn */
  | 'already_requested'
  /** waiting for a daily or weekly limit: the step moved to the day shown */
  | 'moved_limit'
  /** the message is in Drafts for the student to send */
  | 'message_ready'
  /** the student sent the request sooner, so this step was left out */
  | 'sent_sooner';

export interface WarmUpRunStep {
  id: ID;
  seq: number;
  kind: WarmUpAutoKind;
  dueAt: string;
  status: WarmUpStepStatus;
  attempts: number;
  ranAt?: string;
  note?: WarmUpStepNote | string;
}

/** One automated warm-up as the server keeps it and the browser receives it (orbit.warmups with its steps). */
export interface WarmUpRun {
  id: ID;
  userId: ID;
  personId: ID;
  status: WarmUpRunStatus;
  stopReason?: WarmUpStopReason | string;
  /** the post the like and the comment go on; unset when the person has no recent post */
  post?: { url?: string; excerpt?: string; topic?: string; postedAt?: string };
  /** the comment the student approved, exactly as posted; null or unset when not approved (yet) or left out */
  comment?: string | null;
  /** the comment Orbit drafted, shown for the student's OK; it is never posted unless they approve it */
  commentDraft?: string | null;
  /** when the student decided on the comment (approved its words, or left it out); unset: it waits for their OK */
  commentApprovedAt?: string;
  /**
   * The words the run's connection request carries (at most LINKEDIN_NOTE_TARGET characters; empty: no note) and the
   * follow-up that goes after they accept. The student's press of Warm up approved them; they can change them until
   * the request goes.
   */
  note?: string | null;
  followUp?: string | null;
  /**
   * What their posts said when the run started (warmup/activity.ts): `active` got the two-day warm-up, `quiet` the
   * profile view and the request the same day, `unknown` the same because their posts could not be read.
   */
  activity?: 'active' | 'quiet' | 'unknown';
  steps: WarmUpRunStep[];
  startedAt: string;
  readyAt: string;
  finishedAt?: string;
  /** when the student was told it is done (the toast they saw); unset: not told yet */
  toldAt?: string;
  updatedAt?: string;
}

/**
 * The plan before anything runs: the post Orbit picked, the comment it drafted and the days of the steps. Nothing is
 * scheduled until it is started; the comment the student approves (edited or not, at Start or later on the plan) is
 * the only text that is ever posted.
 */
export interface WarmUpPreview {
  /** the preview's id: Start names it, so the post is the one the student saw */
  id: ID;
  personId: ID;
  /** null: no recent post, so the warm-up is the profile view only */
  post: { url?: string; excerpt: string; postedAt?: string } | null;
  /** the drafted comment; null when there is no post, or none could be written */
  comment: string | null;
  /** the steps with their days, the comment step included when there is a post */
  steps: AutoStepPlan[];
  timezone: string;
}

/**
 * Why a warm-up cannot be previewed or started right now. `off`: "Run warm-ups for me" is off; `not_connected` and
 * `sign_in`: LinkedIn is not connected, or needs a new sign-in; `unconfigured`: this server cannot reach LinkedIn;
 * `no_profile`: Orbit has no LinkedIn profile for the person; `unknown_person`: the server does not have the person
 * yet (they were added a moment ago); `blocked`: they are hidden or marked do not contact;
 * `busy`: LinkedIn cannot be read right now, try later; `running`: a warm-up for them is already under way;
 * `paused`: Orbit's own switch has warm-ups paused for everyone for now.
 */
export type WarmUpRefusal =
  | 'off'
  | 'not_connected'
  | 'sign_in'
  | 'unconfigured'
  | 'no_profile'
  | 'unknown_person'
  | 'blocked'
  | 'busy'
  | 'running'
  | 'paused';

export type WarmUpPreviewResult =
  | { ok: true; preview: WarmUpPreview }
  | { ok: false; reason: WarmUpRefusal; run?: WarmUpRun };
export type WarmUpStartResult =
  /** `already`: the one click found a run under way for the person, and that run is the answer */
  { ok: true; run: WarmUpRun; already?: boolean } | { ok: false; reason: WarmUpRefusal; run?: WarmUpRun };

/**
 * The student's OK (or Skip) of the drafted comment on a running warm-up. `gone`: no such run of theirs;
 * `too_late`: the comment step has run, been skipped, or come due; `decided`: other words were approved already.
 */
export type WarmUpCommentResult =
  | { ok: true; run: WarmUpRun }
  | { ok: false; reason: 'gone' | 'too_late' | 'decided'; run?: WarmUpRun };

/**
 * The student's change to the request's note or follow-up on a running warm-up. `gone`: no such run of theirs;
 * `too_late`: the request has gone, been skipped, or is going right now; `too_long`: the note is over the limit.
 */
export type WarmUpWordsResult =
  | { ok: true; run: WarmUpRun }
  | { ok: false; reason: 'gone' | 'too_late' | 'too_long'; run?: WarmUpRun };

/** A refusal in words for the student. */
export const WARMUP_REFUSAL_WORDS: Record<WarmUpRefusal, string> = {
  off: 'Run warm-ups for me is off in Settings. Turn it on, or do the steps yourself.',
  not_connected: 'Connect LinkedIn and Orbit runs this for you.',
  sign_in: 'LinkedIn needs you to sign in again. Reconnect it in Settings, then start the warm-up.',
  unconfigured: 'Orbit cannot reach LinkedIn right now. You can still do the steps yourself.',
  no_profile: 'Orbit has no LinkedIn profile for this person, so there is nothing to warm up on.',
  unknown_person: 'Orbit is still saving this person. Try again in a moment.',
  blocked: 'This person is hidden or marked do not contact, so Orbit will not start a warm-up.',
  busy: 'LinkedIn cannot be read right now. Try again in a little while.',
  running: 'A warm-up for this person is already under way.',
  paused: 'Warm-ups are paused for now.',
};

/** What each step is called while Orbit runs it. */
export const AUTO_STEP_LABELS: Record<WarmUpAutoKind, string> = {
  view_profile: 'Orbit views their profile',
  react_post: 'Orbit likes one recent post',
  comment_post: 'Orbit leaves the comment you approve',
  connect: 'Orbit sends the connection request',
  message: WARMUP_SEND_LABEL.message,
};

const MANUAL_LABELS: Record<WarmUpAutoKind, string> = {
  view_profile: 'Look at their profile and what they post about',
  react_post: 'React to one recent post that you genuinely find useful',
  comment_post: 'Leave one comment if a post is worth it: a question or an added point, not praise',
  connect: WARMUP_SEND_LABEL.connect,
  message: WARMUP_SEND_LABEL.message,
};

/** A step's note in words, for the person's page. */
export const WARMUP_STEP_NOTE_WORDS: Record<WarmUpStepNote, string> = {
  post_gone: 'The post is gone, so Orbit skipped this step.',
  failed: 'LinkedIn did not take this step, twice. Orbit skipped it.',
  unconfirmed: 'LinkedIn did not confirm the comment. Orbit did not try again, so it is never posted twice.',
  already_reacted: 'You had already reacted to this post.',
  stopped: 'Not run: the warm-up stopped first.',
  no_profile: 'Orbit could not find their LinkedIn profile.',
  not_approved: 'No comment was posted: it waited for your OK.',
  left_out: 'You left the comment out.',
  sent_no_note: 'LinkedIn took no note, so the request went without one.',
  request_unconfirmed:
    'LinkedIn did not confirm the request. Orbit did not try again, so it is never sent twice.',
  request_refused: 'LinkedIn did not take the request. You can send it yourself.',
  already_requested: 'A request to them was already waiting on LinkedIn.',
  moved_limit: 'Moved to stay under the daily limit.',
  message_ready: 'Your message is in Drafts.',
  sent_sooner: 'Left out: you sent the request sooner.',
};

/** The notes a step that is still waiting can carry (every other note closes a step). */
const PENDING_NOTES: ReadonlySet<string> = new Set(['moved_limit']);

/** Why a run stopped, in words. `first` is the person's first name. */
export function warmUpStopWords(reason: string | undefined, first: string): string {
  switch (reason) {
    case 'cancelled':
      return 'You stopped this warm-up.';
    case 'replied':
      return `${first} wrote to you, so Orbit stopped the warm-up.`;
    case 'messaged':
      return `You already wrote to ${first}, so Orbit stopped the warm-up.`;
    case 'connected':
      return `You and ${first} are connected now, so Orbit stopped the warm-up.`;
    case 'connect_sent':
      return `You sent ${first} a connection request, so Orbit stopped the warm-up.`;
    case 'do_not_contact':
      return `${first} is marked do not contact, so Orbit stopped the warm-up.`;
    case 'hidden':
    case 'merged':
    case 'person_gone':
      return `${first} is no longer in your list, so Orbit stopped the warm-up.`;
    case 'linkedin_sign_in':
      return 'LinkedIn needs you to sign in again, so Orbit stopped the warm-up. The steps left are yours to do.';
    case 'linkedin_disconnected':
    case 'linkedin_parked':
    case 'linkedin_changed':
      return 'LinkedIn is not connected, so Orbit stopped the warm-up. The steps left are yours to do.';
    case 'setting_off':
      return 'You turned off "Run warm-ups for me". The steps left are yours to do.';
    case 'by_hand':
      return 'Orbit no longer does warm-up steps for you. The steps left are yours to do.';
    case 'linkedin_restricted':
      return 'LinkedIn would not take the request and may be limiting your account, so Orbit stopped. Nothing else goes.';
    case 'cold_pitch':
      return `Orbit sends no request to ${first}: they read as someone pitching you.`;
    default:
      return 'Orbit stopped this warm-up.';
  }
}

/**
 * The chat's warm-up plan as a run stands: one action per step, done with the time it ran, skipped with why. A step
 * that engaged with the post carries the post's topic as its note, so the first message can name the post. A run Orbit
 * stopped hands the steps it never reached back to the student, open again under their manual labels; a run the
 * student stopped leaves them closed (the chat leaves the warm-up).
 */
export function planFromRun(run: WarmUpRun, slug: string): WarmUpPlan {
  const live = run.status !== 'stopped';
  // stopped by Orbit (LinkedIn needs a sign-in, the setting went off): the steps it never reached are the student's
  // to do, not steps anyone skipped. Stopped by the student: nothing is left to do.
  const handBack = run.status === 'stopped' && run.stopReason !== 'cancelled';
  const cancelled = run.status === 'stopped' && run.stopReason === 'cancelled';
  const actions: WarmUpAction[] = run.steps
    .slice()
    .sort((a, b) => a.seq - b.seq)
    .map((s) => {
      // a `message` step sends nothing: the message is the student's to send, whatever the run says. A request
      // LinkedIn would not take is theirs to send too.
      const mine =
        !cancelled && (s.kind === 'message' || (s.kind === 'connect' && s.note === 'request_refused'));
      const done = s.status === 'done' && !mine;
      const open =
        mine ||
        (handBack &&
          s.status !== 'done' &&
          (s.status !== 'skipped' || s.note === 'stopped' || PENDING_NOTES.has(s.note ?? '')));
      const skipped = s.status === 'skipped' && !open;
      const noteWords = !open && s.note ? WARMUP_STEP_NOTE_WORDS[s.note as WarmUpStepNote] : undefined;
      return {
        id: `w${s.seq}`,
        kind: s.kind,
        label: open && (!live || s.kind === 'connect') ? MANUAL_LABELS[s.kind] : AUTO_STEP_LABELS[s.kind],
        url:
          s.kind === 'view_profile' || s.kind === 'connect'
            ? linkedinProfileUrl(slug)
            : s.kind === 'message'
              ? linkedinMessageUrl(slug)
              : (run.post?.url ?? linkedinActivityUrl(slug)),
        dueAt: s.dueAt,
        ...(done ? { doneAt: s.ranAt ?? s.dueAt } : {}),
        ...(skipped ? { skippedAt: s.ranAt ?? run.finishedAt ?? s.dueAt } : {}),
        ...(done && (s.kind === 'react_post' || s.kind === 'comment_post') && run.post?.topic
          ? { note: run.post.topic }
          : {}),
        ...(noteWords ? { autoNote: noteWords } : {}),
      };
    });
  const last = actions[actions.length - 1];
  const sendDue = last && (last.kind === 'connect' || last.kind === 'message') ? last.dueAt : undefined;
  return {
    startedAt: run.startedAt,
    readyAt: run.status === 'done' ? (run.finishedAt ?? run.readyAt) : (sendDue ?? run.readyAt),
    actions,
    auto: {
      runId: run.id,
      status: run.status,
      ...(run.stopReason ? { stopReason: run.stopReason } : {}),
      ...(run.finishedAt ? { finishedAt: run.finishedAt } : {}),
      comment: run.comment ?? null,
      ...(run.commentDraft ? { commentDraft: run.commentDraft } : {}),
      ...(run.commentApprovedAt ? { commentApprovedAt: run.commentApprovedAt } : {}),
      ...(run.post?.url ? { postUrl: run.post.url } : {}),
      ...(run.post?.excerpt ? { postExcerpt: run.post.excerpt } : {}),
      ...(run.note !== undefined ? { note: run.note } : {}),
      ...(run.followUp !== undefined ? { followUp: run.followUp } : {}),
      ...(run.activity ? { activity: run.activity } : {}),
    },
  };
}

/**
 * Where a run stands, in one short line for a card. `time` turns an instant into a clock time in the student's zone
 * ("10:15 am"); `first` is the person's first name.
 *
 *   Day 1 of 2 · request goes tomorrow about 10:15 am      the warm-up of someone active
 *   Request goes tomorrow about 11:40 am                   a limit moved it past day 2
 *   Not active on LinkedIn lately · request goes today     no warm-up stages (warmup/activity.ts)
 *   Could not read their posts · request goes today        the same, when their posts could not be read
 *   Request sent · waiting for Priya to accept
 */
export function autoRunLine(
  plan: WarmUpPlan,
  now: Date,
  tz: string | undefined,
  time: (d: Date) => string,
  first?: string,
) {
  const acts = plan.actions;
  const send = acts.find((a) => a.kind === 'connect' || a.kind === 'message');
  if (send?.doneAt)
    return send.kind === 'connect'
      ? `Request sent · waiting for ${first?.trim() || 'them'} to accept`
      : 'Your message is ready';
  if (plan.auto?.status === 'done')
    return send?.kind === 'message' ? 'Your message is ready in Drafts' : 'Warm-up done';
  const warm = acts.filter((a) => a !== send);
  if (!send) {
    // a run from before the request was its last step
    const did: string[] = [];
    if (warm.some((a) => a.kind === 'view_profile' && a.doneAt)) did.push('profile viewed');
    if (warm.some((a) => a.kind === 'react_post' && a.doneAt)) did.push('post liked');
    return `Warming up · ${did.length ? did.join(', ') : 'starting'}`;
  }
  const day = autoDayLabel(send.dueAt, now, tz).toLowerCase();
  const goes =
    send.kind === 'message'
      ? `your message is ready ${day}`
      : `request goes ${day} about ${time(new Date(send.dueAt))}`;
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const activity = plan.auto?.activity;
  // nothing to warm up with: the view, then the request the same day
  if (activity === 'quiet')
    return `Not active on LinkedIn lately · ${send.kind === 'message' ? goes : `request goes ${day}`}`;
  if (activity === 'unknown')
    return `Could not read their posts · ${send.kind === 'message' ? goes : `request goes ${day}`}`;
  const firstStep = warm[0];
  const dayOne = wallKey(new Date(firstStep ? (firstStep.doneAt ?? firstStep.dueAt) : plan.startedAt), tz);
  const today = wallKey(now, tz);
  if (today < dayOne) return `Starts ${autoDayLabel(firstStep!.dueAt, now, tz).toLowerCase()}`;
  // past day 2 only when a limit moved the request: the new day, plainly
  const dayTwo = addDayKey(dayOne, 1);
  if (today > dayTwo || wallKey(new Date(send.dueAt), tz) > dayTwo) return cap(goes);
  return `Day ${today > dayOne ? 2 : 1} of 2 · ${goes}`;
}

/** Whether Orbit is running this plan right now (the student has nothing to do). */
export function autoWarmUpRunning(plan: WarmUpPlan | undefined): boolean {
  return plan?.auto?.status === 'running';
}

/**
 * Where the comment of a warm-up Orbit runs stands. `waiting`: Orbit drafted words and the comment step has not come
 * yet, so they wait for the student's OK (nothing is posted without it); `approved`: the student approved these exact
 * words; `none`: there is no comment to decide on (no post, left out, skipped, or the step is over).
 */
export type WarmUpCommentState =
  | { state: 'waiting'; draft: string; dueAt: string }
  | { state: 'approved'; text: string; dueAt?: string; posted: boolean }
  | { state: 'none' };

export function warmUpCommentState(plan: WarmUpPlan | undefined): WarmUpCommentState {
  const auto = plan?.auto;
  const step = plan?.actions.find((a) => a.kind === 'comment_post');
  if (!auto || !step) return { state: 'none' };
  if (auto.comment)
    return step.skippedAt
      ? { state: 'none' }
      : { state: 'approved', text: auto.comment, dueAt: step.dueAt, posted: !!step.doneAt };
  if (
    auto.status !== 'running' ||
    step.doneAt ||
    step.skippedAt ||
    auto.commentApprovedAt ||
    !auto.commentDraft
  )
    return { state: 'none' };
  return { state: 'waiting', draft: auto.commentDraft, dueAt: step.dueAt };
}

// ---- the plan in plain words --------------------------------------------------------------------------------------

/** "Today", "Tomorrow", "Wednesday" within the week, else "Mon, Dec 14", in the student's time zone. */
export function autoDayLabel(iso: string, now: Date, tz?: string): string {
  const key = wallKey(new Date(iso), tz);
  const today = wallKey(now, tz);
  const diff = Math.round((Date.parse(`${key}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);
  if (diff <= 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  const d = new Date(`${key}T12:00:00Z`);
  if (diff < 7) return d.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export interface AutoPlanLine {
  kind: WarmUpAutoKind;
  day: string;
  text: string;
}

/**
 * The whole plan in plain words: "Today: view Priya's profile." "Wednesday: like their post: …"
 * "Thursday: comment on that post." The comment's own words are shown under its line, where the student can edit them.
 */
export function autoPlanLines(o: {
  firstName: string;
  steps: { kind: WarmUpAutoKind; dueAt: string }[];
  postExcerpt?: string;
  now: Date;
  tz?: string;
}): AutoPlanLine[] {
  const name = o.firstName.trim() || 'their';
  const whose = name === 'their' ? 'their' : `${name}${/s$/i.test(name) ? "'" : "'s"}`;
  return o.steps.map((s) => ({
    kind: s.kind,
    day: autoDayLabel(s.dueAt, o.now, o.tz),
    text:
      s.kind === 'view_profile'
        ? `view ${whose} profile.`
        : s.kind === 'react_post'
          ? o.postExcerpt
            ? `like their post: "${o.postExcerpt}"`
            : 'like their most recent post.'
          : s.kind === 'connect'
            ? 'send the connection request.'
            : s.kind === 'message'
              ? 'your message is ready to send.'
              : 'comment on that post.',
  }));
}
