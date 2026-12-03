import type { Organization, Person } from '@orbit/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import {
  didYouMean,
  editDistance,
  findMapPeople,
  looksLikeCompany,
  missKind,
  parseMapQuery,
  readingOf,
} from './mapSearch';

const USER = { id: 'u_map_search', school: 'Cornell University' };
const at = '2026-11-20T12:00:00.000Z';

function person(id: string, name: string, title: string, org: string, extra: Partial<Person> = {}): Person {
  const [first, ...rest] = name.split(' ');
  return {
    id,
    userId: USER.id,
    displayName: name,
    firstName: first,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0.5,
    interactionCount: 0,
    sources: ['linkedin'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
    headline: `${title} at ${org}`,
    currentTitle: title,
    currentOrganizationRaw: org,
    ...extra,
  } as unknown as Person;
}

describe('parseMapQuery', () => {
  it('reads a role at a company', () => {
    const ask = parseMapQuery('software engineer at Stripe');
    expect(ask?.spec.positions?.[0]?.role?.families).toContain('engineering');
    expect(ask?.spec.positions?.[0]?.company?.names).toEqual(['Stripe']);
    expect(ask?.reading).toBe('engineering at Stripe');
  });

  it('reads a school and a company', () => {
    const ask = parseMapQuery('Cornell alumni at Figma');
    expect(ask?.spec.schools?.[0]?.names).toEqual(['Cornell']);
    expect(ask?.spec.positions?.[0]?.company?.names).toEqual(['Figma']);
    expect(ask?.reading).toContain('Cornell alumni');
  });

  it('reads "alumni at Figma" as alumni of the student own school', () => {
    const ask = parseMapQuery('alumni at Figma');
    expect(ask?.spec.relationship?.alumOfMySchool).toBe(true);
    expect(ask?.spec.positions?.[0]?.company?.names).toEqual(['Figma']);
  });

  it('reads bare role words', () => {
    expect(parseMapQuery('product manager')?.spec.positions?.[0]?.role?.families).toEqual(['product']);
    expect(parseMapQuery('recruiter')?.spec.positions?.[0]?.role?.families).toEqual(['people_recruiting']);
    expect(parseMapQuery('PMs')?.spec.positions?.[0]?.role?.families).toEqual(['product']);
  });

  it('finds a company named without "at", from the student own companies or well-known ones', () => {
    expect(parseMapQuery('Stripe engineers')?.spec.positions?.[0]?.company?.names).toEqual(['Stripe']);
    expect(parseMapQuery('Acme Robotics designers', ['Acme Robotics'])?.reading).toBe(
      'design at Acme Robotics',
    );
  });

  it('a word it does not know before "at" must be said by the people, not dropped', () => {
    const ask = parseMapQuery('astronaut at Stripe');
    expect(ask?.reading).toBe('astronaut at Stripe');
    expect(ask?.spec.keywords).toEqual({ terms: ['"astronaut"'], need: 'must' });
    // filler words and known roles add nothing
    expect(parseMapQuery('people at Stripe')?.spec.keywords).toBeUndefined();
    expect(parseMapQuery('who works at Stripe')?.spec.keywords).toBeUndefined();
    expect(parseMapQuery('engineer at Stripe')?.spec.keywords).toBeUndefined();
  });

  it('leaves names, companies and links to the name search', () => {
    for (const q of [
      'Zara Fischer',
      'Priya',
      'Stripe',
      'Airbnb',
      'ab',
      'https://boards.greenhouse.io/x/jobs/1',
    ])
      expect(parseMapQuery(q), q).toBeUndefined();
  });

  it('says how it read a search', () => {
    expect(readingOf(parseMapQuery('founders at Google')!.spec)).toBe('founders at Google');
    expect(parseMapQuery('Cornell alumni at Figma')?.reading).toBe('Cornell alumni at Figma');
    expect(parseMapQuery('recruiter')?.reading).toBe('recruiting');
    expect(parseMapQuery('everyone at Stripe')?.reading).toBe('people at Stripe');
  });
});

describe('editDistance', () => {
  it('counts a swap of neighbours as one change', () => {
    expect(editDistance('stripe', 'stirpe')).toBe(1);
    expect(editDistance('zra fischer', 'zara fischer')).toBe(1);
    expect(editDistance('maya cheng', 'maya chen')).toBe(1);
    expect(editDistance('abc', 'xyz', 1)).toBeGreaterThan(1);
  });
});

describe('didYouMean', () => {
  const people = [
    person('p1', 'Zara Fischer', 'Engineer', 'Figma', { strength: 0.9 }),
    person('p2', 'Maya Chen', 'Engineer', 'Stripe'),
    person('p3', 'Priya Hassan', 'PM', 'Stripe'),
    person('p4', 'Priya Ahmed', 'PM', 'Ramp'),
  ];
  const orgs = [{ id: 'o1', name: 'Stripe', nameNormalized: 'stripe' }] as Organization[];

  it('suggests the person one or two letters away', () => {
    expect(didYouMean('Zra Fischer', people, orgs).map((g) => g.label)).toEqual(['Zara Fischer']);
    expect(didYouMean('Zara Fisher', people, orgs).map((g) => g.label)).toEqual(['Zara Fischer']);
    expect(didYouMean('Maya Cheng', people, orgs).map((g) => g.label)).toEqual(['Maya Chen']);
  });

  it('suggests a company', () => {
    expect(didYouMean('Stirpe', people, orgs)).toEqual([{ kind: 'company', id: 'o1', label: 'Stripe' }]);
  });

  it('compares one word with each word of a name', () => {
    expect(didYouMean('Fischr', people, orgs).map((g) => g.label)).toEqual(['Zara Fischer']);
  });

  it('says nothing for something that is no misspelling, or too short to guess', () => {
    expect(didYouMean('Zzyzx Nobody', people, orgs)).toEqual([]);
    expect(didYouMean('Zar', people, orgs)).toEqual([]);
    // an exact name is not a misspelling of itself
    expect(didYouMean('Maya Chen', people, orgs)).toEqual([]);
  });

  it('leaves out people with no real name', () => {
    const odd = [person('p9', 'jdoe92', 'Engineer', 'Stripe')];
    expect(didYouMean('jdoe93', odd, orgs)).toEqual([]);
  });
});

describe('missKind', () => {
  it('reads one word, a known company and a company-like name as a company', () => {
    expect(missKind('Airbnb')).toBe('company');
    expect(missKind('Two Sigma')).toBe('company');
    expect(missKind('Zzqx Corp')).toBe('company');
    expect(looksLikeCompany('Acme Labs')).toBe(true);
  });

  it('reads two or three words that look like a name as a person', () => {
    expect(missKind('Peter Thiel')).toBe('person');
    expect(missKind('Zzyzx Nobody')).toBe('person');
    expect(missKind('Mary Ann Smith')).toBe('person');
  });
});

describe('findMapPeople', () => {
  beforeAll(async () => {
    await wipeDatabase();
    await db.people.bulkPut([
      person('e1', 'Ana Engineer', 'Software Engineer', 'Stripe', { strength: 0.8 }),
      person('e2', 'Bo Builder', 'Senior Software Engineer', 'Stripe', { strength: 0.2 }),
      person('d1', 'Cy Designer', 'Product Designer', 'Stripe'),
      person('e3', 'Di Dev', 'Software Engineer', 'Figma'),
      person('r1', 'Rae Recruiter', 'Technical Recruiter', 'Figma'),
      person('m1', 'Max Manager', 'Product Manager', 'Ramp'),
    ]);
  });

  it('lists the engineers at Stripe, and only them', async () => {
    const found = await findMapPeople(USER, parseMapQuery('software engineer at Stripe')!);
    expect([...found.ids].sort()).toEqual(['e1', 'e2']);
  });

  it('lists everyone in a kind of work with no company', async () => {
    const found = await findMapPeople(USER, parseMapQuery('recruiter')!);
    expect(found.ids).toEqual(['r1']);
    const pms = await findMapPeople(USER, parseMapQuery('product manager')!);
    // the engine files a product designer under product too; the manager is first
    expect(pms.ids[0]).toBe('m1');
    expect(pms.ids).not.toContain('r1');
  });

  it('lists people at a company named without "at"', async () => {
    const found = await findMapPeople(USER, parseMapQuery('Figma engineers', ['Figma'])!);
    expect(found.ids).toEqual(['e3']);
  });

  it('lists only people the map draws', async () => {
    const found = await findMapPeople(USER, parseMapQuery('software engineer at Stripe')!, new Set(['e2']));
    expect(found.ids).toEqual(['e2']);
  });

  it('lists no one when no one matches', async () => {
    const found = await findMapPeople(USER, parseMapQuery('founders at Airbnb')!);
    expect(found.ids).toEqual([]);
  });

  it('a word no one says about themselves narrows to no one, not to everyone at the company', async () => {
    expect((await findMapPeople(USER, parseMapQuery('engineer at Stripe')!)).ids.length).toBeGreaterThan(0);
    expect((await findMapPeople(USER, parseMapQuery('people at Stripe')!)).ids.length).toBeGreaterThan(0);
    expect((await findMapPeople(USER, parseMapQuery('astronaut at Stripe')!)).ids).toEqual([]);
  });
});
