/**
 * The same job asked for in the singular, the plural and any capitals is one ask, and a job with a word in front of it
 * ("machine learning engineer") is never more people than the job alone. Every person here is made up.
 */
import { describe, expect, it } from 'vitest';
import { buildFactsIndex } from '../search/companies';
import { buildPersonDoc } from '../search/doc';
import { lintSpec } from '../search/lint';
import { buildPlaceIndex } from '../search/places';
import { PLACES_DATA } from '../search/places.data';
import type { SearchContext } from '../search/predicates';
import { runSpec } from '../search/run';
import { buildSchoolIndex } from '../search/schools';
import type { RoleSpec } from '../search/spec';
import { isStudy, readQueryTitle, singularTitle, titleHasWords } from '../search/titles';

const schools = buildSchoolIndex([
  { name: 'University of California, Berkeley', aliases: ['UC Berkeley', 'Berkeley'], kind: 1 },
  { name: 'University of California, San Diego', aliases: ['UCSD'], kind: 1 },
]);
const places = buildPlaceIndex(PLACES_DATA);
const off = { connected: false };
const ctx: SearchContext = {
  facts: buildFactsIndex([]),
  places,
  schools,
  rel: () => undefined,
  channels: { email: off, meeting: off, text: off, linkedin: { connected: true } },
  mySchools: [],
  now: Date.parse('2026-12-31'),
};

/** id -> title and company, as an import fills them */
const PEOPLE: Record<string, [string, string]> = {
  pm: ['Product Manager', 'Tidegrove'],
  apm: ['Associate Product Manager', 'Lumenfold'],
  pmm: ['Product Marketing Manager', 'Tidegrove'],
  des: ['Product Designer', 'Pebblewise'],
  ux: ['UX Designer', 'Lumenfold'],
  desDept: ['Product Design', 'Saltmarsh'],
  pde: ['Product Design Engineer', 'Saltmarsh'],
  con: ['Consultant', 'Brightpan'],
  swe: ['Software Engineer', 'Coppermill'],
  sse: ['Senior Software Engineer', 'Coppermill'],
  sweIntern: ['Software Engineer Intern', 'Dunlark'],
  em: ['Engineering Manager', 'Dunlark'],
  mle: ['Machine Learning Engineer', 'Quillstone'],
  smle: ['Senior ML Engineer', 'Quillstone'],
  aie: ['AI Engineer', 'Quillstone'],
  mlr: ['Machine Learning Researcher', 'Quillstone'],
  ds: ['Data Scientist', 'Brightpan'],
  dsDept: ['Data Science', 'Brightpan'],
  dsIntern: ['Data Science Intern', 'Brightpan'],
  da: ['Data Analyst', 'Maplewick'],
  de: ['Data Engineer', 'Maplewick'],
  dct: ['Data Center Technician', 'Maplewick'],
  major: ['Data Science', 'UC Berkeley'],
  major2: ['Economics & Data Science', 'UC San Diego'],
  major3: ['Data Science Major', 'Northfield'],
  dsSchool: ['Data Scientist', 'UC Berkeley'],
  res: ['Undergraduate Researcher', 'Fernway Lab'],
  rs: ['Research Scientist', 'Fernway Lab'],
  prof: ['Professor of Biology', 'UC Berkeley'],
  ta: ['Teaching Assistant', 'UC Berkeley'],
  stu: ['Student', 'UC Berkeley'],
  rec: ['Recruiter', 'Coppermill'],
  sumAn: ['Summer Analyst', 'Harrowgate'],
  inv: ['Investor', 'Anfold'],
  angel: ['Angel Investor', 'Self'],
  cos: ['Chief of Staff', 'Tidegrove'],
  ceo: ['CEO', 'Pebblewise'],
  pres: ['President', 'Chess Club'],
  vp: ['VP of Marketing', 'Tidegrove'],
  mkt: ['Marketing Associate', 'Tidegrove'],
  law: ['Attorney', 'Harrowgate'],
  para: ['Paralegal', 'Harrowgate'],
  nurse: ['Nurse', 'Coppermill'],
  fnd: ['Co-Founder', 'Saltmarsh'],
  ae: ['Account Executive', 'Dunlark'],
};
const docs = Object.entries(PEOPLE).map(([id, [title, org]]) =>
  buildPersonDoc(
    {
      id,
      displayName: id,
      headline: `${title} @ ${org}`,
      currentTitle: title,
      currentOrganizationRaw: org,
      tags: [],
    },
    [],
    { isSchool: (t) => schools.lookup(t), places },
  ),
);

/** The roles as the chat's search tool hands them over, through lint and the engine. */
function run(...roles: string[]) {
  const { spec } = lintSpec({ ask: roles.join(', '), positions: [{ role: { families: roles as never } }] });
  const { rows } = runSpec(spec, docs, ctx);
  const ids = (b: string) =>
    rows
      .filter((r) => r.band === b)
      .map((r) => r.id)
      .sort();
  return { sure: ids('strong'), likely: ids('likely') };
}
const all = (...roles: string[]) => {
  const r = run(...roles);
  return [...r.sure, ...r.likely].sort();
};
const roleOf = (...roles: string[]): RoleSpec | undefined =>
  lintSpec({ ask: 'x', positions: [{ role: { families: roles as never } }] }).spec.positions?.[0]?.role;

