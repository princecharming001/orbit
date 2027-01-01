/**
 * The personal ELO: one number every student has, that moves with what they do to grow their network and what comes of
 * it. It is not the school groups' reputation (groupCommunity.ts), which only members vote on.
 *
 * It works like a chess rating. Everything a student does or earns has a difficulty, on the same scale as the score,
 * and is worth `points / (1 + 10^((score - difficulty) / 400))`: a reply from a senior stranger is a hard win and pays
 * at every level, a reply from someone they already talk to is an easy one and soon pays nothing. So the same week
 * lifts a new student a lot and a strong one a little, and the top level takes hard wins, for months.
 *
 * - It is counted day by day from the student's own rows (`profileStats` facts), so it needs no table and reads the
 *   same on every device.
 * - Difficulty uses only what was true before the message: whether they were already connected or had talked, and how
 *   senior the person is. The strength of a tie is left out: it rises when someone answers, and would make the win that
 *   raised it look easy.
 * - Effort (messages, requests, warm-up steps) has a daily and a weekly limit, and fades to nothing between EFFORT_FADE
 *   and Galaxy: no amount of sending gets there without anyone answering.
 * - One reply per person counts in REPLY_AGAIN_DAYS: a second one is an ordinary conversation.
 * - Nobody loses points for not being answered. Only going quiet costs, only from Solar system up, and only after
 *   QUIET_DAYS (finals and a winter break are free). From Galaxy up it takes a reply, a chat or an intro to count as
 *   not quiet.
 * - A level just reached is safe for HOLD_DAYS.
 * - The first NEW_DAYS on Orbit count double, so the first levels come quickly.
 * - What someone did before joining (up to PLACEMENT_DAYS back) places them, at most at the top of Star.
 */
import { isSeniorTitle } from '../drafts/sector';
import {
  dayKey,
  FOLLOW_UP_AFTER_MS,
  ms,
  type ProfileInput,
  type ProfileStats,
  type ProfileTouch,
  weekStartOf,
} from './stats';

/** where everyone starts, and the lowest the score goes */
export const ELO_BASE = 800;
/** days the page draws */
export const ELO_WINDOW_DAYS = 120;
/** days before joining that count towards where someone starts */
export const PLACEMENT_DAYS = 120;
/** the furthest back the score is ever counted from */
const MAX_DAYS = 365;
/** the first days on Orbit, worth NEW_TIMES as much */
export const NEW_DAYS = 14;
const NEW_TIMES = 2;
export const HOLD_DAYS = 14;
export const QUIET_DAYS = 21;
export const REPLY_AGAIN_DAYS = 30;
/** a week with this many days of doing something earns the week's bonus, once */
export const WEEK_DAYS = 3;
const WEEK_POINTS = 10;
const WEEK_DIFFICULTY = 1000;

export type EloKind =
  | 'first_message'
  | 'follow_up'
  | 'answered'
  | 'connect'
  | 'warm_up'
  | 'reply_earned'
  | 'chat_booked'
  | 'chat_done'
  | 'intro_asked'
  | 'intro_made'
  | 'week'
  | 'quiet'
  | 'no_result';

type Counted = Exclude<EloKind, 'week' | 'quiet' | 'no_result'>;

export interface EloRule {
  /** the most one can be worth, to someone far below its difficulty */
  points: number;
  /** most that count in one day */
  cap: number;
  /** effort only: most that count in one week */
  week?: number;
  /** effort and intros: how hard it is. A reply or a chat is as hard as the person (`TIER`) */
  difficulty?: number;
  one: string;
  many: string;
}

