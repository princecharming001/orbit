/**
 * A field of study is never a job: someone whose only tie to the job asked for is their major is no match, whatever the
 * major; a job they hold still counts. And a software engineer is not an engineer of another branch. Every person here
 * is made up.
 */
import { describe, expect, it } from 'vitest';
import { buildFactsIndex } from '../search/companies';
import { buildPersonDoc } from '../search/doc';
import { lintSpec } from '../search/lint';
import type { SearchContext } from '../search/predicates';
import { runSpec } from '../search/run';
import { buildSchoolIndex } from '../search/schools';
import { isOtherEngineering, isStudy } from '../search/titles';

const schools = buildSchoolIndex([
  { name: 'University of California, San Diego', aliases: ['UCSD'], kind: 1, domain: 'ucsd.edu' },
  { name: 'Purdue University', aliases: ['Purdue'], kind: 1, domain: 'purdue.edu' },
]);
const off = { connected: false };
const ctx: SearchContext = {
  facts: buildFactsIndex([]),
  schools,
  rel: () => undefined,
  channels: { email: off, meeting: off, text: off, linkedin: { connected: true } },
  mySchools: [],
  now: Date.parse('2026-12-31'),
};

/** id -> title, place, and the rest of their headline */
const PEOPLE: Record<string, [string, string?, string?]> = {
  mech: ['Mechanical Engineering', 'UC San Diego'],
  civil: ['Civil Engineering Student', 'Purdue ’29'],
  chem: ['B.S. in Chemical Engineering', 'UCSD'],
  biomed: ['Biomedical Engineering major'],
  elec: ['Electrical Engineering', 'University of Larkfield'],
  sys: ['Systems Engineering & Design', 'UCSD 2027'],
  meng: ['Mechanical Engineering M.Eng. Student', 'Purdue'],
  cs: ['Computer Science', 'UC San Diego'],
  csMath: ['CS + Math', 'Purdue'],
  sweMajor: ['Software Engineering', 'Purdue'],
  ce: ['Computer Engineering', 'UCSD'],
  sweStudent: ['SWE Student', 'UCSD'],
  ds: ['Data Science', 'UCSD'],
  dsLong: ['Data Science + Applied Math', 'UCSD || Chess'],
  design: ['Design & HCI', 'UC San Diego'],
  phd: ['PhD Researcher', 'UCSD'],
  phdCand: ['PhD Candidate, Machine Learning', 'UCSD'],
  research: ['Undergraduate Research', 'UCSD'],
  swe: ['Software Engineer', 'Coppermill'],
  sweDept: ['Software Engineering', 'Coppermill'],
  mechJob: ['Mechanical Engineer', 'Tidegrove'],
  chemJob: ['Chemical Process Engineer', 'Tidegrove'],
  bothJob: ['Mechanical Engineer / Software Engineer', 'Dunlark'],
  mechIntern: ['Mechanical Engineering', 'Purdue', 'Software Engineer Intern @ Dunlark'],
  csJob: ['Computer Science', 'UC San Diego', 'Software Engineer @ Coppermill'],
  dsJob: ['Data Scientist', 'UCSD'],
};
const docs = Object.entries(PEOPLE).map(([id, [title, org, rest]]) =>
  buildPersonDoc(
    {
      id,
      displayName: id,
      headline: [`${title}${org ? ` @ ${org}` : ''}`, rest].filter(Boolean).join(' | '),
      currentTitle: title,
      currentOrganizationRaw: org,
      tags: [],
    },
    [],
    { isSchool: (t) => schools.lookup(t) },
  ),
);

function run(...roles: string[]) {
  const { spec } = lintSpec({ ask: roles.join(', '), positions: [{ role: { families: roles as never } }] });
  const { rows } = runSpec(spec, docs, ctx);
  const of = (b: string) => rows.filter((r) => r.band === b);
  const ids = (b: string) =>
    of(b)
      .map((r) => r.id)
      .sort();
  const why = (id: string) => rows.find((r) => r.id === id)?.checks[0]?.evidence;
  return { sure: ids('strong'), likely: ids('likely'), why };
}

const STUDY = [
  'mech',
  'civil',
  'chem',
  'biomed',
  'elec',
  'sys',
  'meng',
  'cs',
  'csMath',
  'sweMajor',
  'ce',
  'sweStudent',
];
const SOFTWARE = ['bothJob', 'csJob', 'mechIntern', 'swe', 'sweDept'];

