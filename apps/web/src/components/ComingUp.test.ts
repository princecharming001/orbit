import { describe, expect, it } from 'vitest';
import { callTime, isSoon } from './ComingUp';

const now = new Date(2026, 11, 28, 22, 30);
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).toISOString();

describe('a call under Coming up', () => {
  it('says today, tomorrow, then the weekday', () => {
    expect(callTime(at(28, 23), now)).toBe('Today, 11:00 PM');
    expect(callTime(at(29, 17), now)).toBe('Tomorrow, 5:00 PM');
    expect(callTime(at(31, 11, 30), now)).toBe('Thu, 11:30 AM');
  });
  it('has the dot today and tomorrow only, by the calendar', () => {
    expect([at(28, 22), at(29, 23, 59), at(30, 0)].map((t) => isSoon(t, now))).toEqual([true, true, false]);
  });
});
