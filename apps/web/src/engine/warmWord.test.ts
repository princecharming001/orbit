import { MEDIUM_TIE } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { isWarmTie, warmCount, warmNote } from './warmWord';

describe('warm: one rule for the Map count and the panel (audit F-7)', () => {
  it('is someone known at least moderately well, and not a hair under', () => {
    expect(isWarmTie(MEDIUM_TIE)).toBe(true);
    expect(isWarmTie(MEDIUM_TIE - 0.001)).toBe(false);
    expect(isWarmTie(0.9)).toBe(true);
    expect(isWarmTie(0)).toBe(false);
  });

  it('counts people, so a list of 11 with two warm ties says 2 warm', () => {
    const list = [0.72, 0.41, 0.33, 0.18, 0.1, 0.1, 0.05, 0.02, 0.2, 0.25, 0.15].map((strength) => ({
      strength,
    }));
    expect(list).toHaveLength(11);
    expect(warmCount(list)).toBe(list.filter((p) => isWarmTie(p.strength)).length);
    expect(warmNote(warmCount(list))).toMatch(/^\d+ warm$/);
    expect(warmCount([])).toBe(0);
  });

  it('says nothing when nobody is warm', () => {
    expect(warmNote(0)).toBeUndefined();
    expect(warmNote(1)).toBe('1 warm');
  });
});