describe('one person or several is the same ask', () => {
  it.each([
    ['product manager', 'product managers'],
    ['designer', 'designers'],
    ['product designer', 'product designers'],
    ['consultant', 'consultants'],
    ['intern', 'interns'],
    ['researcher', 'researchers'],
    ['data scientist', 'data scientists'],
    ['machine learning engineer', 'machine learning engineers'],
    ['ML engineer', 'ML engineers'],
    ['software engineer', 'software engineers'],
    ['senior engineer', 'senior engineers'],
    ['engineering manager', 'engineering managers'],
    ['SWE', 'SWEs'],
    ['PM', 'PMs'],
    ['recruiter', 'recruiters'],
    ['investor', 'investors'],
    ['angel investor', 'angel investors'],
    ['VC', 'VCs'],
    ['founder', 'founders'],
    ['co-founder', 'co-founders'],
    ['chief of staff', 'chiefs of staff'],
    ['CEO', 'CEOs'],
    ['VP', 'VPs'],
    ['lawyer', 'lawyers'],
    ['nurse', 'nurses'],
    ['professor', 'professors'],
    ['student', 'students'],
    ['marketer', 'marketers'],
    ['account executive', 'account executives'],
  ])('%s and %s', (one, many) => {
    const found = run(one);
    expect([...found.sure, ...found.likely].length).toBeGreaterThan(0);
    expect(run(many)).toEqual(found);
    expect(run(many.toUpperCase())).toEqual(found);
    expect(run(many.replace(/\b[a-z]/g, (c) => c.toUpperCase()))).toEqual(found);
  });

  it('only the word that names the people is made singular', () => {
    for (const [many, one] of [
      ['sales engineers', 'sales engineer'],
      ['heads of operations', 'head of operations'],
      ['secretaries', 'secretary'],
      ['coaches', 'coach'],
      ['data analytics', 'data analytics'],
      ['sales', 'sales'],
      ['business', 'business'],
    ] as const)
      expect(singularTitle(many)).toBe(one);
    // a field that ends in "s" still reads as the field
    expect(readQueryTitle('investments').families).toContain('investing');
    expect(readQueryTitle('human resources').families).toContain('people_recruiting');
  });
});

describe('a job with a word in front is narrower than the job', () => {
  it.each([
    ['machine learning engineers', 'engineers'],
    ['machine learning engineers', 'software engineers'],
    ['AI engineers', 'engineers'],
    ['data engineers', 'engineers'],
    ['senior engineers', 'engineers'],
    ['software engineering interns', 'engineers'],
    ['product designers', 'designers'],
    ['angel investors', 'investors'],
    ['research scientists', 'researchers'],
  ])('%s are some of the %s', (narrow, head) => {
    const some = all(narrow);
    const everyone = all(head);
    expect(some.length).toBeGreaterThan(0);
    expect(some.length).toBeLessThan(everyone.length);
    expect(everyone).toEqual(expect.arrayContaining(some));
  });

  it('machine learning engineers: the title, an AI engineer as a likely, no researcher and no other engineer', () => {
    expect(run('machine learning engineers')).toEqual({ sure: ['mle', 'smle'], likely: ['aie'] });
  });
  it('a level is kept, whatever stands between it and the job', () => {
    expect(run('senior engineers').sure).toEqual(['smle', 'sse']);
    expect(run('engineering managers').sure).toEqual(['em']);
    expect(run('software engineering interns').sure).toEqual(['sweIntern']);
  });
  it('a list of jobs is everyone in any of them, and one job in it brings in no others of its kind', () => {
    const both = all('software engineers', 'data scientists');
    expect(both).toEqual([...new Set([...all('software engineers'), ...all('data scientists')])].sort());
    expect(both).not.toContain('res');
    expect(all('data scientists', 'machine learning engineers')).toEqual(
      [...new Set([...all('data scientists'), ...all('machine learning engineers')])].sort(),
    );
  });
});

describe('a job by name is that job', () => {
  it('data scientists: the title and the department, analysts as likelies, no technician', () => {
    expect(run('data scientists')).toEqual({
      sure: ['ds', 'dsDept', 'dsIntern', 'dsSchool'],
      likely: ['da', 'de'],
    });
  });
  it('a data science major is a student, never a data scientist', () => {
    for (const id of ['major', 'major2', 'major3']) {
      expect(all('machine learning engineers')).not.toContain(id);
      expect(all('software engineers')).not.toContain(id);
    }
    expect(isStudy('Economics & Data Science', true)).toBe(true);
    expect(isStudy('Data Science', false)).toBe(false);
    expect(isStudy('Data Science Intern', true)).toBe(false);
  });
  it('the name of a whole kind of work reaches its spellings', () => {
    expect(run('product managers').sure).toEqual(['apm', 'pm']);
    expect(run('interns').sure).toEqual(['dsIntern', 'sumAn', 'sweIntern']);
    expect(all('researchers')).not.toContain('stu');
    expect(all('researchers')).not.toContain('ds');
  });
  it('a product designer may write the department, and a product design engineer is another job', () => {
    expect(run('product designers').sure).toEqual(['des', 'desDept']);
    expect(titleHasWords('Product Design Lead', 'product designer')).toBe(true);
    expect(titleHasWords('Product Design Engineer', 'product designer')).toBe(false);
  });
  it('professors are not teaching assistants, lawyers not paralegals, CEOs not club presidents', () => {
    expect(run('professors')).toEqual({ sure: ['prof'], likely: [] });
    expect(run('lawyers')).toEqual({ sure: ['law'], likely: [] });
    expect(run('CEOs')).toEqual({ sure: ['ceo'], likely: [] });
    expect(run('VPs')).toEqual({ sure: ['vp'], likely: [] });
  });
  it('lint keeps the job said, and names a family only for a whole kind of work', () => {
    expect(roleOf('product managers')).toEqual({ families: ['product'] });
    expect(roleOf('machine learning engineers')).toEqual({ titles: ['machine learning engineer'] });
    expect(roleOf('co-founders')).toEqual({ founder: true });
    expect(roleOf('senior engineers')).toEqual({ families: ['engineering'], seniority: ['senior'] });
  });
});
