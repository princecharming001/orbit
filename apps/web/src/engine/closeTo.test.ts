import type { Edge, Person } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { closeToIn, reachGraphFrom } from './graph';

const NOW = new Date('2026-12-01T15:00:00Z');

const person = (id: string, extra: Partial<Person> = {}): Person => ({
  id,
  userId: 'u',
  displayName: `${id} Lee`,
  firstName: id,
  lastName: 'Lee',
  nameNormalized: `${id} lee`,
  emails: [],
  relationshipType: 'unknown',
  strength: 0,
  interactionCount: 0,
  sources: ['manual'],
  isHuman: true,
  tags: [],
  createdAt: '',
  updatedAt: '',
  ...extra,
});

const edge = (a: string, b: string, type: Edge['type'], weight: number, evidence = {}): Edge => {
  const [x, y] = a < b ? [a, b] : [b, a];
  return { id: `${x}|${y}|${type}`, userId: 'u', personAId: x, personBId: y, type, weight, evidence };
};

/**
 * The Map's "Close to {target}" in the browser: the people the target knows best from the reach graph's own pairs,
 * whether or not the student knows them, past who the routes show, with the target's LinkedIn mutuals counted.
 */
describe('close to the target, from the reach graph', () => {
  const naomi = person('Naomi', { currentOrganizationRaw: 'Ramp' });
  // the student's strong tie, the route's connector
  const harris = person('Harris', { strength: 0.73 });
  // a colleague of hers the student has never met
  const priya = person('Priya');
  // a LinkedIn connection of the student's, connected to her according to LinkedIn only
  const lena = person('Lena', { linkedinConnectedOn: '2024-01-01' });
  // someone she emails, hidden by the student
  const hid = person('Hid', { hiddenAt: '2026-01-01T00:00:00Z' });
  const edges = [
    edge('Harris', 'Naomi', 'email_exchange', 0.9),
    edge('Priya', 'Naomi', 'co_tenure', 0.85, {
      orgName: 'Ramp',
      fromYear: 2021,
      toYear: 2023,
      overlapMonths: 24,
    }),
    edge('Hid', 'Naomi', 'email_exchange', 0.9),
  ];
  const { g } = reachGraphFrom([naomi, harris, priya, lena, hid], edges, NOW);

  it('lists who knows her best, leaves out the routes’ people, and counts a LinkedIn mutual', () => {
    const out = closeToIn(g, 'Naomi', { exclude: new Set(['Harris']), mutualIds: ['Lena'] });
    expect(out.map((e) => e.personId)).toEqual(['Priya', 'Lena']);
    expect(out[0]).toMatchObject({ reason: 'Worked with Naomi at Ramp, 2021 to 2023', youKnow: false });
    expect(out[1]).toMatchObject({ reason: 'Connected to Naomi on LinkedIn', youKnow: true, yourTie: 12 });
  });

  it('puts the connector first when nothing is left out, and never lists the target', () => {
    const out = closeToIn(g, 'Naomi');
    expect(out[0]).toMatchObject({ personId: 'Harris', youKnow: true, yourTie: 73 });
    expect(out.some((e) => e.personId === 'Naomi' || e.personId === 'Hid')).toBe(false);
  });
});
