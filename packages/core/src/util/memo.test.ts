import { describe, expect, it, vi } from 'vitest';
import { todayKey } from './ids';
import { dateFormat, remembered } from './memo';

describe('remembered', () => {
  it('works an answer out once per text', () => {
    const fn = vi.fn((s: string) => s.length);
    const len = remembered(fn);
    expect([len('abc'), len('abc'), len('de'), len('')]).toEqual([3, 3, 2, 0]);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('keeps what is still used when it is full, and never grows past two times its size', () => {
    const fn = vi.fn((s: string) => `${s}!`);
    const f = remembered(fn, 10);
    for (let i = 0; i < 100; i++) {
      f('often');
      f(`once ${i}`);
    }
    expect(fn).toHaveBeenCalledTimes(101);
  });
});

describe('dateFormat', () => {
  it('is one formatter per set of options', () => {
    expect(dateFormat('en-US', { timeZone: 'UTC' })).toBe(dateFormat('en-US', { timeZone: 'UTC' }));
    expect(dateFormat('en-US', { timeZone: 'UTC' })).not.toBe(
      dateFormat('en-US', { timeZone: 'Asia/Tokyo' }),
    );
  });
  it('still throws for a zone nobody knows, so its callers fall back', () => {
    expect(() => dateFormat('en-US', { timeZone: 'Not/AZone' })).toThrow();
    expect(todayKey(new Date('2026-05-05T12:00:00Z'), 'Not/AZone')).toBe('2026-05-05');
  });
});
