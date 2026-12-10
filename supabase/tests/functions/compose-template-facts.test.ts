/**
 * The facts the server's template fallback writes from (compose.ts templateMessage): who the student is, with their
 * year, and what they are going for, short enough to read inside a sentence (docs/research/linkedin-messages.md).
 */
import { describe, expect, it } from 'vitest';
import { aimPhrase, studentAbout } from '../../functions/_shared/compose/compose.ts';
import type { UserRow } from '../../functions/_shared/compose/context.ts';

const NOW = new Date('2026-12-09T15:00:00Z');
const user = (over: Partial<UserRow> = {}): UserRow => ({
  id: 'u1',
  email: 'alex@example.com',
  full_name: 'Alex Rivera',
  first_name: 'Alex',
  last_name: 'Rivera',
  school: 'University of California, Berkeley',
  grad_year: 2029,
  degree: 'BA',
  majors: ['Economics'],
  current_title: null,
  current_org: null,
  current_city: null,
  timezone: 'America/Los_Angeles',
  autonomy_level: 0,
  settings: {},
  ...over,
});

describe('studentAbout', () => {
  it('says the year, the short school and the major while they are in school', () => {
    expect(studentAbout(user(), false, NOW)).toBe('a sophomore at Berkeley studying Economics');
  });

  it('says their role once they have graduated', () => {
    expect(
      studentAbout(user({ grad_year: 2024, current_title: 'Analyst', current_org: 'Ramp' }), false, NOW),
    ).toBe('Analyst at Ramp');
  });

  it('leaves the school out when the student asked never to mention it', () => {
    expect(studentAbout(user({ current_title: null }), true, NOW)).toBeUndefined();
  });
});

describe('aimPhrase', () => {
  it('takes the first clause of their own answer', () => {
    expect(aimPhrase("Product roles at fintech startups. I grew up helping run my family's store.")).toBe(
      'product roles at fintech startups',
    );
    expect(aimPhrase("I'm trying to get into consulting")).toBe('consulting');
  });

  it('keeps a name or an acronym as it is', () => {
    expect(aimPhrase('PM roles')).toBe('PM roles');
    expect(aimPhrase('Google')).toBe('Google');
  });

  it('gives nothing for an answer too long to read inside a sentence', () => {
    expect(
      aimPhrase('Something in the intersection of climate tech, policy and finance at scale'),
    ).toBeUndefined();
    expect(aimPhrase(undefined)).toBeUndefined();
  });
});
