import type { User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/schema';
import * as demo from '../engine/demo';
import { loadDemoOnce } from './demoOnce';

vi.mock('../engine/demo', async (original) => {
  const real = await original<typeof import('../engine/demo')>();
  return { ...real, loadDemo: vi.fn(real.loadDemo) };
});

/** Every table with its rows and keys, as they are stored. */
const everything = async () =>
  Object.fromEntries(
    await Promise.all(
      db.tables.map(
        async (t) =>
          [t.name, { rows: await t.toArray(), keys: await t.toCollection().primaryKeys() }] as const,
      ),
    ),
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-10-06T14:00:00'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the demo built once for a test file', () => {
  it('puts back row for row what loadDemo built, whatever a test did to it, and builds again at another time', async () => {
    const built = vi.mocked(demo.loadDemo);
    const user = await loadDemoOnce();
    expect(built).toHaveBeenCalledTimes(1);
    const first = await everything();
    // the demo is a real one: a student, people, mail
    expect(first.users!.rows).toHaveLength(1);
    expect(first.people!.rows.length).toBeGreaterThan(50);
    expect(first.messages!.rows.length).toBeGreaterThan(50);

    // a test's own changes: a table emptied, rows changed, a row added
    await db.people.clear();
    await db.suggestions.toCollection().modify({ status: 'dismissed' });
    await db.kv.put({ key: 'a test wrote this', value: 1 });
    expect(await everything()).not.toEqual(first);

    // the next test, at the same pinned time: no second build, and everything is as it was built
    vi.setSystemTime(new Date('2026-10-06T14:00:00'));
    const again = await loadDemoOnce();
    expect(built).toHaveBeenCalledTimes(1);
    expect(again).toEqual(user);
    expect(again).not.toBe(user);
    expect(await everything()).toEqual(first);

    // a test at another time gets a demo built for that time, not the copy
    vi.setSystemTime(new Date('2026-10-08T09:00:00'));
    built.mockImplementationOnce(async () => ({ ...user, id: 'built-again' }) as User);
    expect((await loadDemoOnce()).id).toBe('built-again');
    expect(built).toHaveBeenCalledTimes(2);
  }, 120_000);
});