export const ELO_RULES: Record<Counted, EloRule> = {
  first_message: {
    points: 10,
    cap: 5,
    week: 10,
    difficulty: 950,
    one: 'first message',
    many: 'first messages',
  },
  follow_up: { points: 10, cap: 4, week: 8, difficulty: 950, one: 'follow-up', many: 'follow-ups' },
  answered: { points: 6, cap: 5, week: 10, difficulty: 900, one: 'reply sent', many: 'replies sent' },
  connect: {
    points: 6,
    cap: 6,
    week: 10,
    difficulty: 850,
    one: 'connection request',
    many: 'connection requests',
  },
  warm_up: { points: 4, cap: 4, week: 10, difficulty: 800, one: 'warm-up step', many: 'warm-up steps' },
  intro_asked: {
    points: 10,
    cap: 3,
    week: 4,
    difficulty: 1050,
    one: 'intro asked for',
    many: 'intros asked for',
  },
  reply_earned: { points: 24, cap: 5, one: 'reply earned', many: 'replies earned' },
  chat_booked: { points: 12, cap: 3, one: 'chat booked', many: 'chats booked' },
  chat_done: { points: 32, cap: 3, one: 'chat had', many: 'chats had' },
  intro_made: { points: 32, cap: 3, difficulty: 1500, one: 'intro made', many: 'intros made' },
};

/** How hard someone is to hear back from: already talking, connected but never talked, a stranger. */
export const TIER = { known: 1000, connected: 1150, stranger: 1350 } as const;
/** a director, a partner, a founder */
export const SENIOR_HARDER = 200;
/** getting someone on a call is harder than getting an answer */
const CHAT_HARDER = 150;

export interface EloItem {
  kind: EloKind;
  count: number;
  /** whole points; the day's items add up to its change */
  points: number;
}

export interface EloDay {
  /** local YYYY-MM-DD */
  day: string;
  delta: number;
  /** the score at the end of the day */
  elo: number;
  items: EloItem[];
  /** something the student did that day (not counting replies they got) */
  active: boolean;
}

export interface EloLevelInfo {
  name: string;
  floor: number;
  next?: { name: string; at: number };
}

export interface PersonalElo {
  elo: number;
  /** oldest first, through today */
  days: EloDay[];
  today: EloDay;
  yesterday: EloDay;
  /** days in a row with something done, through yesterday or today */
  streak: number;
  /** highest score so far */
  best: number;
  level: EloLevelInfo;
}

/** `quiet` is what each further quiet day takes at that level. */
export const ELO_LEVELS: { name: string; floor: number; quiet: number }[] = [
  { name: 'Moon', floor: ELO_BASE, quiet: 0 },
  { name: 'Planet', floor: 1000, quiet: 0 },
  { name: 'Star', floor: 1200, quiet: 0 },
  { name: 'Solar system', floor: 1400, quiet: 2 },
  { name: 'Galaxy', floor: 1700, quiet: 3 },
  { name: 'Black hole', floor: 2000, quiet: 4 },
];
const GALAXY = 4;
/** effort is worth all of itself up to the first, nothing from the second */
const EFFORT_FADE = [ELO_LEVELS[3]!.floor, ELO_LEVELS[GALAXY]!.floor] as const;
/** the most that what came before Orbit is worth: just under Solar system. It levels off over the last PLACED_EASE */
const PLACED_AT_MOST = ELO_LEVELS[3]!.floor - 1;
const PLACED_EASE = 200;

const levelIndex = (elo: number) => {
  let i = 0;
  for (let k = 0; k < ELO_LEVELS.length; k++) if (elo >= ELO_LEVELS[k]!.floor) i = k;
  return i;
};

export function eloLevelOf(elo: number): EloLevelInfo {
  const i = levelIndex(elo);
  const at = ELO_LEVELS[i]!;
  const nx = ELO_LEVELS[i + 1];
  return { name: at.name, floor: at.floor, ...(nx && { next: { name: nx.name, at: nx.floor } }) };
}

/** What something worth at most `points` earns at this score, given how hard it is. */
export function eloGain(points: number, difficulty: number, elo: number): number {
  return points / (1 + 10 ** ((elo - difficulty) / 400));
}

/** Whether what someone who joined at `createdAt` does now counts double. */
export function inNewDays(createdAt: string | undefined, now: Date): boolean {
  const joined = ms(createdAt);
  if (!Number.isFinite(joined)) return false;
  const until = noon(dayKey(joined));
  until.setDate(until.getDate() + NEW_DAYS);
  return dayKey(now.getTime()) < dayKey(until.getTime());
}

