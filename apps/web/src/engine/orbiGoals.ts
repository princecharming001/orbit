/**
 * What the student wants out of a normal day, as they told Orbi: a few taps after the walkthrough, or the first time
 * they press it. The answers stay in this browser; the parts the rest of Orbit reads (the recruiting cycle, how many
 * first messages a week, what is hard for them) go where it already reads them. How far today has come is counted
 * from what really happened, never from what was pressed.
 */

import type { User } from '@orbit/core';
import { outboundIn, pendingSuggestions } from '../db/reads';
import { db } from '../db/schema';
import { dailyLinkedInCap, linkedInToday, studentZone } from './linkedinPace';
import { keepHere, readHere } from './onDevice';
import { countDay, type Helps } from './orbiCount';
import { dayOf } from './orbiMind';
import { firstsAWeek, type Picked, type Reason } from './orbiPaths';
import { saveOwnWords } from './ownWords';
import { realCalls } from './realCalls';
import { saveGoals, updateLimits } from './settings';
import { isFirstMessage, stillTrue } from './today';
import { waitingOnYou } from './waitingOn';

// ---- the questions ----------------------------------------------------------------------------------------

export const HOPES = [
  ['internship', 'Internship'],
  ['job', 'First job'],
  ['exploring', 'Figuring it out'],
  ['people', 'Meeting people in my field'],
  ['other', 'Something else'],
] as const;
export const HABITS = [
  ['one', 'Write to 1 new person'],
  ['three', 'Write to 3 new people'],
  ['answer', 'Answer everyone who wrote back'],
  ['followUp', 'Send follow ups that are due'],
  ['find', 'Find new people to meet'],
  ['prep', 'Prep for a call'],
] as const;
export const BLOCKS = [
  ['words', 'I never know what to say'],
  ['who', "I don't know who to reach"],
  ['nerves', 'Reaching out feels awkward'],
  ['ghost', "People don't write back"],
  ['forget', 'I forget to follow up'],
  ['track', 'I lose track of who I talked to'],
  ['start', 'Getting started is the hard part'],
  ['time', 'Classes eat my time'],
  ['calls', 'Calls stress me out'],
  ['worth', 'Not sure it even works'],
] as const;
export type Hope = (typeof HOPES)[number][0];
export type Habit = (typeof HABITS)[number][0];
export type Block = (typeof BLOCKS)[number][0];
export const NOT_SURE = 'Not sure yet';

export interface DailyGoal {
  /** why they are on Orbit; several at once give a day with a piece for each (orbiPaths.ts) */
  reasons?: Reason[];
  /** who they are after, by reason */
  who?: Partial<Record<Reason, string[]>>;
  /** by when, by reason */
  when?: Partial<Record<Reason, string>>;
  /** what a day holds, and how many of each */
  acts?: Picked[];
  /** fields of work it added to their own, for what they are curious about */
  gave?: string[];
  /** how far the questions got */
  at?: string;
  hope?: Hope;
  /** what "Something else" is, in their words */
  hopeWords?: string;
  cycle?: string;
  habits: Habit[];
  /** 0 is Monday */
  days: number[];
  blocks: Block[];
  /** when it was finished; without it the questions are still to come */
  setAt?: string;
  /** how often the questions were put off: a second time and they are not asked again */
  putOff: number;
}

const keyOf = (userId: string) => `orbit:goal:${userId}`;
const list = <T>(v: unknown, known: readonly T[]): T[] =>
  Array.isArray(v) ? known.filter((k) => v.includes(k)) : [];

export function readGoal(userId: string): DailyGoal {
  let g: Partial<DailyGoal> = {};
  try {
    g = (JSON.parse(readHere(keyOf(userId)) ?? 'null') as Partial<DailyGoal> | null) ?? {};
  } catch {
    // a blocked or broken store: nothing was said yet
  }
  return {
    ...g,
    habits: list(
      g.habits,
      HABITS.map(([k]) => k),
    ),
    days: list(g.days, [0, 1, 2, 3, 4, 5, 6]),
    blocks: list(
      g.blocks,
      BLOCKS.map(([k]) => k),
    ),
    putOff: typeof g.putOff === 'number' ? g.putOff : 0,
  };
}
export function changeGoal(userId: string, patch: Partial<DailyGoal>): DailyGoal {
  const next = { ...readGoal(userId), ...patch };
  try {
    keepHere(keyOf(userId), JSON.stringify(next));
  } catch {
    // as above
  }
  return next;
}

/**
 * The parts Orbit already reads (the hope, the cycle, the habits it counts), kept in step with the reasons and the
 * day that were picked.
 */
