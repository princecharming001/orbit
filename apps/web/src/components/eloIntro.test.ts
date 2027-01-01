import { ELO_LEVELS, eloAtMost, inNewDays } from '@orbit/core/profile';
import { afterEach, describe, expect, it } from 'vitest';
import { ELO_INTRO_HINT, eloIntroSteps, wantsEloIntro } from './eloIntro';

const g = globalThis as { __ORBIT_ELO_INTRO__?: unknown };
afterEach(() => {
  delete g.__ORBIT_ELO_INTRO__;
});

describe('the first slides about the ELO', () => {
  it('a new student walks from the Moon to the Black hole', () => {
    const s = eloIntroSteps(800, true);
    expect(s.map((x) => ELO_LEVELS[x.rank]!.name)).toEqual([
      'Moon',
      'Planet',
      'Star',
      'Solar system',
      'Black hole',
    ]);
    expect(s.map((x) => x.value)).toEqual([800, 1000, 1200, 1400, 2000]);
    expect(s[3]!.text).toBe('Three quiet weeks and it starts to slip.');
    expect(s[4]!.text).toBe('Galaxy at 1700. Black hole at 2000.');
  });

  it('starts from their own number and never repeats or goes down a rank', () => {
    for (const elo of [800, 873, 1000, 1085, 1200, 1399, 1400, 1443, 1699, 1700, 1950, 2000, 2400]) {
      const s = eloIntroSteps(elo, false);
      expect(s[0]!.value).toBe(elo);
      const ranks = s.map((x) => x.rank);
      expect(ranks).toEqual([...new Set(ranks)].sort((a, b) => a - b));
      expect(ranks.at(-1)).toBe(ELO_LEVELS.length - 1);
      for (const x of s) expect(`${x.title} ${x.text}`).not.toMatch(/undefined|NaN|[\u2014\u2013]/);
    }
  });

  it('says losing starts at the Solar system only on the Solar system', () => {
    for (const elo of [800, 1085, 1250]) {
      const keep = eloIntroSteps(elo, true).filter((x) => x.title === 'From here, keep moving');
      expect(keep.map((x) => ELO_LEVELS[x.rank]!.name)).toEqual(['Solar system']);
    }
  });

  it('promises what the scoring pays: double in the first two weeks', () => {
    expect(eloAtMost(800, true)).toEqual({ message: 14, reply: 47, call: 64 });
    expect(eloAtMost(800, false)).toEqual({ message: 7, reply: 24, call: 32 });
    expect(eloIntroSteps(800, true)[1]!.text).toBe(
      'First message up to +14. Reply up to +47. Call up to +64.',
    );
    const now = new Date('2027-01-15T12:00:00');
    expect(inNewDays('2027-01-02T12:00:00', now)).toBe(true);
    expect(inNewDays('2027-01-01T12:00:00', now)).toBe(false);
    expect(inNewDays(undefined, now)).toBe(false);
  });

  it('is held back in tests unless asked for, and never comes twice', () => {
    const user = { id: 'u1', createdAt: '2027-01-01T12:00:00' };
    const now = new Date('2027-01-02T12:00:00');
    expect(wantsEloIntro(user, {}, now)).toBe(false);
    g.__ORBIT_ELO_INTRO__ = 'on';
    expect(wantsEloIntro(user, {}, now)).toBe(true);
    expect(wantsEloIntro(user, { dismissedHints: [ELO_INTRO_HINT] }, now)).toBe(false);
  });
});
