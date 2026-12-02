import { describe, expect, it } from 'vitest';
import { zonedParts } from '../compose/window';
import {
  companiesApart,
  inPaceDaytime,
  LINKEDIN_PACE,
  nextPaceMorning,
  type PaceItem,
  pacedApprovalHolds,
  pacedSlot,
  paceRunLength,
  planLinkedInPace,
} from '../safety/linkedinPace';

/** Send to many's one click on LinkedIn: one at a time, a random gap, a pause after a run, daytime, the day's limits. */

const TZ = 'America/New_York';
/** Tuesday 6 October 2026, 10:00 in New York */
const NOW = new Date('2026-10-06T14:00:00Z');
const SEC = 1000;
const MIN = 60 * SEC;

function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const items = (n: number, over: (i: number) => Partial<PaceItem> = () => ({})): PaceItem[] =>
  Array.from({ length: n }, (_, i) => ({ id: `m${i}`, ...over(i) }));
const minutesOf = (d: Date) => {
  const p = zonedParts(d, TZ);
  return p.hour * 60 + p.minute;
};
const gaps = (ts: Date[]) => ts.slice(1).map((t, i) => t.getTime() - ts[i]!.getTime());

describe('the paced plan', () => {
  it('sends the first now and the rest a random 45 to 120 seconds apart, never one fixed interval', () => {
    const plan = planLinkedInPace({ items: items(8), now: NOW, zone: TZ, cap: 10, random: rng(3) });
    expect(plan.map((p) => p.id)).toEqual(items(8).map((i) => i.id));
    expect(plan[0]!.at.getTime()).toBe(NOW.getTime());
    const g = gaps(plan.map((p) => p.at));
    for (const x of g) {
      expect(x).toBeGreaterThanOrEqual(LINKEDIN_PACE.gapSec.min * SEC);
      expect(x).toBeLessThanOrEqual(LINKEDIN_PACE.gapSec.max * SEC);
    }
    // a different gap each time: not a clock
    expect(new Set(g).size).toBeGreaterThan(g.length / 2);
    // and not on the minute either
    expect(plan.slice(1).some((p) => p.at.getSeconds() !== 0)).toBe(true);
  });

  it('pauses 5 to 10 minutes after every 10 in a row', () => {
    // a limit above ten, so the run shows inside one day (with the cap table's 10, the eleventh is the next morning)
    const plan = planLinkedInPace({ items: items(14), now: NOW, zone: TZ, cap: 20, random: rng(9) });
    const g = gaps(plan.map((p) => p.at));
    g.forEach((x, i) => {
      if (i === 9) {
        expect(x).toBeGreaterThanOrEqual(LINKEDIN_PACE.breakSec.min * SEC);
        expect(x).toBeLessThanOrEqual(LINKEDIN_PACE.breakSec.max * SEC);
      } else expect(x).toBeLessThanOrEqual(LINKEDIN_PACE.gapSec.max * SEC);
    });
    // a run still going when the student clicks again: the first new one waits the pause after it
    const run = Array.from({ length: 10 }, (_, i) => ({ at: new Date(NOW.getTime() - (10 - i) * MIN) }));
    expect(paceRunLength(run.map((r) => r.at))).toBe(10);
    const next = planLinkedInPace({
      items: items(2),
      now: NOW,
      zone: TZ,
      cap: 20,
      taken: run,
      random: rng(2),
    });
    const pause = next[0]!.at.getTime() - run[9]!.at.getTime();
    expect(pause).toBeGreaterThanOrEqual(LINKEDIN_PACE.breakSec.min * SEC);
    expect(pause).toBeLessThanOrEqual(LINKEDIN_PACE.breakSec.max * SEC);
    // and the check right before a send says the same
    const slot = pacedSlot({ now: NOW, zone: TZ, recent: run.map((r) => r.at), random: rng(5) });
    expect(slot.getTime() - run[9]!.at.getTime()).toBeGreaterThanOrEqual(LINKEDIN_PACE.breakSec.min * SEC);
  });

  it('stays inside the student’s daytime: a click at night starts the next morning', () => {
    // Tuesday 22:30 in New York
    const night = new Date('2026-10-07T02:30:00Z');
    const plan = planLinkedInPace({ items: items(4), now: night, zone: TZ, cap: 10, random: rng(5) });
    for (const p of plan) {
      expect(inPaceDaytime(p.at, TZ)).toBe(true);
      expect(zonedParts(p.at, TZ).key).toBe('2026-10-07');
    }
    const first = minutesOf(plan[0]!.at);
    expect(first).toBeGreaterThanOrEqual(9 * 60);
    expect(first).toBeLessThanOrEqual(9 * 60 + 12);
    // near the day's end, what does not fit before 20:00 goes the next morning
    const late = new Date('2026-10-06T23:57:00Z'); // 19:57
    const evening = planLinkedInPace({ items: items(5), now: late, zone: TZ, cap: 10, random: rng(6) });
    for (const p of evening) expect(inPaceDaytime(p.at, TZ)).toBe(true);
    expect(new Set(evening.map((p) => zonedParts(p.at, TZ).key)).size).toBe(2);
  });

  it('what is over today’s limit rolls to the next morning, counting what already went today', () => {
    const taken = [{ at: new Date(NOW.getTime() - 60 * MIN) }, { at: new Date(NOW.getTime() - 50 * MIN) }];
    const plan = planLinkedInPace({ items: items(12), now: NOW, zone: TZ, cap: 10, taken, random: rng(7) });
    const byDay = new Map<string, number>();
    for (const p of plan) {
      const k = zonedParts(p.at, TZ).key;
      byDay.set(k, (byDay.get(k) ?? 0) + 1);
    }
    expect([...byDay.entries()]).toEqual([
      ['2026-10-06', 8],
      ['2026-10-07', 4],
    ]);
    const tomorrow = plan.filter((p) => zonedParts(p.at, TZ).key === '2026-10-07');
    const m = minutesOf(tomorrow[0]!.at);
    expect(m).toBeGreaterThanOrEqual(9 * 60);
    expect(m).toBeLessThanOrEqual(9 * 60 + 12);
    // the student's own lower limit holds too
    const own = planLinkedInPace({ items: items(5), now: NOW, zone: TZ, cap: 3, random: rng(7) });
    expect(own.filter((p) => zonedParts(p.at, TZ).key === '2026-10-06')).toHaveLength(3);
  });

  it('connection requests have their own lower day; the messages behind them go first', () => {
    // eight not connected yet, then three messages to connections
    const list = items(11, (i) => (i < 8 ? { invite: true } : {}));
    const plan = planLinkedInPace({ items: list, now: NOW, zone: TZ, cap: 10, random: rng(8) });
    const today = plan.filter((p) => zonedParts(p.at, TZ).key === '2026-10-06');
    expect(today.filter((p) => p.invite)).toHaveLength(LINKEDIN_PACE.invitesPerDay);
    // the three messages did not wait behind the requests that did not fit
    expect(today.filter((p) => !p.invite)).toHaveLength(3);
    const rest = plan.filter((p) => zonedParts(p.at, TZ).key === '2026-10-07');
    expect(rest).toHaveLength(3);
    expect(rest.every((p) => p.invite)).toBe(true);
    expect(LINKEDIN_PACE.invitesPerDay).toBeLessThan(10);
  });

  it('keeps a gap after what went just before the click, and after a plan already running', () => {
    const just = new Date(NOW.getTime() - 10 * SEC);
    const plan = planLinkedInPace({ items: items(2), now: NOW, zone: TZ, cap: 10, taken: [{ at: just }] });
    expect(plan[0]!.at.getTime() - just.getTime()).toBeGreaterThanOrEqual(LINKEDIN_PACE.gapSec.min * SEC);
    const ahead = new Date(NOW.getTime() + 20 * MIN);
    const after = planLinkedInPace({ items: items(2), now: NOW, zone: TZ, cap: 10, taken: [{ at: ahead }] });
    expect(after[0]!.at.getTime()).toBeGreaterThan(ahead.getTime());
  });

  it('keeps two people at one company apart where the list allows it', () => {
    const list: PaceItem[] = [
      { id: 'a1', company: 'stripe' },
      { id: 'a2', company: 'stripe' },
      { id: 'b1', company: 'ramp' },
      { id: 'a3', company: 'stripe' },
      { id: 'c1' },
    ];
    expect(companiesApart(list).map((x) => x.id)).toEqual(['a1', 'b1', 'a2', 'c1', 'a3']);
  });
});

