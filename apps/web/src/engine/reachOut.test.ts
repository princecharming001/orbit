/**
 * NU-14: the Home brief's "Reach out to ..." and Discover's cards for people already in Orbit name the same people in the
 * same order, by one rank and one set of rules (engine/reachOut.ts).
 */
import 'fake-indexeddb/auto';
import type { Person, Recommendation, User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { discoverView } from './discoverFeed';
import { morningDeck } from './morning';
import { reachOutCandidates, reachOutRank, reachOutWorthIt } from './reachOut';

const NOW = new Date('2026-10-06T15:00:00.000Z');
const AT = NOW.toISOString();
const user: User = {
  id: 'u1',
  email: 'ravi.jain@umich.edu',
  fullName: 'Ravi Jain',
  firstName: 'Ravi',
  lastName: 'Jain',
  school: 'University of Michigan',
  majors: ['Computer Science'],
  timezone: 'America/Detroit',
  onboardingStep: 11,
  onboardingCompletedAt: '2026-09-01T00:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
};

const person = (id: string, name: string, over: Partial<Person> = {}): Person =>
  ({
    id,
    userId: user.id,
    displayName: name,
    firstName: name.split(' ')[0],
    lastName: name.split(' ')[1] ?? '',
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0.1,
    interactionCount: 0,
    sources: ['linkedin_csv'],
    isHuman: true,
    tags: [],
    currentTitle: 'Software Engineer',
    currentOrganizationRaw: 'Stripe',
    createdAt: AT,
    updatedAt: AT,
    ...over,
  }) as Person;

const rec = (id: string, personId: string, over: Partial<Recommendation> = {}): Recommendation =>
  ({
    id,
    userId: user.id,
    personId,
    score: 0.5,
    fitScore: 0.6,
    reachScore: 0.5,
    responsePrior: 0.4,
    reasons: [],
    status: 'new',
    batchDate: AT,
    ...over,
  }) as Recommendation;

describe('reachOutCandidates', () => {
  const people = new Map([
    ['a', person('a', 'Ana Weber')],
    ['b', person('b', 'Ben Okafor')],
    ['c', person('c', 'Cleo Novak')],
    ['hidden', person('hidden', 'Hana Shah', { hiddenAt: AT })],
    ['dnc', person('dnc', 'Dev Patel', { doNotContact: true })],
    ['junk', person('junk', 'LinkedIn Member')],
    ['blank', person('blank', 'Eli Haddad', { currentTitle: undefined, currentOrganizationRaw: undefined })],
    ['busy', person('busy', 'Fay Kim')],
  ]);

  it('ranks by Match, then Reply odds, then Reach, whatever score was stored', () => {
    const strong = rec('r1', 'a', { fitScore: 0.9, reachScore: 0.5, responsePrior: 0.5, score: 0.01 });
    const middling = rec('r2', 'b', { fitScore: 0.5, reachScore: 0.5, responsePrior: 0.5, score: 0.99 });
    const long = rec('r3', 'c', { fitScore: 0.5, reachScore: 0.5, responsePrior: 0.2, score: 0.5 });
    const out = reachOutCandidates([long, middling, strong], people, new Set());
    expect(out.map((c) => c.rec.id)).toEqual(['r1', 'r2', 'r3']);
    expect(out[0]!.rank).toBe(reachOutRank(strong, people.get('a')!));
  });

  it('leaves out someone hidden, do-not-contact, not named, with no work, or already in a chat', () => {
    const recs = ['a', 'hidden', 'dnc', 'junk', 'blank', 'busy', 'nobody'].map((id) => rec(`r-${id}`, id));
    const out = reachOutCandidates(recs, people, new Set(['busy']));
    expect(out.map((c) => c.person.id)).toEqual(['a']);
  });

  it('drops the hopeless below the floors, but never someone the student saved', () => {
    const weakMatch = rec('weak', 'a', { fitScore: 0.1 });
    const hopeless = rec('hopeless', 'b', { fitScore: 0.3, reachScore: 0.05, responsePrior: 0.03 });
    const saved = rec('saved', 'c', { fitScore: 0.1, status: 'saved' });
    const out = reachOutCandidates([weakMatch, hopeless, saved], people, new Set());
    expect(out.map((c) => c.rec.id)).toEqual(['saved']);
  });

  it('ties keep one order from load to load', () => {
    const recs = ['r3', 'r1', 'r2'].map((id, i) => rec(id, ['a', 'b', 'c'][i]!));
    expect(reachOutCandidates(recs, people, new Set()).map((c) => c.rec.id)).toEqual(['r1', 'r2', 'r3']);
  });
});

describe('reachOutWorthIt', () => {
  const goal = [{ kind: 'target_company', text: 'Works at Stripe', anchor: 'goal' }] as never;
  const nothing = [] as never;
  it('needs a reason tied to the goals', () => {
    expect(reachOutWorthIt({ rec: rec('r', 'a') }, goal, false)).toBe(true);
    expect(reachOutWorthIt({ rec: rec('r', 'a') }, nothing, false)).toBe(false);
  });
  it('never someone the student wrote to who has not answered, saved or not', () => {
    expect(reachOutWorthIt({ rec: rec('r', 'a') }, goal, true)).toBe(false);
    expect(reachOutWorthIt({ rec: rec('r', 'a', { status: 'saved' }) }, goal, true)).toBe(false);
  });
  it('a saved person needs no more reason than the save', () => {
    expect(reachOutWorthIt({ rec: rec('r', 'a', { status: 'saved' }) }, nothing, false)).toBe(true);
  });
});

describe('Home and Discover name the same people in the same order (NU-14)', () => {
  beforeEach(async () => {
    await wipeDatabase();
    await db.users.put(user);
    await db.goals.put({
      userId: user.id,
      cycleLabel: 'Summer 2027',
      targetRoles: ['Software Engineering Intern'],
      targetFunctions: ['swe'],
      targetIndustries: [],
      targetLocations: ['New York'],
      ambition: 2,
    });
    await db.targetCompanies.put({
      id: 'tc1',
      userId: user.id,
      nameRaw: 'Stripe',
      priority: 1,
      status: 'researching',
    } as never);
    await db.people.bulkPut([
      person('p1', 'Maya Haddad'),
      person('p2', 'Omar Novak'),
      person('p3', 'Lena Weber'),
      person('p4', 'Caleb Shah'),
      person('p5', 'Priya Okafor'),
    ]);
    // the stored score runs the other way round from the rank: the page must not trust it
    await db.recommendations.bulkPut([
      rec('r1', 'p1', { fitScore: 0.5, score: 0.9 }),
      rec('r2', 'p2', { fitScore: 0.8, score: 0.8 }),
      rec('r3', 'p3', { fitScore: 0.7, score: 0.7 }),
      rec('r4', 'p4', { fitScore: 0.9, score: 0.6 }),
      // in a chat already: the board has her, neither list does
      rec('r5', 'p5', { fitScore: 0.95, score: 0.5 }),
    ]);
    await db.chats.put({
      id: 'c5',
      userId: user.id,
      personId: 'p5',
      stage: 'identified',
      stageEnteredAt: AT,
      source: 'manual',
      goalTags: [],
      bumpCount: 0,
      priority: 2,
      createdAt: AT,
      updatedAt: AT,
    });
  });

  it('the Home brief lists the people Discover lists, best first', async () => {
    const discover = (await discoverView(user, NOW)).network
      .filter((c) => c.rec.status === 'new')
      .map((c) => c.person.id);
    expect(discover.length).toBeGreaterThan(2);
    expect(discover).not.toContain('p5');
    const deck = await morningDeck(user, NOW);
    const home = deck.moves.filter((m) => m.kind === 'reach_out').map((m) => m.personId);
    expect(home.length).toBeGreaterThan(2);
    // Home shows at most its few lines; they are Discover's first people, in Discover's order
    expect(home).toEqual(discover.slice(0, home.length));
    // and that order is the rank, not the stored score
    expect(home[0]).toBe('p4');
  });
});
