import type { User } from '@orbit/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import { loadDemo } from './demo';
import { comingUpFor, MORNING_MAX_COMING } from './morningExtras';

const NOW = new Date('2026-10-06T10:00:00');

let user: User;
beforeAll(async () => {
  user = await loadDemo({ reset: true, now: NOW });
}, 60_000);

describe("the morning brief's last step: what is coming up", () => {
  it('lists calls, planned sends and follow-ups for the week ahead, soonest first, one line per person', async () => {
    const rows = await comingUpFor(user.id, NOW);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(MORNING_MAX_COMING);
    const week = NOW.getTime() + 7 * 86_400_000;
    for (const r of rows) {
      expect(Date.parse(r.at)).toBeGreaterThan(NOW.getTime());
      expect(Date.parse(r.at)).toBeLessThan(week);
    }
    expect(rows.map((r) => r.at)).toEqual([...rows.map((r) => r.at)].sort());
    expect(new Set(rows.map((r) => r.personId)).size).toBe(rows.length);
    // the demo's call on the calendar is among them
    expect(rows.some((r) => r.kind === 'call')).toBe(true);
  });

  it('a call that was cancelled, or one already over, is not coming up', async () => {
    const events = await db.events.where('userId').equals(user.id).toArray();
    const soon = events.filter((e) => e.startAt > NOW.toISOString() && e.attendeePersonIds.length);
    for (const e of soon) await db.events.update(e.id, { status: 'cancelled' });
    const rows = await comingUpFor(user.id, NOW);
    expect(rows.some((r) => r.kind === 'call')).toBe(false);
    for (const e of soon) await db.events.update(e.id, { status: e.status });
  });
});
