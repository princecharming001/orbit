/**
 * Paced LinkedIn sends (Send to many's one click): the student approves every LinkedIn message listed with one press,
 * and Orbit sends them one at a time, the way a person writes them, so the account never reads as a machine. Shared by
 * the browser (the plan the pop-up shows, and its outbox) and the server (the check right before each one goes), so
 * the rhythm the student is shown is the rhythm that runs.
 *
 * - A random 45 to 120 seconds between two messages, a different gap each time: never a fixed interval, which would
 *   itself look automated.
 * - After every 10 in a row, a longer pause of 5 to 10 minutes.
 * - Only in the student's own daytime, 9:00 to 20:00 their time; the morning start carries a few minutes of jitter.
 * - Never more in a day than the student's LinkedIn limit (the cap table's, or their own lower one). A connection
 *   request with a note (someone they are not connected to yet) counts toward it and also toward its own lower day,
 *   `invitesPerDay`. What does not fit today goes the next morning.
 * - Two people at one company are kept apart in the order where the list allows it.
 *
 * Pure: no database, no sending. The student's approval of a paced message holds for `approvalDays`; past that it
 * waits for a new press.
 */
import { addDaysKey, zonedInstant, zonedParts } from '../compose/window';
import { SEND_CAPS } from './rules';

export const LINKEDIN_PACE = {
  /** seconds between two messages: a random point in this range */
  gapSec: { min: 45, max: 120 },
  /** after this many messages in a row, a longer pause */
  run: 10,
  /** the longer pause, in seconds */
  breakSec: { min: 5 * 60, max: 10 * 60 },
  /** the student's daytime, in their own time zone */
  day: { start: { hour: 9, minute: 0 }, end: { hour: 20, minute: 0 } },
  /** jitter on the morning's first send, in seconds, so a day never starts on the minute */
  morningJitterSec: 12 * 60,
  /** connection requests with a note a day, paced: their own day, lower than the messages' */
  invitesPerDay: 5,
  /** how long the student's one click approves the messages it listed */
  approvalDays: 14,
} as const;

const SEC = 1000;
const DAY_MS = 86_400_000;

/** The student's day in their zone (YYYY-MM-DD), which is how the daily limits count. */
export const paceDay = (d: Date, zone: string): string => zonedParts(d, zone).key;

/** A random gap between two messages, in ms. */
export function paceGapMs(random: () => number = Math.random): number {
  const { min, max } = LINKEDIN_PACE.gapSec;
  return Math.round((min + random() * (max - min)) * SEC);
}

/** A random longer pause after a run, in ms. */
export function paceBreakMs(random: () => number = Math.random): number {
  const { min, max } = LINKEDIN_PACE.breakSec;
  return Math.round((min + random() * (max - min)) * SEC);
}

function bounds(key: string, zone: string): { start: number; end: number } {
  const { start, end } = LINKEDIN_PACE.day;
  return {
    start: zonedInstant(key, start.hour, start.minute, zone).getTime(),
    end: zonedInstant(key, end.hour, end.minute, zone).getTime(),
  };
}

/** Whether `at` is inside the student's daytime. */
export function inPaceDaytime(at: Date, zone: string): boolean {
  const b = bounds(paceDay(at, zone), zone);
  return at.getTime() >= b.start && at.getTime() < b.end;
}

/** The morning start (with its jitter) of the student's day `key`. */
function morningOf(key: string, zone: string, random: () => number): Date {
  const b = bounds(key, zone);
  const jitter = Math.floor(random() * LINKEDIN_PACE.morningJitterSec) * SEC;
  return new Date(Math.min(b.start + jitter, b.end - 60 * SEC));
}

/** `from` itself inside the student's daytime; otherwise the next morning's start, with its jitter. */
export function nextPaceDaytime(from: Date, zone: string, random: () => number = Math.random): Date {
  const key = paceDay(from, zone);
  const b = bounds(key, zone);
  if (from.getTime() >= b.start && from.getTime() < b.end) return from;
  if (from.getTime() < b.start) return morningOf(key, zone, random);
  return morningOf(addDaysKey(key, 1), zone, random);
}

/** The next day's morning, with its jitter: where a message that does not fit today goes. */
export function nextPaceMorning(from: Date, zone: string, random: () => number = Math.random): Date {
  return morningOf(addDaysKey(paceDay(from, zone), 1), zone, random);
}

/**
 * How many sends in a row end with the newest one: `recent`, newest first, counted back while two neighbours are
 * closer than the shortest longer pause.
 */
export function paceRunLength(recent: Date[]): number {
  const sorted = [...recent].sort((a, b) => b.getTime() - a.getTime());
  if (!sorted.length) return 0;
  let n = 1;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i - 1]!.getTime() - sorted[i]!.getTime() >= LINKEDIN_PACE.breakSec.min * SEC) break;
    n++;
  }
  return n;
}

/**
 * When a paced message may go, given the student's LinkedIn sends just before it (`recent`, sent or under way, in any
 * order): `now` when it keeps the gap after the last one, the longer pause after a run, and the daytime; otherwise
 * the earliest moment that does, with a random gap. The server asks this right before each send, so even a backlog
 * (a worker that was down, an outbox that was closed) never goes out in a burst.
 */
