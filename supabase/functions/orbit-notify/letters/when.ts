/**
 * What Orbit emails a student, and when. Pure: the same student and hour always give the same answer.
 *
 * Two lanes. "person": someone or something real is waiting, so it goes soon. "idea": Orbit thinks this is worth their
 * time, so it has to earn its place: each idea is scored, one goes at most every two days, a student who uses Orbit
 * daily gets few, one who stopped answering gets fewer and then none.
 *
 * Time is in hours from a Monday at midnight in the student's own time zone, so days and weeks are plain division.
 */
export const DAY = 24;
export const WEEK = 168;

export type Lane = 'person' | 'idea';
export type Kind =
  | 'reply'
  | 'waiting'
  | 'help'
  | 'bounty'
  | 'tomorrow'
  | 'thanks'
  | 'broken'
  | 'ready'
  | 'first'
  | 'friends'
  | 'follow'
  | 'joined'
  | 'streak'
  | 'recap'
  | 'level'
  | 'medal'
  | 'cold'
  | 'quiet'
  | 'often';

interface Rule {
  lane: Lane;
  /** 0 to 100 */
  worth?: number;
  /** days until it is worth half */
  keeps?: number;
  /** days before the same kind again */
  rest?: number;
  /** hours after which it is no use */
  by?: number;
  /** hours to wait first */
  wait?: number;
  /** the hour of the day it starts to go */
  at?: number;
}

export const KINDS: Record<Kind, Rule> = {
  // the worker mails a question at once; this is one still unanswered the next day, or that came on a day with an email
  reply: { lane: 'person', wait: 20 },
  // two or more people in one
  waiting: { lane: 'person' },
  help: { lane: 'person' },
  bounty: { lane: 'person' },
  ready: { lane: 'person' },
  tomorrow: { lane: 'person', at: 18, by: 24 },
  thanks: { lane: 'person', wait: 2, by: 30 },
  broken: { lane: 'person', by: 96 },
  // sent by its own run, once ever (friendsEmail.ts); here so it is counted
  friends: { lane: 'idea', worth: 88, keeps: 2, rest: 9999 },
  first: { lane: 'idea', worth: 85, keeps: 6, rest: 5 },
  follow: { lane: 'idea', worth: 75, keeps: 10, rest: 6 },
  joined: { lane: 'idea', worth: 72, keeps: 4, rest: 3 },
  streak: { lane: 'idea', worth: 70, keeps: 0.5, rest: 7, by: 14 },
  recap: { lane: 'idea', worth: 68, keeps: 1, rest: 6, by: 40 },
  level: { lane: 'idea', worth: 66, keeps: 3, rest: 0 },
  medal: { lane: 'idea', worth: 62, keeps: 3, rest: 10 },
  cold: { lane: 'idea', worth: 60, keeps: 14, rest: 14 },
  quiet: { lane: 'idea', worth: 60, keeps: 20, rest: 12 },
  often: { lane: 'idea', worth: 100, keeps: 99, rest: 60 },
};

export const R = {
  /** hours Orbit has been closed before any email goes */
  away: 4,
  /** no email outside these hours */
  from: 9,
  to: 21,
  /** days between two ideas */
  gap: 2,
  /** an idea below this is not sent, and it goes up this much for each idea in the last 7 days */
  bar: 45,
  barStep: 12,
  /** the same kind again is worth half, and that wears off by half every 15 days */
  repeat: 0.5,
  forget: 15,
  /** ideas in a row that brought nobody back: half as many, then ask how often */
  half: 2,
  stop: 4,
  /** no ideas in a week that already has this many emails */
  most: 4,
  /** this many person emails in 7 days takes two ideas off the two weeks */
  busy: 3,
  /** days between person emails for someone who gets many, or who has left */
  slow: { busy: 2, away: 7 },
  /** when they usually open Orbit, until we know */
  hour: 17,
} as const;

/** ideas in 14 days, by how they use Orbit */
export const RHYTHM = { new: 6, daily: 2, some: 4, slipping: 3, away: 1, gone: 0 } as const;

export interface Item {
  /** the same thing never goes twice */
  id: string;
  kind: Kind;
  t: number;
  /** the person it is about */
  who?: string;
}
export interface Sent {
  t: number;
  lane: Lane;
  kind: Kind;
  ids: string[];
  who: string[];
}
export interface Student {
  joined: number;
  /** hours Orbit was open */
  seen: number[];
  sent: Sent[];
  items: Item[];
  /** 'all': no emails; 'ideas': only the ones where a person is waiting */
  off?: 'all' | 'ideas';
  /** paused until */
  quiet?: number;
}
export type Answer =
  | { send: Item[]; kind: Kind; lane: Lane }
  | { send: null; why: string; held: { id: string; why: string }[] };

export const lastSeen = (s: Student, now: number) => Math.max(s.joined, ...s.seen.filter((t) => t <= now));

export function rhythmOf(s: Student, now: number): keyof typeof RHYTHM {
  const idle = (now - lastSeen(s, now)) / DAY;
  if (idle >= 60) return 'gone';
  if (idle >= 21) return 'away';
  if (idle >= 7) return 'slipping';
  if (now - s.joined < 14 * DAY) return 'new';
  const days = new Set(s.seen.filter((t) => t <= now && t > now - WEEK).map((t) => Math.floor(t / DAY)));
  return days.size >= 4 ? 'daily' : 'some';
}

/** Ideas in a row, newest first, that nobody came back from within two days. */
export function ignored(s: Student, now: number): number {
  let n = 0;
  for (const m of s.sent.filter((m) => m.lane === 'idea' && m.t <= now - 2 * DAY).sort((a, b) => b.t - a.t)) {
    if (s.seen.some((t) => t > m.t && t <= m.t + 2 * DAY)) break;
    n++;
  }
  return n;
}

