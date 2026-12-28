/**
 * How Orbi feels: two numbers that things push up and down and that drift back to rest by themselves, and how close
 * it has become to the student, which only ever grows. They change its face and how it says a thing, never what it
 * does or how fast. Nothing runs in the background: the numbers are worked out when they are read.
 */
import { keepHere, readHere } from './onDevice';
import { dayOf } from './orbiMind';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const REST = { mood: 2, energy: -3 };
/** Half of the way back to rest. */
const HALF_MS = 8 * HOUR;

export type Manner = 'full' | 'calm' | 'plain';
export interface Feelings {
  mood: number;
  energy: number;
  /** when the two were last written down */
  at: string;
  /** how close they are, 0 to 100. Never shown to anyone */
  bond: number;
  /** what it grew by today */
  grew: number;
  day: string;
  met: string;
  /** the last time it was hurt, until someone is kind */
  hurt?: string;
  manner: Manner;
  dizzyAt?: string;
}
export type Event =
  | 'hello'
  | 'helped'
  | 'goal'
  | 'reply'
  | 'thanks'
  | 'sorry'
  | 'rude'
  | 'oops'
  | 'dizzy'
  | 'late';
export type Flash = 'glad' | 'pleased' | 'proud' | 'excited' | 'touched' | 'hurt' | 'sheepish' | 'dizzy';

const EFFECT: Record<Event, { mood: number; energy: number; bond: number; flash?: Flash }> = {
  hello: { mood: 1, energy: 2, bond: 1, flash: 'glad' },
  helped: { mood: 3, energy: 2, bond: 1, flash: 'pleased' },
  goal: { mood: 6, energy: 5, bond: 2, flash: 'proud' },
  reply: { mood: 3, energy: 3, bond: 0, flash: 'excited' },
  thanks: { mood: 3, energy: 1, bond: 1, flash: 'touched' },
  sorry: { mood: 0, energy: 1, bond: 1, flash: 'touched' },
  rude: { mood: -3, energy: -1, bond: 0, flash: 'hurt' },
  oops: { mood: -1, energy: 0, bond: 0, flash: 'sheepish' },
  dizzy: { mood: 0, energy: 2, bond: 0, flash: 'dizzy' },
  late: { mood: 0, energy: -3, bond: 0 },
};
export const FLASH_MS: Record<Flash, number> = {
  glad: 3000,
  pleased: 3000,
  excited: 3000,
  hurt: 3000,
  sheepish: 3000,
  proud: 4000,
  touched: 4000,
  dizzy: 1500,
};

const between = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const drift = (v: number, rest: number, ms: number) => rest + (v - rest) * 0.5 ** (Math.max(0, ms) / HALF_MS);

const fresh = (now: Date): Feelings => ({
  ...REST,
  at: now.toISOString(),
  bond: 20,
  grew: 0,
  day: dayOf(now),
  met: now.toISOString(),
  manner: 'full',
});

/** As they are at this moment. A bad mood is over by the next day, and there is none in calm. */
export function feelingsNow(f: Feelings, now: Date): Feelings {
  const ms = now.getTime() - Date.parse(f.at);
  const newDay = f.day !== dayOf(now);
  const mood = drift(f.mood, REST.mood, ms);
  return {
    ...f,
    mood: newDay || f.manner !== 'full' ? Math.max(0, mood) : mood,
    energy: drift(f.energy, REST.energy, ms),
    at: now.toISOString(),
    ...(newDay ? { day: dayOf(now), grew: 0, hurt: undefined } : {}),
  };
}

export function felt(was: Feelings, what: Event, now: Date): { next: Feelings; flash?: Flash } {
  const f = feelingsNow(was, now);
  const e = EFFECT[what];
  const kind = e.mood > 0 || what === 'sorry';
  // it is easy on someone new, and does not sulk with anyone who asked for calm
  const soft = f.manner !== 'full' || now.getTime() - Date.parse(f.met) < 7 * DAY;
  if (what === 'rude' && soft) return { next: f };
  if (what === 'dizzy') {
    if (f.dizzyAt && now.getTime() - Date.parse(f.dizzyAt) < 60_000) return { next: f };
    f.dizzyAt = now.toISOString();
  }
  // one kind word and it is over
  let { mood } = f;
  if (kind && mood < 0) mood = REST.mood;
  const grow = Math.min(e.bond, Math.max(0, 2 - f.grew));
  const next: Feelings = {
    ...f,
    mood: between(mood + e.mood, -6, 10),
    energy: between(f.energy + e.energy, -10, 10),
    bond: between(f.bond + grow, 0, 100),
    grew: f.grew + grow,
    hurt: what === 'rude' ? now.toISOString() : kind ? undefined : f.hurt,
  };
  return { next, ...(e.flash && f.manner !== 'plain' ? { flash: e.flash } : {}) };
}

export type Resting = 'grumpy' | 'groggy' | 'content' | 'cheerful' | 'bright';
/** The face it has when it is awake and nothing else is going on. The time of day is in it: slow in the morning,
 * wide awake by lunch, yawning at night. */
export function restingFace(f: Feelings, now: Date): Resting {
  const h = now.getHours();
  const energy = f.energy + (h < 5 ? -5 : h < 10 ? -3 : h < 18 ? 3 : h < 21 ? 1 : -3);
  if (f.manner === 'plain') return 'content';
  if (f.mood < 0) return 'grumpy';
  if (f.mood < 5 && energy < -4) return 'groggy';
  if (f.mood >= 5) return energy >= 3 ? 'bright' : 'cheerful';
  return 'content';
}
/** Short and formal for a while after someone was rude to it. */
export const isShort = (f: Feelings, now: Date): boolean => feelingsNow(f, now).mood < 0;
/** How it is with the student: it teases only someone it knows. */
export const closeness = (f: Pick<Feelings, 'bond'>): 'new' | 'familiar' | 'close' =>
  f.bond >= 60 ? 'close' : f.bond >= 25 ? 'familiar' : 'new';

// ---- what it keeps ----------------------------------------------------------------------------------------

const keyOf = (userId: string) => `orbit:orbi-feels:${userId}`;
export function readFeelings(userId: string, now = new Date()): Feelings {
  try {
    const f = JSON.parse(readHere(keyOf(userId)) ?? 'null') as Partial<Feelings> | null;
    if (f && typeof f.mood === 'number' && typeof f.at === 'string')
      return feelingsNow({ ...fresh(now), ...f }, now);
  } catch {
    // a blocked or broken store: it is at rest
  }
  return fresh(now);
}
const keep = (userId: string, f: Feelings) => {
  try {
    keepHere(keyOf(userId), JSON.stringify(f));
  } catch {
    // as above
  }
};
/** Something happened: how it feels now, and the face it makes for a moment. */
export function feel(userId: string, what: Event, now = new Date()): Flash | undefined {
  const { next, flash } = felt(readFeelings(userId, now), what, now);
  keep(userId, next);
  return flash;
}
export function setManner(userId: string, manner: Manner, now = new Date()): void {
  keep(userId, feelingsNow({ ...readFeelings(userId, now), manner }, now));
}
/** The first press of a day. */
export function firstToday(userId: string, now = new Date()): boolean {
  const key = `orbit:orbi-day:${userId}`;
  const today = dayOf(now);
  try {
    if (readHere(key) === today) return false;
    keepHere(key, today);
  } catch {
    return false;
  }
  return true;
}