describe('what someone studies is not their job', () => {
  it.each(['software engineer', 'software engineers', 'SWEs', 'developers'])(
    '%s: those who work as one, no major of any kind and no other branch',
    (ask) => {
      expect(run(ask)).toMatchObject({ sure: SOFTWARE, likely: [] });
    },
  );
  it('the line shown is the job, not the major', () => {
    const r = run('software engineers');
    expect(r.why('mechIntern')).toContain('Software Engineer Intern');
    expect(r.why('csJob')).toContain('Software Engineer');
  });
  it('engineers of any kind: every branch by job, still no major', () => {
    for (const ask of ['engineer', 'engineers']) {
      const r = run(ask);
      expect(r.sure).toEqual([...SOFTWARE, 'chemJob', 'mechJob'].sort());
      for (const id of STUDY) expect(r.likely).not.toContain(id);
    }
  });
  it('the same for other jobs', () => {
    expect(run('data scientists')).toMatchObject({ sure: ['dsJob'], likely: [] });
    expect(run('designers')).toMatchObject({ sure: [], likely: [] });
    const mech = run('mechanical engineers');
    expect(mech.sure).toEqual(['bothJob', 'mechJob']);
    for (const id of STUDY) expect(mech.likely).not.toContain(id);
  });
  it('research at a university is work, a PhD in progress included', () => {
    const r = run('researchers');
    expect(r.sure).toContain('phd');
    expect(r.likely).toContain('research');
    // someone doing a PhD does research for it; any other student is only a student
    expect(r.sure).toContain('phdCand');
    for (const id of STUDY) expect([...r.sure, ...r.likely]).not.toContain(id);
    expect(run('students').sure).toEqual(expect.arrayContaining(['civil', 'meng', 'sweStudent']));
  });
  it('asks for students still find them by what they study', () => {
    expect(run('PhD students').sure).toEqual(['phd', 'phdCand']);
    for (const ask of ['CS student', 'CS students', 'computer science majors'])
      expect(run(ask).sure).toEqual(expect.arrayContaining(['cs', 'csJob', 'csMath']));
    expect(run('CS students').sure).not.toContain('mech');
    expect(run('data science students').sure).toEqual(['ds', 'dsLong']);
  });
  it('a list keeps the rule for each job in it', () => {
    const r = run('software engineers', 'data scientists');
    expect(r).toMatchObject({ sure: [...SOFTWARE, 'dsJob'].sort(), likely: [] });
  });
  it('reads a title as a subject', () => {
    for (const t of ['Mechanical Engineering', 'Data Science', 'B.S. in Biology'])
      expect(isStudy(t, true)).toBe(true);
    expect(isStudy('Mechanical Engineering', false)).toBe(false);
    for (const t of ['Data Science Major', 'PhD Candidate', 'Software Engineering Student'])
      expect(isStudy(t, false)).toBe(true);
    for (const t of [
      'Student Software Engineer',
      'Engineering Tutor',
      'Undergraduate Research',
      'Student Success',
    ])
      expect(isStudy(t, t !== 'Student Success')).toBe(false);
  });
  it('tells another branch of engineering from software', () => {
    for (const t of [
      'Mechanical Engineer',
      'Civil Engineer',
      'Aerospace Engineering Intern',
      'Process Development Engineer',
      'Electrical Engineer',
      'Hardware Engineer',
      'Manufacturing Engineer II',
      'Structural Engineer, EIT',
      'Biomedical Engineer',
      'Hydraulic Engineer',
      'Geotechnical Engineer',
      'Lab Automation Engineer',
    ])
      expect([t, isOtherEngineering(t)]).toEqual([t, true]);
    for (const t of [
      'Software Engineer',
      'Engineer',
      'Founding Engineer',
      'Principal Engineer',
      'Technical Lead Engineer',
      'Security Engineer',
      'Solutions Engineer',
      'AI/Electrical Engineer',
      'Embedded Systems Engineer',
      'Software Engineer, Medical Devices',
      'Mechanical Engineer / Software Engineer',
      'Full Stack Engineer',
      'Member of Technical Staff',
    ])
      expect([t, isOtherEngineering(t)]).toEqual([t, false]);
  });
});