export function inStep(g: DailyGoal): Partial<DailyGoal> {
  if (!g.reasons?.length) return {};
  const r = g.reasons;
  const when = g.when?.work;
  return {
    hope: r.includes('work')
      ? when?.startsWith('Full-time')
        ? 'job'
        : 'internship'
      : r.includes('explore')
        ? 'exploring'
        : r.includes('people')
          ? 'people'
          : 'other',
    cycle: r.includes('work') ? (when && when !== 'Ongoing' ? when : NOT_SURE) : NOT_SURE,
  };
}

/** Whether to ask: not once it is set, and not after it was put off twice. */
export const shouldAsk = (g: DailyGoal): boolean => !isSet(g) && g.putOff < 2;
/** Set with numbers to hit. One from before the numbers is asked again, once. */
const isSet = (g: DailyGoal): boolean => !!g.setAt && !!g.acts?.length;

const newPeopleADay = (g: Pick<DailyGoal, 'habits'>): number =>
  g.habits.includes('three') ? 3 : g.habits.includes('one') ? 1 : 0;
/** First messages a week, the number the rest of Orbit plans by; nothing when writing is not part of the goal. */
export const weeklyFrom = (g: DailyGoal): number | undefined =>
  (g.acts?.length ? firstsAWeek(g) : newPeopleADay(g) * g.days.length) || undefined;

/**
 * The four cycles to pick from, the likely one first: next summer and the fall after it, and the full-time year that
 * fits when they graduate.
 */
export function cycleChoices(now: Date, gradYear?: number): { label: string; value: string }[] {
  const y = now.getFullYear();
  const summer = now.getMonth() <= 4 ? y : y + 1;
  // the class still ahead of them: whoever finished before this school year looks for work now
  const thisClass = now.getMonth() >= 7 ? y + 1 : y;
  const full = Math.max(gradYear ?? thisClass, thisClass);
  const all = [
    { label: `Summer ${summer}`, value: `Summer ${summer} internship` },
    { label: `Fall ${summer}`, value: `Fall ${summer} internship` },
    { label: `Full-time ${full}`, value: `Full-time ${full} new grad` },
  ];
  if (gradYear !== undefined && gradYear <= thisClass) all.unshift(all.pop()!);
  return all;
}
/** The one already picked when the question comes up: what they said before, else what fits them best. */
export function likelyCycle(
  choices: { label: string; value: string }[],
  saved: string | undefined,
  hope: Hope | undefined,
): string {
  const had = choices.find((c) => saved?.startsWith(c.label));
  const wantsJob = hope === 'job' && choices.find((c) => c.label.startsWith('Full-time'));
  return (wantsJob || had || choices[0]!).label;
}

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const DAY_NAMES: readonly string[] = DAYS;
const and = (xs: string[]) =>
  xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
/** "every day", "weekdays", "Monday to Thursday", "Monday, Wednesday and Friday" */
export function daysWords(days: number[]): string {
  const d = [...days].sort((a, b) => a - b);
  if (d.length === 7) return 'every day';
  if (d.join() === '0,1,2,3,4') return 'weekdays';
  if (d.join() === '5,6') return 'weekends';
  if (d.length > 2 && d[d.length - 1]! - d[0]! === d.length - 1)
    return `${DAYS[d[0]!]} to ${DAYS[d[d.length - 1]!]}`;
  return and(d.map((x) => DAYS[x]!));
}

const HARD: Record<Block, string> = {
  words: 'knowing what to say',
  who: 'knowing who to reach',
  nerves: 'nerves',
  ghost: 'not hearing back',
  forget: 'forgetting to follow up',
  track: 'keeping track of people',
  start: 'getting started',
  time: 'finding time',
  calls: 'nerves about calls',
  worth: 'doubting that it works',
};
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const hardOf = (g: DailyGoal): string => cap(and(g.blocks.map((b) => HARD[b])));
/** What "Something else" is, while it is still picked. */
const aimOf = (g: DailyGoal): string =>
  !g.reasons?.length || g.reasons.includes('other') ? (g.hopeWords?.trim() ?? '') : '';

