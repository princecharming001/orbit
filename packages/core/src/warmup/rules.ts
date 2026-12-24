import type { WarmUpAction, WarmUpPlan } from '../types';
import { dateFormat } from '../util/memo';

/**
 * LinkedIn warm-up: before a cold LinkedIn request, be visible to the person for a day (look at their profile, react
 * to a recent post), then send the connection request. It takes two calendar days at most, in the student's timezone,
 * weekends included, and it ends with the request (or, for someone the student can already message, the message):
 *
 *   day 1 (the day it starts)  look at their profile; react to one recent post
 *   day 2 (the next day)       one comment if a post is worth it (by hand only, and it can be skipped); then the last
 *                              step, the connection request with its note, and the follow-up for after they accept
 *
 * There are two ways to run it:
 *
 * - by Orbit (an Orbit account with the student's own LinkedIn connected): one press of Warm up starts it and the
 *   server runs the view, the like and the request from their LinkedIn account, inside the limits of
 *   `WARMUP_AUTO_CAPS` (./auto.ts). The press is the student's approval of the request and of the follow-up's words,
 *   which they can read and change on the plan until the request goes. Orbit posts no comment;
 * - by hand (the local copy, the demo, an account with no LinkedIn connected): the student does each step through a
 *   link, and the last step opens the request with its note and follow-up for their own tap.
 */
export function linkedinActivityUrl(slug: string): string {
  return `https://www.linkedin.com/in/${slug}/recent-activity/all/`;
}
export function linkedinProfileUrl(slug: string): string {
  return `https://www.linkedin.com/in/${slug}/`;
}
export function linkedinMessageUrl(slug: string): string {
  return `https://www.linkedin.com/messaging/compose/?recipient=${encodeURIComponent(slug)}`;
}

/** A warm-up takes this many calendar days at most: the day it starts and the next one. */
export const WARMUP_DAYS = 2;
/** The hour of the day (the student's time) a by-hand step is due from. */
const STEP_HOUR = 10;

/** How a warm-up ends: a connection request, or a message to someone the student can already write to. */
export type WarmUpSendKind = 'connect' | 'message';

/** Whether this step is the last one: the request (or the message) the warm-up leads to. */
export function isSendStep(a: Pick<WarmUpAction, 'kind'>): boolean {
  return a.kind === 'connect' || a.kind === 'message';
}

/** The plan's last step, when it has one (plans made before the 2-day warm-up had none). */
export function warmUpSendStep(plan: Pick<WarmUpPlan, 'actions'>): WarmUpAction | undefined {
  const last = plan.actions[plan.actions.length - 1];
  return last && isSendStep(last) ? last : undefined;
}

/** The steps before the last one: the view, the react, the comment. */
export function warmUpWarmSteps(plan: Pick<WarmUpPlan, 'actions'>): WarmUpAction[] {
  return plan.actions.filter((a) => !isSendStep(a));
}

export const WARMUP_SEND_LABEL: Record<WarmUpSendKind, string> = {
  connect: 'Send the connection request',
  message: 'Send your message',
};

export function warmUpSendStepOf(
  slug: string,
  kind: WarmUpSendKind,
  id: string,
  dueAt: string,
): WarmUpAction {
  return {
    id,
    kind,
    label: WARMUP_SEND_LABEL[kind],
    url: kind === 'connect' ? linkedinProfileUrl(slug) : linkedinMessageUrl(slug),
    dueAt,
  };
}

const DAY_MS = 86_400_000;
const pad2 = (n: number) => String(n).padStart(2, '0');

/** Wall-clock parts of `ms` in `tz` (or in the runtime's zone when tz is unset), as a UTC timestamp. */
export function wallClock(ms: number, tz?: string): number {
  if (!tz) {
    const d = new Date(ms);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds());
  }
  const parts = dateFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
}

