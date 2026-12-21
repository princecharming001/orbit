/**
 * The personal ELO: one number every student has, that moves with the effort they put into growing their network.
 * It is not the school groups' reputation (groupCommunity.ts), which only members vote on.
 *
 * How it moves, day by day from the student's own rows (`profileStats` facts), so it needs no table and reads the same
 * on every device:
 * - Effort earns points: a first message, a follow-up, answering someone, a connection request, a warm-up step.
 * - What effort leads to earns more: a reply, a chat booked, a chat had, an intro asked for and an intro made.
 * - Showing up counts: each day in a row with something done adds a small streak bonus.
 * - Going quiet costs a little: after IDLE_GRACE_DAYS without anything, each further day takes IDLE_COST off, never
 *   below ELO_FLOOR.
 * - Volume is capped: each kind counts at most `cap` times a day, so fifty copy-paste messages are worth five.
 * Only the last ELO_WINDOW_DAYS count, so the number says how someone is doing now, not what they did a year ago.
 */
import { dayKey, FOLLOW_UP_AFTER_MS, ms, type ProfileInput, type ProfileStats } from './stats';

export const ELO_BASE = 1000;
export const ELO_FLOOR = 800;
export const ELO_WINDOW_DAYS = 120;
/** days with nothing done before going quiet starts to cost */
export const IDLE_GRACE_DAYS = 2;
export const IDLE_COST = 2;
/** a day in a row adds this much, up to STREAK_MAX */
export const STREAK_STEP = 1;
export const STREAK_MAX = 5;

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
  | 'streak'
  | 'idle';

export interface EloRule {
  points: number;
  /** most that count in one day */
  cap: number;
  one: string;
  many: string;
}

/** What each kind is worth. Outcomes are worth more than effort, effort more than nothing. */
export const ELO_RULES: Record<Exclude<EloKind, 'streak' | 'idle'>, EloRule> = {
  first_message: { points: 4, cap: 5, one: 'first message', many: 'first messages' },
  follow_up: { points: 3, cap: 4, one: 'follow-up', many: 'follow-ups' },
  answered: { points: 2, cap: 5, one: 'reply sent', many: 'replies sent' },
  connect: { points: 2, cap: 6, one: 'connection request', many: 'connection requests' },
  warm_up: { points: 1, cap: 4, one: 'warm-up step', many: 'warm-up steps' },
  reply_earned: { points: 6, cap: 5, one: 'reply earned', many: 'replies earned' },
  chat_booked: { points: 8, cap: 3, one: 'chat booked', many: 'chats booked' },
  chat_done: { points: 12, cap: 3, one: 'chat had', many: 'chats had' },
  intro_asked: { points: 3, cap: 3, one: 'intro asked for', many: 'intros asked for' },
  intro_made: { points: 10, cap: 3, one: 'intro made', many: 'intros made' },
};

export interface EloItem {
  kind: EloKind;
  count: number;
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
  /** highest score in the window */
  best: number;
  level: EloLevelInfo;
}

export const ELO_LEVELS: { name: string; floor: number }[] = [
  { name: 'Warming up', floor: 0 },
  { name: 'Starter', floor: 1000 },
  { name: 'Mover', floor: 1060 },
  { name: 'Connector', floor: 1150 },
  { name: 'Rainmaker', floor: 1300 },
  { name: 'Legend', floor: 1500 },
];

export function eloLevelOf(elo: number): EloLevelInfo {
  let i = 0;
  for (let k = 0; k < ELO_LEVELS.length; k++) if (elo >= ELO_LEVELS[k]!.floor) i = k;
  const at = ELO_LEVELS[i]!;
  const nx = ELO_LEVELS[i + 1];
  return { name: at.name, floor: at.floor, ...(nx && { next: { name: nx.name, at: nx.floor } }) };
}

/** "3 follow-ups", "1 reply earned" */
export function eloItemLabel(it: EloItem): string {
  if (it.kind === 'streak') return `${it.count} days in a row`;
  if (it.kind === 'idle') return 'Quiet day';
  const r = ELO_RULES[it.kind];
  return `${it.count} ${it.count === 1 ? r.one : r.many}`;
}

const IN = new Set(['email_in', 'linkedin_in']);
const OUT = new Set(['email_out', 'linkedin_out']);

