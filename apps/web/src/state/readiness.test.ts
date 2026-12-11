/**
 * Audit S4: the readiness poll backs off while nothing moves (6, 12, 24, 48, then 60 seconds), starts over when the
 * answer moves or the student comes back, and stops once there is nothing left to wait for.
 */
import type { Readiness } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const answers: { state: Readiness['state']; progress: number }[] = [];
let asked: number[] = [];

vi.mock('../engine/notify', () => ({
  notifyStatus: vi.fn(async () => {
    asked.push(Date.now());
    const a = answers[0] ?? { state: 'usable', progress: 0.5 };
    return { readiness: { state: a.state, steps: [], progress: a.progress, headline: a.state } };
  }),
  readinessFromSync: () => undefined,
}));
vi.mock('../engine/serverSync', () => ({
  subscribeSyncStatus: () => () => {},
  syncStatusNow: () => undefined,
}));
vi.mock('../integrations/orbitApi', () => ({ isAccountMode: () => true, isSignedIn: () => true }));

const { nextWait, resetReadinessForTests, SLOWEST_MS, watchReadiness, WHILE_SYNCING_MS } = await import(
  './readiness'
);

/** the waits between asks, in seconds */
const gaps = () => asked.slice(1).map((t, i) => Math.round((t - asked[i]!) / 1000));

describe('the readiness poll (audit S4)', () => {
  let stop: () => void;
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2027-01-05T12:00:00Z') });
    resetReadinessForTests();
    answers.length = 0;
    asked = [];
  });
  afterEach(() => {
    stop?.();
    vi.useRealTimers();
  });

  it('doubles the wait while nothing moves, up to a minute', async () => {
    expect(nextWait(WHILE_SYNCING_MS, false)).toBe(12_000);
    expect(nextWait(48_000, false)).toBe(SLOWEST_MS);
    expect(nextWait(SLOWEST_MS, true)).toBe(WHILE_SYNCING_MS);
    stop = watchReadiness();
    await vi.advanceTimersByTimeAsync((6 + 12 + 24 + 48 + 60 + 60) * 1000 + 100);
    expect(gaps()).toEqual([6, 12, 24, 48, 60, 60]);
  });

  it('starts over when the answer moves, and stops once Orbit is ready', async () => {
    stop = watchReadiness();
    await vi.advanceTimersByTimeAsync(6_000 + 12_000 + 100);
    expect(gaps()).toEqual([6, 12]);
    // progress: the next waits are short again
    answers.unshift({ state: 'usable', progress: 0.7 });
    await vi.advanceTimersByTimeAsync(24_000 + 6_000 + 100);
    expect(gaps().slice(2)).toEqual([24, 6]);
    // ready: no more asks, however long the tab stays open
    answers.unshift({ state: 'ready', progress: 1 });
    await vi.advanceTimersByTimeAsync(12_000 + 100);
    const n = asked.length;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(asked.length).toBe(n);
  });

  it('an import that needs the student (stopped, or sign in again) is not polled; coming back to the tab asks again', async () => {
    answers.unshift({ state: 'problem', progress: 0.6 });
    stop = watchReadiness();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(asked).toHaveLength(1);
    // the student comes back (they may have fixed it in another tab): asked again, and watched closely if it runs again
    answers.unshift({ state: 'usable', progress: 0.65 });
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(6_000 + 100);
    expect(asked).toHaveLength(3);
  });

  it('a click resets a backed-off wait without asking at once', async () => {
    stop = watchReadiness();
    await vi.advanceTimersByTimeAsync(6_000 + 12_000 + 24_000 + 100);
    expect(gaps()).toEqual([6, 12, 24]);
    // the next wait would be 48 s; a click brings it back to 6
    await vi.advanceTimersByTimeAsync(10_000);
    document.dispatchEvent(new Event('pointerdown'));
    const before = asked.length;
    await vi.advanceTimersByTimeAsync(6_000 + 100);
    expect(asked.length).toBe(before + 1);
  });
});