describe('the check right before each paced send', () => {
  it('lets a message go now when the last one is a gap behind, and moves one that is too close', () => {
    expect(pacedSlot({ now: NOW, zone: TZ, recent: [new Date(NOW.getTime() - 2 * MIN)] })).toEqual(NOW);
    const close = new Date(NOW.getTime() - 5 * SEC);
    const at = pacedSlot({ now: NOW, zone: TZ, recent: [close], random: rng(1) });
    expect(at.getTime() - close.getTime()).toBeGreaterThanOrEqual(LINKEDIN_PACE.gapSec.min * SEC);
    expect(at.getTime() - close.getTime()).toBeLessThanOrEqual(LINKEDIN_PACE.gapSec.max * SEC);
  });

  it('a backlog due at night waits for the morning', () => {
    const night = new Date('2026-10-07T03:00:00Z');
    const at = pacedSlot({ now: night, zone: TZ, random: rng(2) });
    expect(zonedParts(at, TZ).key).toBe('2026-10-07');
    expect(inPaceDaytime(at, TZ)).toBe(true);
    expect(nextPaceMorning(NOW, TZ, () => 0)).toEqual(new Date('2026-10-07T13:00:00Z'));
  });

  it('the one click holds for two weeks, then a message waits for a new press', () => {
    expect(pacedApprovalHolds(NOW, new Date(NOW.getTime() + 13 * 86_400_000))).toBe(true);
    expect(pacedApprovalHolds(NOW, new Date(NOW.getTime() + 15 * 86_400_000))).toBe(false);
  });
});