/** Keeps the goal, and tells the rest of Orbit the parts it plans by. */
export async function saveGoal(user: Pick<User, 'id'>, g: DailyGoal, now = new Date()): Promise<DailyGoal> {
  const before = readGoal(user.id);
  const was = before.setAt ? before : undefined;
  const at = now.toISOString();
  const sameDays = was?.days.join() === g.days.join();
  const cur = await db.goals.get(user.id);
  // the fields they are curious about are looked in too, next to their own; ones an earlier answer added make way
  const curious = (g.reasons?.includes('explore') && g.who?.explore) || [];
  const own = (cur?.targetFunctions ?? []).filter((f) => !was?.gave?.includes(f));
  // a goal that is changed goes on counting from where it was; only a number that is new starts today
  const next = changeGoal(user.id, {
    ...g,
    setAt: was?.acts?.length ? was.setAt : at,
    acts: g.acts?.map(({ k, n }) => {
      const had = was?.acts?.find((a) => a.k === k);
      if (!had) return { k, n, since: at, asked: at };
      const since = had.since ?? was?.setAt;
      return { k, n, since, asked: had.n === n && sameDays ? (had.asked ?? since) : at };
    }),
    gave: curious.filter((f) => !own.includes(f)),
  });
  const weekly = weeklyFrom(next);
  const cycle = cycleChoices(now, (await db.users.get(user.id))?.graduationYear).find(
    (c) => c.label === next.cycle,
  );
  const fields = [...new Set([...own, ...curious])];
  const moved = fields.join() !== (cur?.targetFunctions ?? []).join();
  if (cycle || weekly || moved)
    await saveGoals(user.id, {
      // the season they picked: a finer one they typed themselves for the same season stays ("Summer 2027 research")
      ...(cycle && !cur?.cycleLabel?.startsWith(cycle.label) ? { cycleLabel: cycle.value } : {}),
      ...(moved ? { targetFunctions: fields } : {}),
      ...(weekly ? { ambition: weekly <= 3 ? 1 : weekly <= 7 ? 2 : 3 } : {}),
    });
  if (weekly) await updateLimits(user.id, { weeklyOutreachTarget: weekly });
  // only where they wrote nothing themselves: what an earlier answer put there makes way for the new one
  const mine = (had: string | undefined, then: string, words: string) =>
    words !== (had?.trim() ?? '') && (!had?.trim() || had.trim() === then);
  const aim = aimOf(next);
  const hard = hardOf(next);
  const words = {
    ...(mine(cur?.aim, was ? aimOf(was) : '', aim) ? { aim } : {}),
    ...(mine(cur?.networkingHard, was ? hardOf(was) : '', hard) ? { networkingHard: hard } : {}),
  };
  if (Object.keys(words).length) await saveOwnWords(user, words);
  return next;
}

// ---- today ------------------------------------------------------------------------------------------------

/** The student's weekday, 0 is Monday. */
export const weekday = (d: Date) => (d.getDay() + 6) % 7;
export const isGoalDay = (g: DailyGoal, now: Date): boolean => !!g.setAt && g.days.includes(weekday(now));

/** Set, but none of the days they picked has come around yet. */
export function notStarted(g: DailyGoal, now: Date): boolean {
  if (!g.setAt || !g.days.length) return false;
  const d = new Date(g.setAt);
  d.setHours(12, 0, 0, 0);
  for (let i = 0; i < 7 && d.toDateString() !== now.toDateString() && d < now; i++) {
    if (g.days.includes(weekday(d))) return false;
    d.setDate(d.getDate() + 1);
  }
  return !g.days.includes(weekday(now)) && d.toDateString() === now.toDateString();
}

export interface TodayPart {
  /** what helps with it (orbiNudge.ts) */
  habit: Habit | Helps;
  /** 0 to 1 */
  done: number;
  /** a number to hit: what it is called, and how far it is */
  name?: string;
  did?: number;
  of?: number;
}
export interface Today {
  /** which day this is about */
  day: string;
  /** one of the days they picked */
  on: boolean;
  /** each part of the goal that has something to it today, from 0 to 1 */
  parts: TodayPart[];
  /** all of them together, 0 to 1 */
  share: number;
  done: boolean;
  /** the day's LinkedIn messages are used up: that is a good place to stop, so the goal counts as done */
  stopped: boolean;
  linkedInLeft: number;
  /** nothing is due today; the parts are the week's */
  ahead?: boolean;
  /** counted today without being sure it is the kind of person the number is about */
  unsure?: { name: string; k: string };
}

const FOLLOW_UPS = new Set(['bump']);
const PREPPED = (userId: string) => `orbit:orbi-prep:${userId}`;
/** The student opened the prep for a call: what "Prep for a call" counts. */
export function prepped(userId: string, personId: string, now = new Date()): void {
  try {
    const was = JSON.parse(readHere(PREPPED(userId)) ?? '{}') as Record<string, string>;
    const lately = Object.entries(was).filter(([, at]) => now.getTime() - Date.parse(at) < 3 * 86_400_000);
    keepHere(
      PREPPED(userId),
      JSON.stringify({ ...Object.fromEntries(lately), [personId]: now.toISOString() }),
    );
  } catch {
    // it only means the ring does not count it
  }
}
const readPrepped = (userId: string): Record<string, string> => {
  try {
    return (JSON.parse(readHere(PREPPED(userId)) ?? '{}') as Record<string, string>) ?? {};
  } catch {
    return {};
  }
};

