import { describe, expect, it } from 'vitest';
import { cleanFocus, FOCUS_MAX_CHARS, focusFromProfile, focusProblem, joinFocus, splitFocus } from './focus';

describe('a focus entry', () => {
  it('takes plain words, names, places and words spelled wrong', () => {
    for (const ok of [
      'data science',
      'New York',
      'Stripe',
      'product management',
      'machine lerning',
      'C++',
      'Web3',
      'São Paulo',
      'fintech',
      'NYC',
      'AI',
      'Series A startups',
      'rhythm games',
      'Zürich',
      '東京',
    ])
      expect(focusProblem(ok), ok).toBeUndefined();
  });

  it('turns away keyboard mash, random characters, no letters and profanity', () => {
    for (const bad of [
      'asdfgh',
      'qwerty',
      'hjkl',
      'xkcdqzt',
      'zzzzz',
      'aaaa',
      '!!!!',
      '12345',
      '#$%^&*',
      '...',
      'a1b2c3d4e5f6',
      'shit',
      'fucking jobs',
      'bcdfghjk',
    ])
      expect(focusProblem(bad), bad).toBe('garbage');
  });

  it('says when it is too short, too long, or the list is full', () => {
    expect(focusProblem('a')).toBe('short');
    expect(focusProblem('word '.repeat(20))).toBe('long');
    const many = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
    expect(focusProblem('nine', many)).toBe('full');
    const filler = [
      'machine learning engineering',
      'quantitative trading firms',
      'product design at startups',
      'climate tech in California',
      'early stage venture capital',
      'developer tools and infra',
    ];
    expect(joinFocus(filler).length).toBeLessThan(FOCUS_MAX_CHARS);
    expect(focusProblem('robotics and hardware in Boston', filler)).toBe('full');
  });
});

describe('the focus line', () => {
  it('splits and joins with commas, tidied', () => {
    expect(splitFocus('  data  science ,New York,, Stripe ')).toEqual(['data science', 'New York', 'Stripe']);
    expect(joinFocus(['data science', 'New York'])).toBe('data science, New York');
    expect(splitFocus(undefined)).toEqual([]);
  });

  it('cleanFocus keeps the good entries once and lists the bad ones', () => {
    const r = cleanFocus('data science, DATA SCIENCE, asdfgh, New York');
    expect(r.items).toEqual(['data science', 'New York']);
    expect(r.focus).toBe('data science, New York');
    expect(r.bad).toEqual([{ item: 'asdfgh', problem: 'garbage' }]);
  });

  it('never keeps more than the column holds', () => {
    const line = Array.from(
      { length: 30 },
      (_, i) => `field number ${String.fromCharCode(97 + (i % 26))}`,
    ).join(', ');
    expect(cleanFocus(line).focus.length).toBeLessThanOrEqual(FOCUS_MAX_CHARS);
  });
});

describe('the first focus from setup', () => {
  it('takes roles, a place and companies, most telling first, and nothing twice', () => {
    expect(
      focusFromProfile({
        roles: ['Software Engineer', 'Data Scientist', 'PM'],
        industries: ['Fintech'],
        locations: ['New York, NY'],
        companies: ['Stripe', 'Ramp', 'Plaid'],
        city: 'Boston',
        school: 'Columbia',
      }),
    ).toEqual(['Software Engineer', 'Data Scientist', 'Fintech', 'New York', 'Stripe']);
  });

  it('falls back to the major and the city when the goals say nothing', () => {
    expect(focusFromProfile({ majors: ['Economics'], city: 'Chicago' })).toEqual(['Economics', 'Chicago']);
    expect(focusFromProfile({})).toEqual([]);
    expect(focusFromProfile({ roles: ['Product Manager'], school: 'Columbia University' })).toEqual([
      'Product Manager',
      'Columbia University',
    ]);
  });
});
