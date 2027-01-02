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
  unsureLine,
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
    expect(ask?.reading).toBe('software engineers at Stripe');
    expect(ask?.empty).toBe('No software engineers at Stripe in your people yet');
  });

  it('reads a school and a company', () => {
    const ask = parseMapQuery('Cornell alumni at Figma');
    expect(ask?.spec.schools?.[0]?.names).toEqual(['Cornell University']);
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
      'designers at Acme Robotics',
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
    expect(parseMapQuery('recruiter')?.reading).toBe('recruiters');
    const said = (q: string) => readingOf(parseMapQuery(q)!.spec);
    // levels with no job beside them are said as those levels
    expect(
      readingOf({
        ask: 'x',
        positions: [{ role: { seniority: ['director_head', 'vp'] }, company: { names: ['Corvant'] } }],
      }),
    ).toBe('directors or VPs at Corvant');
    expect(readingOf({ ask: 'x', positions: [{ role: { titles: ['HR leader'] } }] })).toBe('HR leaders');
    expect(said('data scientists at Stripe')).toBe('data scientists at Stripe');
    expect(said('engineers and data scientists at Stripe')).toBe('data scientists or engineers at Stripe');
    expect(said('engineering managers at Stripe')).toBe('engineering managers at Stripe');
    expect(said('founders and engineers at Stripe')).toBe('founders or engineers at Stripe');
    expect(parseMapQuery('pm at meta in sf')?.reading).toBe('PMs at Meta in SF');
    expect(parseMapQuery('alumni at Figma')?.reading).toBe('alumni of your school at Figma');
    expect(parseMapQuery('everyone at Stripe')?.reading).toBe('people at Stripe');
  });
});

describe('parseMapQuery: a description by school', () => {
  it('reads "math majors at berkeley" as a field at a school, not a company or a name', () => {
    const ask = parseMapQuery('math majors at berkeley');
    expect(ask?.spec.schools).toEqual([{ names: ['University of California, Berkeley'], fields: ['math'] }]);
    expect(ask?.spec.positions).toBeUndefined();
    expect(ask?.spec.keywords).toBeUndefined();
    expect(ask?.reading).toBe('Berkeley math majors');
    expect(ask?.empty).toBe('No Berkeley math majors in your people yet');
    expect(ask?.school).toBe('Berkeley');
  });

  it('reads alumni of a named school at a company as that school, not the student own', () => {
    const ask = parseMapQuery('berkeley alums at google');
    expect(ask?.spec.schools?.[0]?.names).toEqual(['University of California, Berkeley']);
    expect(ask?.spec.positions?.[0]?.company?.names).toEqual(['Google']);
    expect(ask?.spec.relationship?.alumOfMySchool).toBeUndefined();
    expect(ask?.reading).toBe('Berkeley alumni at Google');
  });

  it('reads a field and a year with no school, and a school alone', () => {
    const cs = parseMapQuery('cs grads 2025');
    expect(cs?.spec.schools).toEqual([{ names: [], fields: ['cs'], gradFrom: 2025, gradTo: 2025 }]);
    expect(cs?.reading).toBe('CS grads, class of 2025');
    expect(parseMapQuery('cs')?.reading).toBe('CS majors');
    expect(parseMapQuery('stanford')?.reading).toBe('Stanford alumni');
  });

  it('reads the role in a school description with the rules reader', () => {
    const ask = parseMapQuery('berkeley cs grads who are engineers at stripe');
    expect(ask?.spec.schools?.[0]?.fields).toEqual(['cs']);
    expect(ask?.spec.positions?.[0]?.role?.families).toContain('engineering');
    expect(ask?.spec.positions?.[0]?.company?.names).toEqual(['Stripe']);
  });

  it('uses the full school list when it has it', () => {
    const schools = { lookup: (t: string) => (t === 'lehigh' ? 'Lehigh University' : undefined) };
    expect(parseMapQuery('econ majors at lehigh', [], { schools })?.spec.schools?.[0]).toEqual({
      names: ['Lehigh University'],
      fields: ['econ'],
    });
  });

  it('still leaves names to the name search', () => {
    for (const q of ['Matthew Kwong', 'Ellen B', 'Stripe Smith', 'Brown'])
      expect(parseMapQuery(q), q).toBeUndefined();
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

  it('lists the people at one level of a company', async () => {
    const ask = parseMapQuery('managers at Ramp')!;
    expect(ask.reading).toBe('managers at Ramp');
    expect((await findMapPeople(USER, ask)).ids).toEqual(['m1']);
  });

  it('keeps the level said before a job', async () => {
    const ask = parseMapQuery('senior engineers at Stripe')!;
    expect(ask.reading).toBe('senior engineers at Stripe');
    expect((await findMapPeople(USER, ask)).ids).toEqual(['e2']);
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

  it('"math majors at berkeley" lists the Berkeley math majors from every school record, best first', async () => {
    await db.people.bulkPut([
      person('s1', 'Ada Math', 'Quant', 'Jane Street'),
      person('s2', 'Ben Math', 'Student', 'UC Berkeley', { headline: 'Math @ UC Berkeley' }),
      person('s3', 'Cy Econ', 'Analyst', 'Evercore'),
      person('s4', 'Dee Stanford', 'Engineer', 'Notion'),
      person('s5', 'Eve Unknown', 'Student', 'UC Berkeley', { headline: 'Student at UC Berkeley' }),
    ]);
    const aff = (id: string, personId: string, school: string, field?: string) => ({
      id,
      userId: USER.id,
      personId,
      kind: 'education' as const,
      nameRaw: school,
      field,
      isCurrent: false,
      source: 'linkedin_profile' as const,
    });
    await db.affiliations.bulkPut([
      aff('af1', 's1', 'University of California, Berkeley', 'Applied Mathematics'),
      aff('af3', 's3', 'UC Berkeley', 'Economics'),
      aff('af4', 's4', 'Stanford University', 'Mathematics'),
    ]);
    const found = await findMapPeople(USER, parseMapQuery('math majors at berkeley')!);
    expect([...found.ids].sort()).toEqual(['s1', 's2']);
    // went to Berkeley, major not on file: counted apart, never a match
    expect(found.unsure).toEqual(['s5']);
    expect(found.missing).toBe('major');
    expect(unsureLine(found.unsure!.length, 'Berkeley', found.missing)).toBe(
      '1 person went to Berkeley, but their major is not on file.',
    );
    expect(unsureLine(4, undefined, 'major and class year')).toBe(
      '4 people have a school on file, but not their major and class year.',
    );
  });

  it('a word no one says about themselves narrows to no one, not to everyone at the company', async () => {
    expect((await findMapPeople(USER, parseMapQuery('engineer at Stripe')!)).ids.length).toBeGreaterThan(0);
    expect((await findMapPeople(USER, parseMapQuery('people at Stripe')!)).ids.length).toBeGreaterThan(0);
    expect((await findMapPeople(USER, parseMapQuery('astronaut at Stripe')!)).ids).toEqual([]);
  });
});