/** How far today's goal has come. */
export async function readToday(
  user: Pick<User, 'id' | 'timezone'>,
  g: DailyGoal,
  now = new Date(),
  /** how many wait for an answer, when that was read already */
  waitingNow?: number,
): Promise<Today> {
  const zone = studentZone(user);
  const [cap, taken] = await Promise.all([dailyLinkedInCap(user.id), linkedInToday(user.id, zone, now)]);
  const linkedInLeft = Math.max(0, cap - taken);
  const none: Today = {
    day: dayOf(now),
    on: isGoalDay(g, now),
    parts: [],
    share: 0,
    done: false,
    stopped: linkedInLeft === 0,
    linkedInLeft,
  };
  if (g.setAt && g.acts?.length) {
    const c = await countDay(user.id, g, now);
    const parts = c.parts.map(({ helps, did, of, name }) => ({
      habit: helps,
      done: of ? did / of : 1,
      name,
      did,
      of,
    }));
    const share = parts.length ? parts.reduce((n, p) => n + p.done, 0) / parts.length : 0;
    return {
      ...none,
      parts,
      share,
      done: parts.length > 0 && share >= 1,
      ahead: c.ahead,
      ...(c.unsure ? { unsure: c.unsure } : {}),
    };
  }
  if (!g.setAt || !g.habits.length) return none;
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  // today's calls and tomorrow's, the whole of both days: one that began stays counted
  const dayAfter = new Date(midnight);
  dayAfter.setDate(dayAfter.getDate() + 2);
  const isToday = (iso: string | undefined) => !!iso && Date.parse(iso) >= midnight.getTime();
  const wants = (h: Habit) => g.habits.includes(h);
  const [sent, waiting, cards, people, events] = await Promise.all([
    outboundIn(user.id, 'sent').then((all) => all.filter((o) => isToday(o.sentAt))),
    wants('answer') ? (waitingNow ?? waitingOnYou(user.id, now).then((all) => all.length)) : 0,
    wants('followUp') ? pendingSuggestions(user.id) : [],
    wants('find')
      ? db.people
          .where('userId')
          .equals(user.id)
          // someone added one at a time, not the hundreds an import brings in
          .filter(
            (p) =>
              p.isHuman &&
              !p.hiddenAt &&
              isToday(p.createdAt) &&
              p.sources.some((s) => s === 'manual' || s === 'linkedin_search'),
          )
          .count()
      : 0,
    wants('prep')
      ? db.events
          .where('startAt')
          .between(midnight.toISOString(), dayAfter.toISOString())
          .filter((e) => e.userId === user.id && e.status !== 'cancelled' && !!e.attendeePersonIds[0])
          .toArray()
          .then((all) => realCalls(user.id, all))
      : [],
  ]);
  const parts: Today['parts'] = [];
  const of = (habit: Habit, did: number, left: number) => {
    // nothing to answer or follow up on is not a goal missed, and not one reached
    if (did + left > 0) parts.push({ habit, done: Math.min(1, did / (did + left)) });
  };
  const wanted = newPeopleADay(g);
  if (wanted) {
    const wrote = new Set(sent.filter(isFirstMessage).map((o) => o.personId)).size;
    of(wanted === 3 ? 'three' : 'one', Math.min(wrote, wanted), Math.max(0, wanted - wrote));
  }
  if (wants('answer'))
    of('answer', new Set(sent.filter((o) => o.kind === 'reply').map((o) => o.personId)).size, waiting);
  if (wants('followUp'))
    of(
      'followUp',
      sent.filter((o) => FOLLOW_UPS.has(o.kind)).length,
      cards.filter((s) => s.kind === 'follow_up_bump' && !s.deferred && stillTrue(s, now)).length,
    );
  if (wants('find')) of('find', people ? 1 : 0, people ? 0 : 1);
  if (wants('prep')) {
    const ready = readPrepped(user.id);
    const did = events.filter((e) => e.attendeePersonIds.some((p) => ready[p])).length;
    of('prep', did, events.length - did);
  }
  const share = parts.length ? parts.reduce((n, p) => n + p.done, 0) / parts.length : 0;
  return { ...none, parts, share, done: parts.length > 0 && share >= 1 };
}