/** An hour ahead of when they usually open Orbit, inside the day. */
export function hourOf(s: Student, now: number): number {
  const h = s.seen
    .filter((t) => t <= now && t > now - 28 * DAY)
    .map((t) => t % DAY)
    .sort((a, b) => a - b);
  return h.length < 4 ? R.hour : Math.min(R.to - 1, Math.max(R.from, Math.floor(h[h.length >> 1]!) - 1));
}

const latest = (s: Student, of: (m: Sent) => boolean) => Math.max(-1e9, ...s.sent.filter(of).map((m) => m.t));

export function score(s: Student, it: Item, now: number): number {
  const k = KINDS[it.kind];
  // they opened Orbit since, so it is likely old news
  const news = s.seen.some((t) => t > it.t && t <= now) ? 0.7 : 1;
  const fresh = 0.5 ** ((now - it.t) / DAY / (k.keeps ?? 1));
  const again = 1 - R.repeat * 0.5 ** ((now - latest(s, (m) => m.kind === it.kind)) / DAY / R.forget);
  return Math.round((k.worth ?? 0) * news * fresh * again);
}

/** One hour of one student: the one email to send now, or why none. */
export function decide(s: Student, now: number): Answer {
  const hour = Math.floor(now % DAY);
  const held: { id: string; why: string }[] = [];
  const hold = (items: Item[], why: string) => {
    for (const i of items) held.push({ id: i.id, why });
  };
  const none = (why: string): Answer => ({ send: null, why, held });
  if (s.off === 'all') return none('off');
  if (s.quiet !== undefined && now < s.quiet) return none('paused');
  if (hour < R.from || hour >= R.to) return none('night');
  const seenAt = lastSeen(s, now);
  if (s.seen.length && now - seenAt < R.away) return none('app_open');
  if (s.sent.some((m) => Math.floor(m.t / DAY) === Math.floor(now / DAY))) return none('mailed_today');

  const open = s.items.filter((i) => i.t <= now && !s.sent.some((m) => m.ids.includes(i.id)));
  const rhythm = rhythmOf(s, now);
  const people = s.sent.filter((m) => m.lane === 'person' && m.t > now - WEEK).length;

  const due = open.filter((i) => {
    const k = KINDS[i.kind];
    if (k.lane !== 'person') return false;
    const why =
      k.by && now > i.t + k.by
        ? 'too_late'
        : k.wait && now < i.t + k.wait
          ? 'a_moment_first'
          : k.at && hour < k.at
            ? 'later_today'
            : // the same person again before the student came back: they already know
              i.who && s.sent.some((m) => m.lane === 'person' && m.who.includes(i.who!) && m.t > seenAt)
              ? 'told_already'
              : '';
    if (why) hold([i], why);
    return !why;
  });
  if (due.length) {
    // what has a clock goes on its own, first
    const timed = due.filter((i) => KINDS[i.kind].by);
    if (timed.length) return { send: [timed[0]!], kind: timed[0]!.kind, lane: 'person' };
    const every = rhythm === 'away' || rhythm === 'gone' ? R.slow.away : people >= R.busy ? R.slow.busy : 1;
    if (now - latest(s, (m) => m.lane === 'person') >= every * DAY - 6)
      return { send: due, kind: due.length > 1 ? 'waiting' : due[0]!.kind, lane: 'person' };
    hold(due, 'together_later');
  }

  if (s.off === 'ideas') return none('people_only');
  if (hour !== hourOf(s, now)) return none('not_their_hour');
  // asked how often, and no answer: silence until they come back
  if (s.sent.some((m) => m.kind === 'often' && m.t >= seenAt)) return none('asked_how_often');
  const last = latest(s, (m) => m.lane === 'idea');
  const spaced = now - last >= R.gap * DAY - 2;
  if (!spaced) return none('too_soon');
  const ig = ignored(s, now);
  if (ig >= R.stop)
    return { send: [{ id: `often:${Math.floor(now)}`, kind: 'often', t: now }], kind: 'often', lane: 'idea' };
  if (s.sent.filter((m) => m.t > now - WEEK).length >= R.most) return none('enough_this_week');
  let budget: number = RHYTHM[rhythm];
  if (ig >= R.half) budget = Math.floor(budget / 2);
  if (people >= R.busy) budget = Math.max(0, budget - 2);
  if (s.sent.filter((m) => m.lane === 'idea' && m.t > now - 14 * DAY).length >= budget)
    return none('enough_ideas');
  const bar = R.bar + R.barStep * s.sent.filter((m) => m.lane === 'idea' && m.t > now - WEEK).length;
  const ranked = open
    .filter((i) => {
      const k = KINDS[i.kind];
      if (k.lane !== 'idea') return false;
      const why =
        k.by && now > i.t + k.by
          ? 'too_late'
          : now - latest(s, (m) => m.kind === i.kind) < (k.rest ?? 0) * DAY
            ? 'same_kind_lately'
            : '';
      if (why) hold([i], why);
      return !why;
    })
    .map((i) => ({ i, n: score(s, i, now) }))
    .sort((a, b) => b.n - a.n);
  const best = ranked[0];
  if (!best) return none('nothing');
  if (best.n < bar) {
    hold(
      ranked.map((x) => x.i),
      'not_worth_it',
    );
    return none('not_worth_it');
  }
  return { send: [best.i], kind: best.i.kind, lane: 'idea' };
}

/** Whether an idea could go this hour at all, so the costly ones are only worked out then. */
export function ideaHour(s: Student, now: number): boolean {
  const a = decide({ ...s, items: [] }, now);
  return !!a.send || a.why === 'nothing';
}