/** The personal ELO from the student's rows and `profileStats` over them. */
export function personalElo(input: ProfileInput, stats: ProfileStats): PersonalElo {
  const now = input.now;
  const today = dayKey(now.getTime());
  const counts = new Map<string, Map<EloKind, number>>();
  const add = (t: number, kind: EloKind) => {
    if (!Number.isFinite(t) || t > now.getTime()) return;
    const d = dayKey(t);
    let m = counts.get(d);
    if (!m) counts.set(d, (m = new Map()));
    m.set(kind, (m.get(kind) ?? 0) + 1);
  };
  const f = stats.facts;

  // what the student sent: the first message to someone, a follow-up (a day or more after their last message, with no
  // answer between), or answering them (a message after one of theirs)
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
    let prev: number | undefined;
    for (const t of times) {
      if (first !== undefined && t === first) add(t, 'first_message');
      else if (prev !== undefined) {
        const answeredThem = ins.some((i) => i > prev! && i <= t);
        if (answeredThem) add(t, 'answered');
        else if (t - prev >= FOLLOW_UP_AFTER_MS) add(t, 'follow_up');
      } else if (ins.some((i) => i <= t)) add(t, 'answered');
      prev = t;
    }
  }
  // a message sent outside Orbit that the touches show but `sent` does not know is still effort: LinkedIn comments
  for (const [, touches] of f.touchesByPerson)
    for (const t of touches) if (t.kind === 'linkedin_comment_out') add(ms(t.occurredAt), 'warm_up');
  for (const at of input.connectRequests ?? []) add(ms(at), 'connect');
  for (const at of input.warmupSteps ?? []) add(ms(at), 'warm_up');
  for (const r of f.replies) if (!r.untimed) add(r.at, 'reply_earned');
  for (const c of f.completedChats) add(c.at, 'chat_done');
  const booked = new Set<string>();
  for (const e of input.stageEvents) {
    if (e.toStage !== 'scheduled' || e.status === 'rejected' || e.status === 'proposed') continue;
    if (booked.has(e.chatId)) continue;
    booked.add(e.chatId);
    add(ms(e.createdAt), 'chat_booked');
  }
  for (const r of input.introRequests) {
    if (r.askedAt) add(ms(r.askedAt), 'intro_asked');
    if ((r.status === 'intro_made' || r.status === 'meeting') && r.outcomeAt)
      add(ms(r.outcomeAt), 'intro_made');
  }

  // walk the window a day at a time
  const start = new Date(now);
  start.setHours(12, 0, 0, 0);
  start.setDate(start.getDate() - (ELO_WINDOW_DAYS - 1));
  const firstDay = [...counts.keys()].sort()[0];
  const days: EloDay[] = [];
  let elo = ELO_BASE;
  let run = 0;
  let idle = 0;
  let begun = false;
  let best = ELO_BASE;
  for (const d = new Date(start); dayKey(d.getTime()) <= today; d.setDate(d.getDate() + 1)) {
    const key = dayKey(d.getTime());
    if (!begun && firstDay && key >= firstDay) begun = true;
    const m = counts.get(key);
    const items: EloItem[] = [];
    let delta = 0;
    let active = false;
    if (m)
      for (const [kind, n] of m) {
        const rule = ELO_RULES[kind as keyof typeof ELO_RULES];
        if (!rule) continue;
        const count = Math.min(n, rule.cap);
        const points = count * rule.points;
        items.push({ kind, count: n, points });
        delta += points;
        if (kind !== 'reply_earned') active = true;
      }
    if (active) {
      run++;
      idle = 0;
      if (run > 1) {
        const bonus = Math.min(STREAK_MAX, (run - 1) * STREAK_STEP);
        items.push({ kind: 'streak', count: run, points: bonus });
        delta += bonus;
      }
    } else {
      run = 0;
      if (begun) idle++;
      // today is not over: it never costs anything yet
      if (begun && idle > IDLE_GRACE_DAYS && key !== today) {
        const cost = Math.min(IDLE_COST, Math.max(0, elo + delta - ELO_FLOOR));
        if (cost > 0) {
          items.push({ kind: 'idle', count: 1, points: -cost });
          delta -= cost;
        }
      }
    }
    elo += delta;
    best = Math.max(best, elo);
    items.sort((a, b) => b.points - a.points);
    days.push({ day: key, delta, elo, items, active });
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
  return { elo, days, today: last, yesterday: prev, streak, best, level: eloLevelOf(elo) };
}