/** The most a first message, a reply and a call can each earn at this score, in whole points. */
export function eloAtMost(elo: number, isNew: boolean): { message: number; reply: number; call: number } {
  const most = (kind: Counted, difficulty: number) =>
    Math.round(eloGain(ELO_RULES[kind].points, difficulty, elo) * (isNew ? NEW_TIMES : 1));
  const hardest = TIER.stranger + SENIOR_HARDER;
  return {
    message: Math.round(
      eloGain(ELO_RULES.first_message.points, ELO_RULES.first_message.difficulty!, elo) *
        effortLeft(elo) *
        (isNew ? NEW_TIMES : 1),
    ),
    reply: most('reply_earned', hardest),
    call: most('chat_done', hardest + CHAT_HARDER),
  };
}

/** How much of effort still counts at this score. */
const effortLeft = (elo: number) =>
  Math.max(0, Math.min(1, (EFFORT_FADE[1] - elo) / (EFFORT_FADE[1] - EFFORT_FADE[0])));

/** "3 follow-ups", "1 reply earned" */
export function eloItemLabel(it: EloItem): string {
  if (it.kind === 'week') return `${it.count} days this week`;
  if (it.kind === 'quiet') return 'Quiet day';
  if (it.kind === 'no_result') return 'No replies lately';
  const r = ELO_RULES[it.kind];
  return `${it.count} ${it.count === 1 ? r.one : r.many}`;
}

/** Whole numbers near `parts` that add up to `total`: the largest leftovers are rounded up first. */
function wholeParts(parts: number[], total: number): number[] {
  const sum = parts.reduce((a, b) => a + b, 0);
  if (sum <= 0) return parts.map(() => 0);
  const exact = parts.map((p) => (p / sum) * total);
  const out = exact.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  for (const i of exact
    .map((_, k) => k)
    .sort((a, b) => exact[b]! - out[b]! - (exact[a]! - out[a]!) || a - b)) {
    if (left <= 0) break;
    out[i]!++;
    left--;
  }
  return out;
}

const IN = new Set(['email_in', 'linkedin_in']);
const DAY = 86_400_000;

/** One thing that happened, with its difficulty when that depends on the person. */
interface Happened {
  kind: Counted;
  difficulty?: number;
}