export function pacedSlot(opts: { now: Date; zone: string; recent?: Date[]; random?: () => number }): Date {
  const random = opts.random ?? Math.random;
  const recent = [...(opts.recent ?? [])].sort((a, b) => b.getTime() - a.getTime());
  let at = opts.now;
  const last = recent[0];
  if (last) {
    const pause = paceRunLength(recent) >= LINKEDIN_PACE.run;
    const need = (pause ? LINKEDIN_PACE.breakSec.min : LINKEDIN_PACE.gapSec.min) * SEC;
    if (at.getTime() - last.getTime() < need)
      at = new Date(last.getTime() + (pause ? paceBreakMs(random) : paceGapMs(random)));
  }
  return nextPaceDaytime(at, opts.zone, random);
}

export interface PaceItem {
  id: string;
  /** it goes as a connection request with the message as its note (they are not connected yet) */
  invite?: boolean;
  /** a key for their company, so two people at one company are not written to back to back */
  company?: string;
}

export interface PacedSend {
  id: string;
  at: Date;
  invite: boolean;
}

/** A LinkedIn send already made today or already planned, which the day's limits and the first gap count. */
export interface PaceTaken {
  at: Date;
  invite?: boolean;
}

/** The order with two people at one company never back to back, where the list allows it. */
export function companiesApart<T extends { company?: string }>(items: T[]): T[] {
  const left = [...items];
  const out: T[] = [];
  while (left.length) {
    const prev = out[out.length - 1]?.company;
    const i = prev ? left.findIndex((x) => !x.company || x.company !== prev) : 0;
    out.push(left.splice(i < 0 ? 0 : i, 1)[0]!);
  }
  return out;
}

/**
 * The time each message goes: from now (or the student's next morning), one at a time with a random gap, a longer
 * pause after every run, inside the student's daytime, at most `cap` a day counting what already went or is planned
 * that day, and at most `inviteCap` connection requests a day. A message that does not fit today goes the next morning;
 * a request that does not fit lets the messages behind it go first.
 */
export function planLinkedInPace(opts: {
  items: PaceItem[];
  now: Date;
  /** the student's zone: their daytime and their day */
  zone: string;
  /** LinkedIn messages a day, requests included: the student's limit (the cap table's, or their own lower one) */
  cap: number;
  /** connection requests a day; defaults to the paced day's */
  inviteCap?: number;
  taken?: PaceTaken[];
  random?: () => number;
}): PacedSend[] {
  const random = opts.random ?? Math.random;
  const zone = opts.zone;
  const cap = Math.max(1, Math.floor(opts.cap));
  const inviteCap = Math.max(
    1,
    Math.floor(Math.min(opts.inviteCap ?? LINKEDIN_PACE.invitesPerDay, SEND_CAPS.linkedinInvitesPerDay, cap)),
  );
  const count = new Map<string, number>();
  const invites = new Map<string, number>();
  const note = (at: Date, invite: boolean) => {
    const k = paceDay(at, zone);
    count.set(k, (count.get(k) ?? 0) + 1);
    if (invite) invites.set(k, (invites.get(k) ?? 0) + 1);
  };
  const taken = opts.taken ?? [];
  for (const t of taken) note(t.at, !!t.invite);
  // the first keeps a gap after what went just before it, or after the last one already planned
  const before = taken.map((t) => t.at).filter((t) => t.getTime() > opts.now.getTime() - DAY_MS);
  const latest = before.reduce<Date | undefined>((m, t) => (!m || t > m ? t : m), undefined);
  const start = latest && latest > opts.now ? latest : opts.now;
  let cursor = pacedSlot({ now: start, zone, recent: before, random });
  let run = paceRunLength(before.filter((t) => t <= cursor)) % LINKEDIN_PACE.run;
  // a run that ended long ago is over
  if (latest && cursor.getTime() - latest.getTime() >= LINKEDIN_PACE.breakSec.min * SEC) run = 0;

  const pending = companiesApart(opts.items);
  const out: PacedSend[] = [];
  for (let guard = 0; pending.length && guard < opts.items.length * 4 + 400; guard++) {
    if (!inPaceDaytime(cursor, zone)) {
      cursor = nextPaceDaytime(cursor, zone, random);
      run = 0;
      continue;
    }
    const k = paceDay(cursor, zone);
    const room = (count.get(k) ?? 0) < cap;
    const inviteRoom = (invites.get(k) ?? 0) < inviteCap;
    const i = room ? pending.findIndex((p) => !p.invite || inviteRoom) : -1;
    if (i < 0) {
      // today is full: the rest go the next morning
      cursor = nextPaceMorning(cursor, zone, random);
      run = 0;
      continue;
    }
    const item = pending.splice(i, 1)[0]!;
    const at = new Date(cursor);
    out.push({ id: item.id, at, invite: !!item.invite });
    note(at, !!item.invite);
    run++;
    const pause = run >= LINKEDIN_PACE.run;
    if (pause) run = 0;
    cursor = new Date(at.getTime() + (pause ? paceBreakMs(random) : paceGapMs(random)));
  }
  // never left without a time (a guard that ran out): the rest follow a gap apart
  for (const item of pending) {
    out.push({ id: item.id, at: new Date(cursor), invite: !!item.invite });
    cursor = new Date(cursor.getTime() + paceGapMs(random));
  }
  return out;
}

/** Whether a paced approval made at `clickedAt` still holds at `now`. */
export function pacedApprovalHolds(clickedAt: Date, now: Date): boolean {
  return now.getTime() - clickedAt.getTime() <= LINKEDIN_PACE.approvalDays * DAY_MS;
}