/** The instant that reads `hour`:`minute` on calendar day `key` (YYYY-MM-DD) in `tz`. */
export function atLocalHour(key: string, hour: number, tz?: string, minute = 0): Date {
  const target = Date.parse(`${key}T${pad2(hour)}:${pad2(minute)}:00Z`);
  let guess = target;
  // two passes settle the offset across a DST change
  for (let i = 0; i < 2; i++) guess = target - (wallClock(guess, tz) - guess);
  return new Date(guess);
}

/** The calendar day `n` days after `key` (YYYY-MM-DD). */
export function addDayKey(key: string, n: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The warm-up plan: two calendar days in the student's timezone, weekends included. The profile view is due when the
 * plan starts (or at 10:00 that day if they start in the early morning), never earlier, so a plan started in the
 * afternoon is not born overdue; the react shares that day. The comment and the last step, the connection request
 * (`needsRequest`, the default) or the message to someone they can already write to, are due the next day. Nothing is
 * ever due later than that.
 */
export function buildWarmUpPlan(
  slug: string,
  startedAt: Date,
  tz?: string,
  opts: { needsRequest?: boolean } = {},
): WarmUpPlan {
  const day1 = wallKey(startedAt, tz);
  const day2 = addDayKey(day1, WARMUP_DAYS - 1);
  const first = new Date(
    Math.max(startedAt.getTime(), atLocalHour(day1, STEP_HOUR, tz).getTime()),
  ).toISOString();
  const second = atLocalHour(day2, STEP_HOUR, tz).toISOString();
  const actions: WarmUpAction[] = [
    {
      id: 'w1',
      kind: 'view_profile',
      label: 'Look at their profile and what they post about',
      url: linkedinProfileUrl(slug),
      dueAt: first,
    },
    {
      id: 'w2',
      kind: 'react_post',
      label: 'React to one recent post that you genuinely find useful',
      url: linkedinActivityUrl(slug),
      dueAt: first,
    },
    {
      id: 'w3',
      kind: 'comment_post',
      label: 'Leave one comment if a post is worth it: a question or an added point, not praise',
      url: linkedinActivityUrl(slug),
      dueAt: second,
    },
    warmUpSendStepOf(slug, opts.needsRequest === false ? 'message' : 'connect', 'w4', second),
  ];
  return { startedAt: startedAt.toISOString(), readyAt: second, actions };
}

/**
 * Whether a warm-up step's day has come, in the student's timezone. A step is offered on its own day, not the moment
 * the previous one is done: three steps in ten minutes is not a warm-up.
 */
export function warmUpStepDue(action: WarmUpAction, now: Date, tz?: string): boolean {
  return wallKey(new Date(action.dueAt), tz) <= wallKey(now, tz);
}

/** YYYY-MM-DD of `d` in `tz` (or the runtime's zone when tz is unset). */
export function wallKey(d: Date, tz?: string): string {
  return new Date(wallClock(d.getTime(), tz)).toISOString().slice(0, 10);
}

export function warmUpProgress(
  plan: WarmUpPlan,
  now: Date,
  /** the student's IANA timezone: days are counted there (the runtime's zone when unset) */
  tz?: string,
): {
  /** warm-up steps done, skipped and in all: the last step (the request) is not counted here */
  done: number;
  skipped: number;
  total: number;
  /** the last step is the thing to do now: the request (or the message) is offered to the student */
  ready: boolean;
  /** the student skipped every warm-up step: the request goes out cold, by their choice */
  skippedAll: boolean;
  /** when the last step is offered, once every warm-up step is resolved (or its planned day) */
  readyFrom: string;
  nextAction?: WarmUpAction;
  overdue: boolean;
  /** the last step, when the plan has one */
  sendStep?: WarmUpAction;
  /** the request (or the message) went: the warm-up is over */
  sent: boolean;
} {
  const send = warmUpSendStep(plan);
  const warm = send ? plan.actions.slice(0, -1) : plan.actions;
  const done = warm.filter((a) => a.doneAt).length;
  const skipped = warm.filter((a) => a.skippedAt && !a.doneAt).length;
  const next = plan.actions.find((a) => !a.doneAt && !a.skippedAt);
  const resolved = done + skipped === warm.length;
  const skippedAll = resolved && done === 0;
  const sent = !!send?.doneAt;
  const sendOpen = !!send && !send.doneAt && !send.skippedAt;
  // a warm-up Orbit runs is over when the server says so, and not before (a step waiting for a daily cap is not a
  // step the student skipped). Orbit sends the request itself; what is left for the student once it is over is a
  // message to someone they can already write to, or the request of a run from before Orbit sent requests
  if (plan.auto && plan.auto.status !== 'stopped') {
    const over = plan.auto.status === 'done';
    const ready = over && (send ? sendOpen : true);
    return {
      done,
      skipped,
      total: warm.length,
      ready,
      skippedAll: ready && done === 0,
      readyFrom: over ? (plan.auto.finishedAt ?? plan.readyAt) : plan.readyAt,
      nextAction: over ? (sendOpen ? send : undefined) : next,
      overdue: false,
      ...(send ? { sendStep: send } : {}),
      sent,
    };
  }
  if (!send) {
    // a plan from before the 2-day warm-up that nobody has brought up to date yet (`replanWarmUp` adds its last
    // step): the old reading, so it never crashes and never asks twice
    const planned = new Date(plan.readyAt).getTime();
    const ready = skippedAll || (done >= 1 && (resolved || now.getTime() >= planned));
    return {
      done,
      skipped,
      total: warm.length,
      ready,
      skippedAll,
      readyFrom: new Date(ready ? Math.min(planned, now.getTime()) : planned).toISOString(),
      nextAction: next,
      overdue: !!next && new Date(next.dueAt).getTime() < now.getTime() - DAY_MS,
      sent: false,
    };
  }
  // three steps in ten minutes is not a warm-up: the request waits for its own day (day 2), unless the student
  // skipped every step, or chose to send it now (which moves its day to today)
  const ready = sendOpen && resolved && (skippedAll || warmUpStepDue(send, now, tz));
  return {
    done,
    skipped,
    total: warm.length,
    ready,
    skippedAll: skippedAll && !sent,
    readyFrom: skippedAll && sendOpen ? now.toISOString() : send.dueAt,
    nextAction: next,
    overdue: !!next && new Date(next.dueAt).getTime() < now.getTime() - DAY_MS,
    sendStep: send,
    sent,
  };
}

const DAY_ONE_KINDS: ReadonlySet<WarmUpAction['kind']> = new Set(['view_profile', 'react_post', 'follow']);

/**
 * Bring a by-hand plan up to date, whenever it is read. Returns the plan as it should stand now, or undefined when
 * nothing changes. Never destructive: steps done or skipped stay as they are.
 *
 * - A plan from before the 2-day warm-up gets its last step (the request).
 * - `needsRequest` says how it ends: a connection request, or a message to someone the student can already write to.
 * - `sentAt`: the request (or the first message) went. The last step is done then, and steps still open are closed.
 * - Nothing stays due on a day that is over (a warm-up the student fell behind on), and nothing is due later than
 *   tomorrow. Weekends count like any day. With a step done on an earlier day, or with every step skipped, everything
 *   left is due today. Otherwise the view and the react are due today and the request tomorrow at the latest.
 *
 * A warm-up Orbit runs keeps the server's times: a step waiting for a cap is moved there, not here.
 */
export function replanWarmUp(
  plan: WarmUpPlan,
  now: Date,
  tz?: string,
  opts: { needsRequest?: boolean; sentAt?: string; slug?: string } = {},
): WarmUpPlan | undefined {
  if (plan.auto && plan.auto.status !== 'stopped') return undefined;
  let actions = plan.actions;
  let changed = false;
  const slug = opts.slug ?? slugOf(plan);
  let send = warmUpSendStep(plan);
  if (!send) {
    const kind: WarmUpSendKind = opts.needsRequest === false ? 'message' : 'connect';
    // the old plan's first-message date: the dates below pull it in
    send = warmUpSendStepOf(slug, kind, `w${actions.length + 1}`, plan.readyAt);
    actions = [...actions, send];
    changed = true;
  }
  if (!send.doneAt && !opts.sentAt && opts.needsRequest !== undefined) {
    const kind: WarmUpSendKind = opts.needsRequest ? 'connect' : 'message';
    if (send.kind !== kind) {
      const was = send;
      const swapped = warmUpSendStepOf(slug, kind, was.id, was.dueAt);
      actions = actions.map((a) => (a === was ? swapped : a));
      send = swapped;
      changed = true;
    }
  }
  if (opts.sentAt) {
    const at = opts.sentAt;
    const closed = actions.map((a) =>
      a.doneAt || a.skippedAt ? a : isSendStep(a) ? { ...a, doneAt: at } : { ...a, skippedAt: at },
    );
    const moved = closed.some((a, i) => a !== actions[i]);
    return moved || changed ? { ...plan, actions: closed } : undefined;
  }
  const today = wallKey(now, tz);
  const tomorrow = addDayKey(today, 1);
  const warm = actions.filter((a) => !isSendStep(a));
  const spread = warm.some((a) => a.doneAt && wallKey(new Date(a.doneAt), tz) < today);
  const skippedAll = warm.every((a) => a.doneAt || a.skippedAt) && !warm.some((a) => a.doneAt);
  const later = spread || skippedAll ? today : tomorrow;
  const at = (key: string) => {
    const t = atLocalHour(key, STEP_HOUR, tz);
    // a step moved to today is due now, not later today
    return (key === today && t.getTime() > now.getTime() ? now : t).toISOString();
  };
  const dated = actions.map((a) => {
    if (a.doneAt || a.skippedAt) return a;
    const target = DAY_ONE_KINDS.has(a.kind) ? today : later;
    const day = wallKey(new Date(a.dueAt), tz);
    return day < today || day > target ? { ...a, dueAt: at(target) } : a;
  });
  if (dated.some((a, i) => a !== actions[i])) changed = true;
  const last = warmUpSendStep({ actions: dated });
  const readyAt = last && !last.doneAt ? last.dueAt : plan.readyAt;
  if (!changed && readyAt === plan.readyAt) return undefined;
  return { ...plan, readyAt, actions: dated };
}

/** The student chose to send the request now: the warm-up steps left are skipped and the last step is due now. */
export function skipToSendStep(plan: WarmUpPlan, now: Date): WarmUpPlan {
  const at = now.toISOString();
  const actions = plan.actions.map((a) =>
    a.doneAt || a.skippedAt ? a : isSendStep(a) ? { ...a, dueAt: at } : { ...a, skippedAt: at },
  );
  return { ...plan, readyAt: at, actions };
}

/** The person's LinkedIn name in a plan's links ("https://www.linkedin.com/in/<slug>/"). */
function slugOf(plan: Pick<WarmUpPlan, 'actions'>): string {
  for (const a of plan.actions) {
    const m = /linkedin\.com\/in\/([^/?#]+)/.exec(a.url);
    if (m) return decodeURIComponent(m[1]!);
  }
  return '';
}

/**
 * Which day of the warm-up it is, 1 or 2, in the student's timezone: counted from the day of the first step (a run
 * started in the evening begins the next morning), and never past 2.
 */
export function warmUpDay(plan: Pick<WarmUpPlan, 'startedAt' | 'actions'>, now: Date, tz?: string): 1 | 2 {
  const first = plan.actions[0];
  const from = wallKey(new Date(first ? (first.doneAt ?? first.dueAt) : plan.startedAt), tz);
  return wallKey(now, tz) > from ? 2 : 1;
}