/** The personal ELO from the student's rows and `profileStats` over them. */
export function personalElo(input: ProfileInput, stats: ProfileStats): PersonalElo {
  const now = input.now;
  const today = dayKey(now.getTime());
  const byDay = new Map<string, Happened[]>();
  const add = (t: number, kind: Counted, difficulty?: number) => {
    if (!Number.isFinite(t) || t > now.getTime()) return;
    const d = dayKey(t);
    const list = byDay.get(d);
    const h = { kind, difficulty };
    if (list) list.push(h);
    else byDay.set(d, [h]);
  };
  const f = stats.facts;

  /** How hard this person was to reach at `t`, from what was already true then. */
  const difficultyOf = (personId: string, t: number): number => {
    const heard = (x: ProfileTouch) => (IN.has(x.kind) || x.kind === 'meeting') && ms(x.occurredAt) < t;
    if ((f.touchesByPerson.get(personId) ?? []).some(heard)) return TIER.known;
    const who = f.peopleById.get(personId);
    const connected = ms(who?.connectedOn);
    // a request accepted the same day was a stranger's: LinkedIn dates its note by the day it was accepted
    const base = Number.isFinite(connected) && dayKey(connected) < dayKey(t) ? TIER.connected : TIER.stranger;
    return base + (isSeniorTitle(who?.title) ? SENIOR_HARDER : 0);
  };

  // what the student sent: the first message to someone, a follow-up (a day or more after their last message, with no
  // answer between), or answering them (a message after one of theirs, once a day for each person)
  const firstAt = new Map(f.firstSends.map((s) => [s.personId, s.at]));
  const inboundOf = (pid: string) =>
    (f.touchesByPerson.get(pid) ?? []).filter((t) => IN.has(t.kind)).map((t) => ms(t.occurredAt));
  const byPerson = new Map<string, number[]>();
  for (const o of f.sent) {
    if (o.untimed) continue;
    const t = ms(o.sentAt);
    if (!Number.isFinite(t)) continue;
    const list = byPerson.get(o.personId);
    if (list) list.push(t);
    else byPerson.set(o.personId, [t]);
  }
  for (const [pid, times] of byPerson) {
    times.sort((a, b) => a - b);
    const ins = inboundOf(pid);
    const first = firstAt.get(pid);
    const answeredOn = new Set<string>();
    const answer = (t: number) => {
      const d = dayKey(t);
      if (!answeredOn.has(d)) add(t, 'answered');
      answeredOn.add(d);
    };
    let prev: number | undefined;
    for (const t of times) {
      if (first !== undefined && t === first) add(t, 'first_message');
      else if (prev !== undefined) {
        const answeredThem = ins.some((i) => i > prev! && i <= t);
        if (answeredThem) answer(t);
        else if (t - prev >= FOLLOW_UP_AFTER_MS) add(t, 'follow_up');
      } else if (ins.some((i) => i <= t)) answer(t);
      prev = t;
    }
  }
  // a message sent outside Orbit that the touches show but `sent` does not know is still effort: LinkedIn comments
  for (const [, touches] of f.touchesByPerson)
    for (const t of touches) if (t.kind === 'linkedin_comment_out') add(ms(t.occurredAt), 'warm_up');
  for (const at of input.connectRequests ?? []) add(ms(at), 'connect');
  for (const at of input.warmupSteps ?? []) add(ms(at), 'warm_up');

  // what came of it. `replies` is oldest first
  const lastReply = new Map<string, number>();
  for (const r of f.replies) {
    const had = lastReply.get(r.personId);
    if (had !== undefined && r.at - had < REPLY_AGAIN_DAYS * DAY) continue;
    lastReply.set(r.personId, r.at);
    add(r.at, 'reply_earned', difficultyOf(r.personId, r.sentAt));
  }
  /** a chat is as hard as the person was before the first word with them; after a first chat they are someone known */
  const chatDifficulty = (personId: string, again: boolean) => {
    if (again) return TIER.known + CHAT_HARDER;
    const opened = firstAt.get(personId);
    return (opened === undefined ? TIER.known : difficultyOf(personId, opened)) + CHAT_HARDER;
  };
  const met = new Set<string>();
  for (const c of f.completedChats) {
    add(c.at, 'chat_done', chatDifficulty(c.personId, met.has(c.personId)));
    met.add(c.personId);
  }
  const personOf = new Map(input.chats.map((c) => [c.id, c.personId]));
  const booked = new Set<string>();
  for (const e of input.stageEvents) {
    if (e.toStage !== 'scheduled' || e.status === 'rejected' || e.status === 'proposed') continue;
    if (booked.has(e.chatId)) continue;
    booked.add(e.chatId);
    add(ms(e.createdAt), 'chat_booked', chatDifficulty(personOf.get(e.chatId) ?? '', false));
  }
  for (const r of input.introRequests) {
    if (r.askedAt) add(ms(r.askedAt), 'intro_asked');
    if ((r.status === 'intro_made' || r.status === 'meeting') && r.outcomeAt)
      add(ms(r.outcomeAt), 'intro_made');
  }

  // walk from where they started, a day at a time. The start does not move from one day to the next (until it is a
  // year back), so yesterday's score is still yesterday's score tomorrow
  const firstDay = [...byDay.keys()].sort()[0];
  const joinedAt = ms(input.user.createdAt);
  const joined = Number.isFinite(joinedAt) ? dayKey(joinedAt) : (firstDay ?? today);
  const start = noon(joined);
  start.setDate(start.getDate() - PLACEMENT_DAYS);
  const oldest = noon(today);
  oldest.setDate(oldest.getDate() - (MAX_DAYS - 1));
  const drawn = noon(today);
  drawn.setDate(drawn.getDate() - (ELO_WINDOW_DAYS - 1));
  const from = new Date(Math.min(Math.max(start.getTime(), oldest.getTime()), drawn.getTime()));
  const newUntil = noon(joined);
  newUntil.setDate(newUntil.getDate() + NEW_DAYS);
  const newBefore = dayKey(newUntil.getTime());

  const days: EloDay[] = [];
  let exact = ELO_BASE;
  let best = ELO_BASE;
  /** days since something was done, and since something came of it */
  let sinceDone = 0;
  let sinceResult = 0;
  let begun = false;
  let hold = { floor: ELO_BASE, days: 0 };
  let week = Number.NaN;
  let inWeek = new Map<EloKind, number>();
  let daysInWeek = 0;
  for (const d = from; dayKey(d.getTime()) <= today; d.setDate(d.getDate() + 1)) {
    const key = dayKey(d.getTime());
    const wk = weekStartOf(d.getTime());
    if (wk !== week) {
      week = wk;
      inWeek = new Map();
      daysInWeek = 0;
    }
    const times =
      (key < newBefore ? NEW_TIMES : 1) *
      (key < joined ? Math.max(0, Math.min(1, (PLACED_AT_MOST - exact) / PLACED_EASE)) : 1);
    const effort = effortLeft(exact);
    const earned = new Map<EloKind, { count: number; gain: number }>();
    let active = false;
    let result = false;
    for (const h of byDay.get(key) ?? []) {
      begun = true;
      const rule = ELO_RULES[h.kind];
      if (h.kind !== 'reply_earned') active = true;
      if (h.kind === 'reply_earned' || h.kind === 'chat_done' || h.kind === 'intro_made') result = true;
      const e = earned.get(h.kind) ?? { count: 0, gain: 0 };
      earned.set(h.kind, e);
      e.count++;
      if (e.count > rule.cap) continue;
      if (rule.week !== undefined) {
        const n = (inWeek.get(h.kind) ?? 0) + 1;
        inWeek.set(h.kind, n);
        if (n > rule.week) continue;
      }
      const worth = eloGain(rule.points, h.difficulty ?? rule.difficulty ?? TIER.connected, exact);
      e.gain += worth * times * (rule.week === undefined ? 1 : effort);
    }
    if (active && ++daysInWeek === WEEK_DAYS)
      earned.set('week', {
        count: WEEK_DAYS,
        gain: eloGain(WEEK_POINTS, WEEK_DIFFICULTY, exact) * times * effort,
      });
    sinceDone = active || result ? 0 : sinceDone + 1;
    sinceResult = result ? 0 : sinceResult + 1;

    const level = levelIndex(exact);
    const quiet = level >= GALAXY ? sinceResult : sinceDone;
    // today is not over: it never costs anything yet
    let cost = begun && quiet > QUIET_DAYS && key !== today ? ELO_LEVELS[level]!.quiet : 0;
    let gain = 0;
    for (const e of earned.values()) gain += e.gain;
    if (hold.days > 0) {
      hold.days--;
      cost = Math.min(cost, Math.max(0, Math.floor(exact + gain - hold.floor)));
    }
    let next = Math.max(ELO_BASE, exact + gain - cost);
    if (key < joined) next = Math.min(next, PLACED_AT_MOST);
    const reached = levelIndex(next);
    if (reached > level) hold = { floor: ELO_LEVELS[reached]!.floor, days: HOLD_DAYS };

    // the score is shown in whole points, so a day's pieces are too, and they add up to its change. Rounded down: a
    // level is reached when the number says so
    const delta = Math.floor(next) - Math.floor(exact);
    const kinds = [...earned.entries()];
    const whole = wholeParts(
      kinds.map(([, e]) => e.gain),
      Math.max(0, delta + cost),
    );
    const items: EloItem[] = kinds.map(([kind, e], i) => ({ kind, count: e.count, points: whole[i]! }));
    if (cost > 0) items.push({ kind: active ? 'no_result' : 'quiet', count: 1, points: -cost });
    items.sort((a, b) => b.points - a.points);
    exact = next;
    best = Math.max(best, Math.floor(exact));
    days.push({ day: key, delta, elo: Math.floor(exact), items, active });
  }
  const last = days[days.length - 1]!;
  const prev = days[days.length - 2] ?? { day: '', delta: 0, elo: ELO_BASE, items: [], active: false };
  // a streak is still alive today if yesterday counted and today has not happened yet
  let streak = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    const day = days[i]!;
    if (day.active) streak++;
    else if (i === days.length - 1) continue;
    else break;
  }
  return {
    elo: last.elo,
    days: days.slice(-ELO_WINDOW_DAYS),
    today: last,
    yesterday: prev,
    streak,
    best,
    level: eloLevelOf(last.elo),
  };
}

function noon(day: string): Date {
  return new Date(`${day}T12:00:00`);
}
