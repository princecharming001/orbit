/**
 * A guard on how much work building the demo and opening the app cost.
 *
 * Every page load runs the opening passes (engine/startup.ts, engine/sync.ts dailyMaintenance), and "Try the demo"
 * replays a season of mail through the engine. A change that makes either read a few more tables looks harmless in
 * review and is paid on every open: one such change (the not-a-person rule read for everyone after every import, and
 * three whole tables read on every open) pushed the browser tests past their time limits and held up a release, and
 * nothing had said so earlier. This test says so, in seconds, on any machine. It counts instead of timing:
 *
 * - what the code asks of IndexedDB (test/idbWork.ts): transactions opened, read requests, rows read, rows written;
 * - calls into three functions that are costly when run for everyone: the not-a-person rule (storedPersonVerdict),
 *   the duplicate search (findDuplicatePairs) and the closeness score (tieStrength).
 *
 * The same code gives the same counts on any machine, however busy (rowsRead moves by a few rows in a hundred
 * thousand between runs, nothing else moves), so a budget on them does not flake the way a time limit does.
 *
 * WHEN THIS FAILS
 * - Over budget, and you did not mean to add work: the failure names the number that grew and the path it grew on.
 *   Look in what you changed for a read of a whole table (rowsRead), a query or a write inside a loop (reads, writes),
 *   one transaction per row (transactions), or a rule now run for every person (the function counts).
 * - Over budget, and the new work is wanted: raise that number in BUDGET below to about a quarter above the `measured`
 *   value the failure reports, in the same commit, and say why in the commit message. A quarter is room for small
 *   changes to come, not for noise: there is none.
 * - Under the floor (the work fell below 60% of its budget): it got cheaper. Lower the budget to about a quarter above
 *   the new number, so the guard stays close enough to catch the next regression.
 * To see every number at once: WORK_REPORT=1 pnpm exec vitest run src/engine/startupWork.test.ts
 */
import type { User } from '@orbit/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../db/schema';
import { countIdbWork, type IdbWork } from '../test/idbWork';
import { DEMO_USER_ID, loadDemo } from './demo';
import { startupPasses } from './startup';
import { dailyMaintenance } from './sync';

// The Tuesday morning the browser tests pin the clock to (e2e/helpers.ts).
const NOW = new Date('2026-10-06T10:00:00');

const COUNTED = ['storedPersonVerdict', 'findDuplicatePairs', 'tieStrength'] as const;
type Work = IdbWork & Record<(typeof COUNTED)[number], number>;

const calls = vi.hoisted(() => ({ made: {} as Record<string, number> }));
vi.mock('@orbit/core', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const counted = (name: string) => {
    const fn = real[name] as (...args: unknown[]) => unknown;
    if (typeof fn !== 'function') throw new Error(`@orbit/core has no ${name} to count`);
    return (...args: unknown[]) => {
      calls.made[name] = (calls.made[name] ?? 0) + 1;
      return fn(...args);
    };
  };
  return {
    ...real,
    storedPersonVerdict: counted('storedPersonVerdict'),
    findDuplicatePairs: counted('findDuplicatePairs'),
    tieStrength: counted('tieStrength'),
  };
});

/**
 * Each number is what was measured on 2026-12-03 (in the comment beside it) with about a quarter on top. A zero is
 * meant: nothing scores closeness, searches for duplicates or runs the not-a-person rule on an open after the day's
 * first. See WHEN THIS FAILS before changing one.
 */
const BUDGET: Record<string, Work> = {
  // the demo's season of mail, calendar and notes replayed through the engine, over the browser's own tables. The
  // immediate rules are not asked after each of its steps (SH-03: 11,914 transactions and 113,923 rows read before),
  // and closeness and the duplicate search are worked out once after the last (6,266 and 43,203 before)
  buildDemo: {
    transactions: 5_700, // 4,542
    reads: 5_900, // 4,682
    rowsRead: 19_600, // 15,621 (31,562 before the people and companies were kept in memory, db/rows.ts)
    writes: 3_700, // 2,958
    storedPersonVerdict: 50, // 0: only people in a likely duplicate pair are read (8,740 when it was everyone)
    findDuplicatePairs: 2, // 1 (92 when it was asked after each email)
    tieStrength: 268, // 214 (311 when it was asked after each email)
  },
  // "Try the demo" itself: the same replay over tables in memory (db/memoryStage.ts), so the disk gets one write
  pressDemo: {
    transactions: 6, // 3
    reads: 5, // 0
    rowsRead: 5, // 0
    writes: 2_840, // 2,272
    storedPersonVerdict: 50, // 0
    findDuplicatePairs: 2, // 1
    tieStrength: 268, // 214
  },
  // the demo opened for the first time that day: every closeness score again, and the day's brief
  firstOpen: {
    transactions: 250, // 200
    reads: 375, // 298 (463 before the scores of everyone were written in one go)
    rowsRead: 7_500, // 5,974
    writes: 55, // 44 (218 when a score that had not moved was written again)
    storedPersonVerdict: 50, // 0
    findDuplicatePairs: 2, // 0
    tieStrength: 240, // 190
  },
  // the demo opened again: what every page load after the first pays
  laterOpen: {
    transactions: 19, // 15
    reads: 19, // 15
    rowsRead: 185, // 145 (394 with three whole tables read on every open)
    writes: 5, // 0
    storedPersonVerdict: 0,
    findDuplicatePairs: 0,
    tieStrength: 0,
  },
  // a student's own profile opened for the first time: the one-time cleanup (engine/cleanup.ts) and the repairs
  ownFirstOpen: {
    transactions: 2_030, // 1,625
    reads: 1_715, // 1,372 (1,899 before what scoring shares was read once for everyone)
    rowsRead: 9_700, // 7,757
    writes: 175, // 140 (234 when a score that had not moved was written again)
    storedPersonVerdict: 120, // 95: everyone once, when the rule's version changes
    findDuplicatePairs: 2, // 0
    tieStrength: 240, // 190
  },
  // a student's own profile opened again: what every page load after the first pays
  ownLaterOpen: {
    transactions: 39, // 31
    reads: 37, // 29
    rowsRead: 600, // 477 (752 before the people were kept in memory, 1,001 with three whole tables read on every open)
    writes: 5, // 2
    storedPersonVerdict: 0,
    findDuplicatePairs: 0,
    tieStrength: 0,
  },
};

