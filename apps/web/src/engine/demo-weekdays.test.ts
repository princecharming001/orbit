// demo.test.ts sweeps the weekdays too, but it passes `now` to the loader and checks the brief's prep, thank-you and
// confirm cards. This suite loads the demo the way the app does, from the clock alone, and checks that every card the
// demo seeds a chat for is pending, including the bump and the time proposal, on the days a student actually opens it:
// a Friday evening, a weekend, early on a Monday, late at night.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/schema';
import { loadDemo } from './demo';

/** Local times, so the sweep means the same weekday and hour in any timezone the suite runs in. */
const LOADS = [
  ['Friday evening', '2026-10-09T18:00:00'],
  ['Saturday morning', '2026-10-10T10:00:00'],
  ['Sunday night', '2026-10-11T23:00:00'],
  ['Monday before work', '2026-10-05T07:00:00'],
] as const;

/**
 * Christmas Eve and Day, then New Year's Eve and Day, on a Thursday and Friday: by Saturday afternoon the last
 * business day is over three days back. The chat that just happened is dated inside the thank-you window all the
 * same (core demo/seed.ts recentChatStart). Nudges rest over the winter break, so the bump is not asked for here.
 */
const LONG_WEEKENDS = [
  ['Saturday evening after Christmas', '2026-12-26T20:12:00'],
  ['Sunday morning after Christmas', '2026-12-27T09:00:00'],
  ['Monday before work after Christmas', '2026-12-28T07:00:00'],
  ["Saturday afternoon after New Year's Day", '2027-01-02T17:00:00'],
] as const;

/** Cards the demo seeds a chat for: a scheduled chat, an unanswered outreach, a finished chat, two replies about times. */
const EXPECTED = ['prep_brief', 'follow_up_bump', 'thank_you', 'schedule_propose', 'schedule_confirm'];

afterEach(() => {
  vi.useRealTimers();
});

describe('demo loaded from the clock on any day of the week', () => {
  for (const [label, at] of LOADS)
    it(`shows prep, a pending bump and the scheduling cards on a ${label}`, async () => {
      vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
      vi.setSystemTime(new Date(at));
      const user = await loadDemo({ reset: true });
      const kinds = new Set(
        (await db.suggestions.where('userId').equals(user.id).toArray())
          .filter((s) => s.status === 'pending')
          .map((s) => s.kind),
      );
      for (const k of EXPECTED) expect(kinds, `${k} on a ${label}`).toContain(k);
    }, 60_000);

  for (const [label, at] of LONG_WEEKENDS)
    it(`still has the thank-you for the chat that just happened on a ${label}`, async () => {
      vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
      vi.setSystemTime(new Date(at));
      const user = await loadDemo({ reset: true });
      const pending = (await db.suggestions.where('userId').equals(user.id).toArray()).filter(
        (s) => s.status === 'pending',
      );
      expect(
        pending.map((s) => s.kind),
        label,
      ).toContain('thank_you');
    }, 60_000);
});
