import { describe, expect, it } from 'vitest';
import { responsePrior } from '../recommend/score';
import type { Person } from '../types';
import { linkedinActivityMark, quietForAYear } from '../warmup/activity';
import {
  blankHeadline,
  lastPostOf,
  type ProfileFacts,
  type ProfileVerdict,
  profileMark,
  profileSigns,
  profileSignWords,
  profileVerdict,
  sameProfileMark,
} from './substance';

const NOW = new Date('2026-12-23T12:00:00Z');
const verdict = (f: ProfileFacts) => profileVerdict(profileSigns(f, NOW));
const real = { headline: 'Analyst at Evercore', title: 'Analyst', org: 'Evercore' };
const blank = { headline: '--', title: null, org: null };

describe('profileVerdict', () => {
  const cases: [string, ProfileFacts, ProfileVerdict][] = [
    ['a full profile', { ...real, photo: true, about: true, jobs: true, connected: true }, 'fine'],
    ['a shell: no photo and a blank headline', { ...blank, photo: false, connected: true }, 'empty'],
    [
      'no photo and a headline that names no role',
      { headline: 'Dreamer', photo: false, connected: true },
      'empty',
    ],
    [
      'no photo, and a full headline no title could be read from',
      { headline: 'Prev @ Roblox | CS @ UC Berkeley', photo: false, connected: true },
      'fine',
    ],
    ['a CSV import nobody looked at', {}, 'unknown'],
    ['no photo and nothing else against them', { ...real, photo: false, connected: true }, 'fine'],
    ['no photo and no About', { ...real, photo: false, about: false, jobs: true, connected: true }, 'thin'],
    ['a stranger whose photo is hidden', { ...real, photo: false }, 'fine'],
    ['a stranger with no photo and no About', { ...real, photo: false, about: false, jobs: true }, 'fine'],
    ['a stranger with no photo and nothing said', { ...blank, photo: false }, 'empty'],
    ['a photo and a blank headline: one line, one sign', { ...blank, photo: true, connected: true }, 'fine'],
    [
      'a blank headline, but jobs on the profile',
      { ...blank, photo: false, about: true, jobs: true, connected: true },
      'fine',
    ],
    [
      'a whole read with no About and no jobs',
      { ...real, photo: true, about: false, jobs: false, whole: true },
      'empty',
    ],
    ['the same read, not known to be whole', { ...real, photo: true, about: false, jobs: false }, 'fine'],
    [
      'not known to be whole, and no photo',
      { ...real, photo: false, about: false, jobs: false, connected: true },
      'thin',
    ],
    [
      'someone with a photo who never posts',
      { ...real, photo: true, connected: true, lastPost: 'none' },
      'fine',
    ],
    ['no photo and never posts', { ...real, photo: false, connected: true, lastPost: 'none' }, 'thin'],
    [
      'no photo and posted last month',
      { ...real, photo: false, connected: true, lastPost: '2026-11-20' },
      'fine',
    ],
    ['12 connections and no photo', { ...real, photo: false, connected: true, connections: 12 }, 'empty'],
    [
      '12 connections, all else there',
      { ...real, photo: true, about: true, jobs: true, connections: 12 },
      'fine',
    ],
    ['120 connections and no photo', { ...real, photo: false, connected: true, connections: 120 }, 'fine'],
  ];
  it.each(cases)('%s', (_name, facts, want) => {
    expect(verdict(facts)).toBe(want);
  });
});

describe('blankHeadline', () => {
  it('reads marks, emoji and stand-ins as nothing said', () => {
    for (const h of ['', null, '--', '.', '—', '✨✨', '\u200e', '8424', 'Student', 'LinkedIn Member', 'n/a'])
      expect(blankHeadline(h), String(h)).toBe(true);
    for (const h of ['Student at UC Berkeley', 'CS @ UCLA', 'Building', 'VC', '学生会 主席'])
      expect(blankHeadline(h), h).toBe(false);
  });
});

describe('profileMark', () => {
  it('keeps nothing for a profile that is fine or unseen', () => {
    expect(profileMark({ ...real, photo: true, connected: true }, NOW)).toBeUndefined();
    expect(profileMark({}, NOW)).toBeUndefined();
  });
  it('is the same mark whatever the day', () => {
    const f: ProfileFacts = { ...blank, photo: false, connected: true };
    const a = profileMark(f, NOW)!;
    const b = profileMark(f, new Date('2026-12-30T00:00:00Z'))!;
    expect(a.at).not.toBe(b.at);
    expect(sameProfileMark(a, b)).toBe(true);
    expect(sameProfileMark(a, undefined)).toBe(false);
    expect(sameProfileMark(undefined, null)).toBe(true);
  });
  it('says the facts', () => {
    expect(profileSignWords(['no_headline', 'no_photo', 'no_role'])).toBe('No headline, no photo');
    expect(profileSignWords([])).toBe('');
  });
  it('ranks a thin profile below the same person with a full one', () => {
    const p = { currentTitle: 'Analyst' } as Person;
    const user = { school: 'UC Berkeley', majors: [] };
    const mark = { verdict: 'thin' as const, signs: [], at: NOW.toISOString() };
    expect(responsePrior({ ...p, linkedinProfile: mark }, user)).toBeLessThan(responsePrior(p, user));
  });
});

describe('a year without a post', () => {
  it('a repost in the year is still being there, and an undated post is never held against them', () => {
    expect(quietForAYear([], NOW)).toBe(true);
    expect(quietForAYear([{ at: '2025-06-01' }, { at: '2026-12-01', isRepost: true }], NOW)).toBe(false);
    expect(quietForAYear([{ at: '2025-06-01' }], NOW)).toBe(true);
    expect(quietForAYear([{ at: '2026-03-01' }], NOW)).toBe(false);
    expect(quietForAYear([{ at: null }], NOW)).toBe(false);
  });
  it('is kept with the activity mark, and an older mark says nothing', () => {
    expect(lastPostOf(linkedinActivityMark([], NOW))).toBe('none');
    expect(lastPostOf({ verdict: 'quiet', at: NOW.toISOString(), posts: 0 })).toBeUndefined();
    expect(lastPostOf(undefined)).toBeUndefined();
  });
});