const measured: Record<string, Work> = {};

async function count<T>(name: string, work: () => Promise<T>): Promise<T> {
  calls.made = {};
  const r = await countIdbWork(work);
  measured[name] = {
    ...r.work,
    storedPersonVerdict: calls.made.storedPersonVerdict ?? 0,
    findDuplicatePairs: calls.made.findDuplicatePairs ?? 0,
    tieStrength: calls.made.tieStrength ?? 0,
  };
  return r.result;
}

/** What the app shell starts when it mounts on a profile: the day's maintenance and the opening passes, at once. */
const open = (name: string, user: User) =>
  count(name, () => Promise.all([dailyMaintenance(user), startupPasses(user)]));

/** The demo's rows, handed to a student's own profile: the passes that skip the demo run on a full season of data. */
async function asOwnProfile(demo: User): Promise<User> {
  const id = 'student-own';
  const user: User = { ...demo, id };
  await db.transaction('rw', db.tables, async () => {
    for (const table of db.tables) {
      if (table.schema.primKey.keyPath === 'userId') {
        const row = await table.get(DEMO_USER_ID);
        if (!row) continue;
        await table.delete(DEMO_USER_ID);
        await table.put({ ...row, userId: id });
      } else if (table.schema.indexes.some((i) => i.name === 'userId'))
        await table.where('userId').equals(DEMO_USER_ID).modify({ userId: id });
    }
    await db.users.delete(DEMO_USER_ID);
    await db.users.put(user);
    await db.kv.put({ key: 'currentUserId', value: id });
  });
  return user;
}

function within(name: string) {
  const got = measured[name]!;
  const budget = BUDGET[name]!;
  for (const k of Object.keys(budget) as (keyof Work)[]) {
    expect(
      got[k],
      `${name}.${k}: measured ${got[k]}, budget ${budget[k]}. See WHEN THIS FAILS at the top of this file.`,
    ).toBeLessThanOrEqual(budget[k]);
    // a small number has no floor: one row more or less is not a change worth a new budget
    if (budget[k] >= 100)
      expect(
        got[k],
        `${name}.${k}: measured ${got[k]} is under 60% of its budget ${budget[k]}. Lower the budget (top of this file).`,
      ).toBeGreaterThanOrEqual(Math.floor(budget[k] * 0.6));
  }
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  const fetched = vi.fn(async () => {
    throw new Error('no network in this test');
  });
  vi.stubGlobal('fetch', fetched);
  // the replay over the browser's own tables, so everything it asks for is counted...
  await count('buildDemo', () => loadDemo());
  // ...and the way the button does it: over tables in memory, written to disk once
  const demo = await count('pressDemo', () => loadDemo({ reset: true }));
  await open('firstOpen', demo);
  await open('laterOpen', demo);
  const own = await asOwnProfile(demo);
  await open('ownFirstOpen', own);
  await open('ownLaterOpen', own);
  // nothing here reaches for the network: a pass that starts to would make the counts depend on it
  expect(fetched).not.toHaveBeenCalled();
  if (process.env.WORK_REPORT)
    for (const [k, v] of Object.entries(measured)) console.log(k, JSON.stringify(v));
}, 120_000);
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the work the app does stays within its budget', () => {
  it('building the demo ("Try the demo")', () => within('buildDemo'));
  it('what the button asks of the disk: a few transactions, and each row written once', () =>
    within('pressDemo'));
  it('opening the app on the demo for the first time that day', () => within('firstOpen'));
  it('opening the app on the demo again (every page load after it)', () => within('laterOpen'));
  it("the first open of a student's own profile, with the one-time cleanup", () => within('ownFirstOpen'));
  it("opening a student's own profile again (every page load after it)", () => within('ownLaterOpen'));
});
