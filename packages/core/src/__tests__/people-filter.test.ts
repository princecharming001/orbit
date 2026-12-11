import { describe, expect, it } from 'vitest';
import { buildFactsIndex } from '../search/companies';
import { buildPersonDoc, type DocPerson } from '../search/doc';
import { lintSpec } from '../search/lint';
import { readPeopleQuery, schoolSpecOf } from '../search/peopleQuery';
import type { SearchContext } from '../search/predicates';
import { runSpec } from '../search/run';
import { buildSchoolIndex } from '../search/schools';
import type { Affiliation } from '../types';

const UCB = 'University of California, Berkeley';
const schools = buildSchoolIndex([
  { name: UCB, aliases: ['Cal', 'UC Berkeley', 'Berkeley'], kind: 1, domain: 'berkeley.edu' },
  { name: 'Stanford University', aliases: [], kind: 1, domain: 'stanford.edu' },
]);
const ctx: SearchContext = {
  facts: buildFactsIndex([]),
  schools,
  rel: () => undefined,
  channels: {
    email: { connected: true },
    meeting: { connected: true },
    text: { connected: false },
    linkedin: { connected: false },
  },
  mySchools: [UCB],
  now: Date.parse('2026-12-01'),
};

let n = 0;
const edu = (school: string, field?: string, end?: string, degree?: string): Affiliation =>
  ({
    id: `a${++n}`,
    userId: 'u',
    personId: '',
    kind: 'education',
    nameRaw: school,
    field,
    degree,
    endDate: end,
    isCurrent: false,
    source: 'linkedin_profile',
  }) as Affiliation;
const job = (org: string, title: string): Affiliation =>
  ({
    id: `a${++n}`,
    userId: 'u',
    personId: '',
    kind: 'employment',
    nameRaw: org,
    title,
    isCurrent: true,
    source: 'linkedin_profile',
  }) as Affiliation;
const doc = (name: string, over: Partial<DocPerson>, affs: Affiliation[] = []) =>
  buildPersonDoc({ id: name, displayName: name, tags: [], ...over }, affs, {
    isSchool: (t) => schools.lookup(t),
  });

const people = [
  // the major on their LinkedIn education
  doc('Ada', { headline: 'Quant at Jane Street' }, [
    edu('UC Berkeley', 'Applied Mathematics', '2025-05', 'BA'),
  ]),
  // said in their headline
  doc('Ben', { headline: 'Math @ UC Berkeley' }),
  // Berkeley, another major
  doc('Cy', { headline: 'Analyst' }, [edu('University of California, Berkeley', 'Economics', '2024-05')]),
  // math, another school
  doc('Dee', {}, [edu('Stanford University', 'Mathematics', '2023-06')]),
  // Berkeley, no major on file
  doc('Eve', { headline: 'Student at UC Berkeley' }),
  // worked at Berkeley, studied elsewhere
  doc('Fay', {}, [job('UC Berkeley', 'Research Assistant'), edu('Stanford University', 'Mathematics')]),
  // the match is their second school, not their first
  doc('Gus', {}, [
    edu('Stanford University', 'Computer Science', '2026-06', 'MS'),
    edu('UC Berkeley', 'Mathematics and Computer Science', '2024-05', 'BS'),
  ]),
  // read from their LinkedIn profile by the server: the major is on the profile's education, not in Orbit's records
  buildPersonDoc(
    { id: 'Ivy', displayName: 'Ivy', tags: [], headline: 'Incoming SWE @ Stripe' },
    [],
    { isSchool: (t) => schools.lookup(t) },
    [],
    undefined,
    {
      experience: [{ title: 'Intern', company: 'Stripe', current: true }],
      education: [{ school: 'UC Berkeley', degree: 'BA', field: 'Mathematics', end: '2027-05' }],
    },
  ),
  // CS, class of 2025, no Berkeley
  doc('Hal', {}, [edu('Stanford University', 'Computer Science', '2025-06', 'BS')]),
];

function search(q: string) {
  const read = readPeopleQuery(q, { schools });
  const school = schoolSpecOf(read, 2026);
  const linted = lintSpec({ ask: q, ...(school ? { schools: [school] } : {}) }, { router: true });
  expect(linted.error).toBeUndefined();
  const r = runSpec(linted.spec, people, ctx);
  const band = (id: string) => r.rows.find((x) => x.id === id)?.band ?? 'hidden';
  return { rows: r.rows, band };
}

describe('filtering the student own people by a description', () => {
  it('"math majors at berkeley" matches every school record and headline, and only those', () => {
    const { rows, band } = search('math majors at berkeley');
    expect(band('Ada')).toBe('strong');
    expect(band('Ben')).toBe('strong');
    expect(band('Gus')).toBe('strong');
    expect(band('Ivy')).toBe('strong');
    // another major, another school, or Berkeley only as an employer: not a match
    expect(band('Cy')).toBe('hidden');
    expect(band('Dee')).toBe('hidden');
    expect(band('Fay')).toBe('hidden');
    // went to Berkeley, major not on file: never listed as a match, kept apart
    expect(band('Eve')).toBe('unchecked');
    expect(rows.find((r) => r.id === 'Eve')?.partial).toBe(true);
    // the sure matches come first
    expect(
      rows
        .slice(0, 4)
        .map((r) => r.id)
        .sort(),
    ).toEqual(['Ada', 'Ben', 'Gus', 'Ivy']);
  });

  it('a field with no school looks at any school', () => {
    const { band } = search('cs grads 2025');
    expect(band('Hal')).toBe('strong');
    // CS, but another year
    expect(band('Gus')).toBe('hidden');
    expect(band('Ada')).toBe('hidden');
  });

  it('a school alone lists everyone who went there', () => {
    const { band } = search('berkeley');
    for (const id of ['Ada', 'Ben', 'Cy', 'Eve', 'Gus', 'Ivy']) expect(band(id), id).toBe('strong');
    expect(band('Dee')).toBe('hidden');
  });

  it('a class year reads the profile education too', () => {
    const { band } = search('berkeley class of 2027');
    expect(band('Ivy')).toBe('strong');
    expect(band('Ada')).toBe('hidden');
  });

  it('a degree narrows to it', () => {
    const { band } = search('stanford masters in cs');
    expect(band('Gus')).toBe('strong');
    expect(band('Hal')).toBe('hidden');
  });
});
