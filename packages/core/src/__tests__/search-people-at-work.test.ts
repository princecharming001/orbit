/**
 * Who works at a school and who studies there, which engineers are software ones, and what asks for students and for a
 * level mean: one table of asks and people, each with the answer it has to give. The school list is the real one,
 * because what goes wrong is its nicknames ("Mercer", "Kellogg") and not the rules. Every person here is made up.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildFactsIndex } from '../search/companies';
import { buildPersonDoc, type DocProfile, type PersonDoc } from '../search/doc';
import { lintSpec } from '../search/lint';
import type { SearchContext } from '../search/predicates';
import { runSpec } from '../search/run';
import { buildSchoolIndex, type SchoolRow } from '../search/schools';
import type { RoleSpec } from '../search/spec';
import { isOtherEngineering, isStudy, readStudy, readTitle, singularTitle } from '../search/titles';

const list = JSON.parse(
  readFileSync(new URL('../../../../apps/web/src/data/schools.json', import.meta.url), 'utf8'),
) as [string, string, string, string, SchoolRow['kind']][];
const schools = buildSchoolIndex(
  list.map(([name, domain, , aliases, kind]) => ({
    name,
    domain,
    aliases: aliases ? aliases.split('|') : [],
    kind,
  })),
);
const off = { connected: false };
const ctx: SearchContext = {
  facts: buildFactsIndex([]),
  schools,
  rel: () => undefined,
  channels: { email: off, meeting: off, text: off, linkedin: { connected: true } },
  mySchools: [],
  now: Date.parse('2026-12-31'),
};
type Education = NonNullable<DocProfile['education']>;

/** "Title @ Place", as an import fills it; `line` is their whole headline when it says more. */
function person(said: string, more: { line?: string | null; education?: Education } = {}): PersonDoc {
  const [title, org] = said.split(' @ ');
  return buildPersonDoc(
    {
      id: said,
      displayName: 'Wren Talloway',
      headline: more.line === null ? undefined : (more.line ?? said),
      currentTitle: title,
      currentOrganizationRaw: org,
      tags: [],
    },
    [],
    { isSchool: (t) => schools.lookup(t) },
    [],
    undefined,
    more.education ? { experience: [], education: more.education } : undefined,
  );
}
const band = (role: RoleSpec, doc: PersonDoc) =>
  runSpec(lintSpec({ ask: 'x', positions: [{ role }] }).spec, [doc], ctx).rows[0]?.band ?? 'no';
/** The roles as the chat hands them over. */
const ask = (said: string | string[], doc: PersonDoc | string) =>
  band(
    { families: (Array.isArray(said) ? said : [said]) as never },
    typeof doc === 'string' ? person(doc) : doc,
  );
const table = (answer: string, rows: [string | string[], string[]][]) => {
  for (const [said, people] of rows)
    for (const who of people)
      expect(`${said} / ${who}: ${ask(said, who)}`).toBe(`${said} / ${who}: ${answer}`);
};

describe('people who work at a school', () => {
  it('are found by their job', () => {
    table('strong', [
      [['doctors'], ['Physician @ Stanford University']],
      ['physician', ['Physician @ Stanford University']],
      ['surgeons', ['Surgeon @ Duke University']],
      ['researchers', ['Postdoc @ Stanford University', 'Postdoctoral Research Fellow @ UCLA']],
      ['faculty', ['Faculty @ UC Berkeley']],
      ['accountants', ['Accountant @ Purdue University']],
      ['recruiters', ['Talent Acquisition @ Stanford University']],
      ['librarians', ['Librarian @ UCLA']],
      ['coaches', ['Coach @ UCLA', 'Head Coach @ MIT']],
      ['systems administrators', ['Systems Administrator @ MIT']],
      ['sysadmin', ['Sysadmin @ UCLA']],
      ['photographers', ['Photographer @ UCLA']],
    ]);
  });
  it('are not read as studying their job', () => {
    for (const t of [
      'Principal Investigator',
      'Postdoctoral Scholar',
      'Systems Administrator',
      'Registrar',
      'GSI',
      'TA',
      'RA',
      'Producer',
      'Photographer',
      'Admissions',
      'Athletics',
      'Facilities',
      'IT',
      'HR',
      'Business Development',
      'Economics Librarian',
      'Career Services',
      'Operations',
    ])
      expect([t, isStudy(t, true)]).toEqual([t, false]);
    for (const t of [
      'Computer Science',
      'EECS',
      'CS + Econ',
      'Biology',
      'Economics',
      'Mechanical Engineering',
    ])
      expect([t, isStudy(t, true)]).toEqual([t, true]);
  });
  it('a subject that is an office too is settled by the rest of what is known', () => {
    for (const t of ['Marketing', 'Finance', 'Accounting', 'Design', 'Communications'])
      expect([t, readStudy(t)]).toEqual([t, 'either']);
    expect(readStudy('Data Science')).toBe('subject');
    const at = (more: Parameters<typeof person>[1]) =>
      ask('marketers', person('Marketing @ Stanford University', more));
    expect(at({})).toBe('strong');
    expect(ask('finance', 'Finance @ UCLA')).toBe('strong');
    expect(at({ line: "Marketing @ Stanford University '28" })).toBe('no');
    expect(at({ line: 'Marketing @ Stanford University | Student' })).toBe('no');
    expect(at({ education: [{ school: 'Stanford University', field: 'Marketing', end: '2028-06' }] })).toBe(
      'no',
    );
    expect(at({ education: [{ school: 'Stanford University', field: 'History', end: '2011-06' }] })).toBe(
      'strong',
    );
    // no office writes its job this way, so this one is a major
    expect(ask('data scientists', 'Data Science @ UC Berkeley')).toBe('no');
  });
});

describe('a company with a name like a school', () => {
  const STAFF: [string, string[]][] = [
    ['consultants', ['Consulting @ Mercer']],
    ['engineers', ['Engineering @ Emerson', 'Mechanical Engineering @ Pfizer']],
    ['marketers', ['Marketing @ Franklin', 'Marketing @ Kellogg']],
    ['product managers', ['Product @ Capella', 'Product Management @ Kellogg']],
    ['software engineers', ['Software Engineering @ Liberty', 'Software Engineering @ Capital One']],
    ['sales', ['Business Development @ Columbia']],
    ['data scientists', ['Data Science @ Wells Fargo', 'Data Science @ Marshall', 'Data Science @ Pace']],
  ];
  it('keeps its people', () => table('strong', STAFF));
  it('whatever the name', () => {
    for (const name of [
      ...['Pace', 'Marshall', 'Parker', 'Stevens', 'Webster', 'Logan', 'Anderson', 'Lehman', 'Concord'],
      ...['Keystone', 'Fortis', 'Sofia', 'Minerva', 'Mercer', 'Emerson', 'Kellogg', 'Columbia'],
    ])
      expect(`${name} ${ask('software engineers', `Software Engineering @ ${name}`)}`).toBe(`${name} strong`);
  });
  it('is the school when their education says so, or the name is written out', () => {
    const who = person('Engineering @ Emerson', {
      education: [{ school: 'Emerson College', field: 'Film', end: '2028-05' }],
    });
    expect(ask('engineers', who)).toBe('no');
    for (const place of [
      'Mercer University',
      'Emerson College',
      'UC Davis',
      'University of Miami',
      'Georgia Tech',
      'Ohio State',
      'MIT',
      'UCLA',
      'SJSU',
      'Purdue',
      'Stanford',
      'Carnegie Mellon',
    ])
      expect(`${place} ${ask('engineers', `Mechanical Engineering @ ${place}`)}`).toBe(`${place} no`);
    expect(ask('engineers', person('Engineering @ Columbia', { line: "Engineering @ Columbia '28" }))).toBe(
      'no',
    );
  });
});

describe('asks for students', () => {
  it('reach them by the degree, whatever words say it', () => {
    table('strong', [
      ['undergrads', ['Undergraduate Student @ UCLA', 'Undergrad @ UCLA']],
      ['undergrad', ['Undergraduate Student @ UCLA']],
      ['grad students', ['Graduate Student @ UCLA', 'PhD Candidate @ UCLA', 'MBA Candidate @ Wharton']],
      ['grad student', ['Graduate Student @ UCLA']],
      ['graduate students', ['Graduate Student @ UCLA']],
      ['MBA students', ['MBA Candidate @ Wharton', 'MBA Student @ Kellogg']],
      ['MBA student', ['MBA Candidate @ Wharton']],
      [
        'law students',
        ['JD Candidate @ Harvard University', 'J.D. Candidate @ Harvard University', 'Law Student @ UCLA'],
      ],
      ['medical students', ['MD Candidate @ UCSF', 'Medical Student @ UCSF']],
      ['college students', ['Student @ UCLA', 'Undergraduate Student @ UCLA']],
      ['students', ['Student @ UCLA', 'Computer Science @ UC Berkeley', 'MBA Candidate @ Wharton']],
      ['CS students', ['Computer Science @ UC Berkeley', 'CS Student @ UCLA']],
    ]);
  });
  it('and leave out the other degrees and the people who only work there', () => {
    table('no', [
      ['undergrads', ['Graduate Student @ UCLA', 'PhD Candidate @ UCLA']],
      ['grad students', ['Undergraduate Student @ UCLA', 'Student @ UCLA']],
      ['MBA students', ['JD Candidate @ Harvard University']],
      ['CS students', ['Mechanical Engineering @ UCLA', 'Student @ UCLA']],
      [
        'students',
        ['Physician @ Stanford University', 'Student Loans Operations @ SoFi', 'Student Affairs @ UCLA'],
      ],
      ['students', ['Accountant, CPA Candidate @ Dunlark', 'Software Engineer @ Coppermill']],
      ['PhD students', ['Senior Scientist, PhD @ Tidegrove']],
    ]);
  });
  it('a plain student may be an undergraduate', () => {
    expect(ask('undergrads', 'Student @ UCLA')).toBe('likely');
  });
  it('the subject is read from their education too', () => {
    const at = (field: string, end = '2028-05') =>
      person('Student @ UC Berkeley', { education: [{ school: 'UC Berkeley', field, end }] });
    expect(ask('CS students', at('Computer Science'))).toBe('strong');
    expect(ask('CS students', at('History'))).toBe('no');
    expect(ask('CS majors', at('Computer Science'))).toBe('strong');
    const mba = person('Student @ UCLA', { education: [{ school: 'UCLA', degree: 'MBA', end: '2027-06' }] });
    expect(ask('MBA students', mba)).toBe('strong');
  });
  it('someone whose line is only their school is a student', () => {
    const line = (headline: string) =>
      buildPersonDoc({ id: 'x', displayName: 'Wren Talloway', headline, tags: [] }, [], {
        isSchool: (t) => schools.lookup(t),
      });
    for (const said of ['students', 'CS students'])
      expect(ask(said, line("Computer Science @ UC Berkeley '28"))).toBe('strong');
    expect(ask('students', line("UC Berkeley '28"))).toBe('strong');
    expect(ask('students', line("UC Berkeley '12"))).not.toBe('strong');
    // beside a job, a class year still to come says so, and one behind them does not
    for (const said of ['students', 'CS students', 'interns'])
      expect(ask(said, line("Software Engineer Intern @ Coppermill | CS @ UCLA '28"))).toBe('strong');
    expect(ask('CS students', line("Software Engineer @ Coppermill | CS @ UCLA '19"))).toBe('no');
  });
  it('a narrower ask never finds someone the wider one misses', () => {
    const everyone = [
      ...['Computer Science @ UC Berkeley', 'CS Student @ UCLA', 'Marketing @ UCLA', 'PhD Researcher @ UCLA'],
      ...['MBA Candidate @ Wharton', 'Graduate Student @ UCLA', 'Engineering @ MIT', 'MD @ UCSF'],
      ...[
        'Economics & Data Science @ UCLA',
        'Undergraduate Researcher @ UCLA',
        'Software Engineer - CS Student',
      ],
    ].map((p) => person(p));
    const found = (said: string) =>
      everyone.filter((d) => ['strong', 'likely'].includes(ask(said, d))).map((d) => d.id);
    for (const said of ['CS students', 'marketing students', 'MBA students', 'grad students', 'undergrads'])
      expect([said, found('students')]).toEqual([said, expect.arrayContaining(found(said))]);
  });
});

describe('software engineers and the other branches', () => {
  const SOFTWARE = [
    'Algorithmic Trading Engineer',
    'Electronic Trading Engineer',
    'Geospatial Engineer',
    'Conversational Engineer',
    'Systematic Trading Engineer',
    'Spatial Computing Engineer',
    'Semantic Search Engineer',
    'Transactional Systems Engineer',
    'Behavioral Engineer',
    'Horizontal Scaling Engineer',
    'Elastic Engineer',
    'Portal Engineer',
    'Referral Engineer',
    'Robotic Process Automation Engineer',
    'Process Automation Engineer',
    'Electronic Design Automation Engineer',
    'Power BI Engineer',
    'Power Platform Engineer',
    'Energy Platform Engineer',
    'Embedded Systems Engineer',
    'Firmware Engineer',
    'Data Mining Engineer',
    'Software Engineer (Mechanical Design Tools)',
  ];
  const OTHER = [
    'Engineering Intern (Mechanical)',
    'Engineering Intern, Mechanical',
    'Clinical Engineer',
    'Medical Engineer',
    'Traffic Engineer',
    'Electrical Engineer, AI Hardware',
    'Electrical Engineer, Embedded Firmware',
    'Embedded Electrical Engineer',
    'Mechanical Engineer, Data Centers',
    'Civil Engineer, Mobile Structures',
    'Ingeniero Mecánico',
    'Engenheiro Elétrico',
    'Mechatronics Engineer',
    'Combustion Engineer',
    'Turbine Engineer',
    'MEP Engineer',
    'Process Engineer',
    'Senior Manufacturing Systems Engineer',
  ];
  it.each(SOFTWARE)('%s is kept', (t) => {
    expect(isOtherEngineering(t)).toBe(false);
    expect(ask('software engineers', `${t} @ Coppermill`)).toBe('strong');
  });
  it.each(OTHER)('%s is another branch', (t) => {
    expect(isOtherEngineering(t)).toBe(true);
    expect(ask('software engineers', `${t} @ Coppermill`)).toBe('no');
    expect(ask('engineers', `${t} @ Coppermill`)).toBe('strong');
  });
});

describe('lists', () => {
  const PEOPLE = ['Co-Founder @ Saltmarsh', 'Civil Engineer @ Dunlark', 'Data Scientist @ Brightpan'];
  it('founders beside other jobs is any of them', () => {
    const either: RoleSpec = {
      founder: true,
      families: ['engineering'],
      titles: ['data scientist', 'engineer'],
      either: true,
    };
    for (const p of PEOPLE) {
      expect([p, band(either, person(p))]).toEqual([p, 'strong']);
      expect([p, ask(['founders', 'engineers', 'data scientists'], p)]).toEqual([p, 'strong']);
      expect([p, band({ titles: ['founder', 'engineer', 'data scientist'] }, person(p))]).toEqual([
        p,
        'strong',
      ]);
    }
    expect(
      band({ founder: true, families: ['engineering'], either: true }, person('Recruiter @ Dunlark')),
    ).toBe('no');
    // without it, both
    expect(band({ founder: true, families: ['engineering'] }, person(PEOPLE[1]!))).toBe('no');
  });
  it('a level every job in the list has is kept', () => {
    const interns = ['software engineering interns', 'product management interns'];
    expect(ask(interns, 'Senior Software Engineer @ Coppermill')).toBe('no');
    expect(ask(interns, 'Software Engineer Intern @ Coppermill')).toBe('strong');
    expect(ask(interns, 'Product Manager Intern @ Coppermill')).toBe('strong');
  });
  it('levels that differ stay with their own job', () => {
    for (const mixed of [
      { families: ['senior engineers', 'product managers'] as never },
      { titles: ['senior engineer', 'product manager'] },
    ]) {
      expect(band(mixed, person('Senior Software Engineer @ Coppermill'))).toBe('strong');
      expect(band(mixed, person('Product Manager @ Coppermill'))).toBe('strong');
      expect(band(mixed, person('Software Engineer @ Coppermill'))).toBe('no');
    }
  });
  it('reads the same after a second lint', () => {
    for (const families of [
      ['engineers', 'senior engineers'],
      ['senior engineers', 'product managers'],
      ['engineering managers', 'founders'],
      ['senior engineers'],
    ]) {
      const once = lintSpec({ ask: 'x', positions: [{ role: { families: families as never } }] }).spec;
      expect(lintSpec(once).spec.positions).toEqual(once.positions);
    }
  });
});

describe('the same words as a title or as a kind of work', () => {
  it.each([
    ['senior engineer', 'Senior Software Engineer'],
    ['staff engineer', 'Staff Software Engineer'],
    ['junior engineer', 'Junior Software Engineer'],
    ['lead designer', 'Lead Product Designer'],
    ['VP of engineering', 'VP Engineering'],
    ['marketing director', 'Director of Marketing'],
    ['engineering manager', 'Engineering Manager'],
  ])('%s finds a %s', (said, title) => {
    const who = person(`${title} @ Coppermill`);
    for (const role of [{ families: [said] as never }, { titles: [said] }])
      expect(band(role, who)).toBe('strong');
  });
  it('for any ask, the same people', () => {
    const everyone = [
      ...[
        'Senior Software Engineer',
        'Software Engineer',
        'Engineering Manager',
        'Product Manager',
        'Recruiter',
      ],
      ...[
        'Data Scientist',
        'Director of Marketing',
        'Marketing Manager',
        'Design Intern',
        'Lead Product Designer',
      ],
      ...[
        'Co-Founder',
        'Angel Investor',
        'Attorney',
        'Site Reliability Engineer',
        'Account Executive',
        'CEO',
      ],
    ].map((t) => person(`${t} @ Coppermill`));
    for (const said of [
      ...[
        'engineers',
        'senior engineers',
        'engineering managers',
        'product managers',
        'data scientists',
        'PMs',
      ],
      ...[
        'marketing managers',
        'design interns',
        'designers',
        'founders',
        'angel investors',
        'lawyers',
        'SWEs',
      ],
      ...['machine learning engineers', 'recruiters', 'VPs', 'investors'],
    ]) {
      const by = (role: RoleSpec) => everyone.map((d) => `${d.id}: ${band(role, d)}`);
      expect([said, by({ titles: [said] })]).toEqual([said, by({ families: [said] as never })]);
    }
  });
});

describe('words that only look like studying', () => {
  it('a professional exam, an account, a loan, a job beside a degree', () => {
    table('strong', [
      ['bankers', ['Investment Banking, CFA Candidate @ Barclays']],
      ['sales', ['Major Accounts Sales @ Cisco']],
      ['accountants', ['Accountant, CPA Candidate @ Dunlark']],
    ]);
    expect(readTitle('Student Loans Operations').families).not.toContain('student');
    expect(isStudy('Student Loans Operations', false)).toBe(false);
    expect(isStudy('BA', false)).toBe(false);
    for (const t of [
      'Software Engineer - CS Student',
      'Software Engineer – CS Student',
      'Software Engineer • CS Student',
    ])
      expect([t, ask('software engineers', person(t, { line: null }))]).toEqual([t, 'strong']);
  });
  it('operations research is a major', () => {
    expect(ask('researchers', 'Operations Research @ Columbia University')).toBe('no');
  });
});

describe('short names of jobs', () => {
  it('means the job written out', () => {
    table('strong', [
      ['site reliability engineers', ['SRE @ Coppermill']],
      ['SREs', ['Site Reliability Engineer @ Coppermill']],
      ['machine learning engineers', ['MLE @ Coppermill']],
      ['MLEs', ['Machine Learning Engineer @ Coppermill']],
      [
        'software engineers',
        ['SDE @ Coppermill', 'MTS @ Coppermill', 'Member of Technical Staff @ Coppermill'],
      ],
      ['MTS', ['Member of Technical Staff @ Coppermill']],
    ]);
  });
  it('keeps the s that is part of the word', () => {
    for (const t of ['DevOps', 'RevOps', 'MTS']) expect(singularTitle(t)).toBe(t);
  });
});

describe('school names, against the real list', () => {
  it.each([
    ['UConn', 'University of Connecticut'],
    ['Mizzou', 'University of Missouri'],
    ['UIC', 'University of Illinois Chicago'],
    ['UTK', 'The University of Tennessee, Knoxville'],
    ['UNR', 'University of Nevada'],
    ['SFSU', 'San Francisco State University'],
    ['San Francisco State', 'San Francisco State University'],
    ['Texas Tech', 'Texas Tech University'],
    ['Montana State', 'Montana State University'],
    ['Buffalo State', 'SUNY Buffalo State University'],
    ['Penn State Behrend', 'Pennsylvania State University, Penn State Erie'],
    ['Miami University', 'Miami University of Ohio'],
    ['University of Miami', 'University of Miami'],
    ['Cal', 'University of California, Berkeley'],
  ])('%s is %s', (said, name) => {
    expect(schools.lookup(said)).toMatch(new RegExp(`^${name}`));
  });
  it('a name two schools share is neither, and a company is no school', () => {
    for (const t of ['Columbus State', 'Capital One', 'Wells Fargo'])
      expect([t, schools.lookup(t)]).toEqual([t, undefined]);
  });
  it('different schools stay different', () => {
    for (const [a, b] of [
      ['University of Miami', 'Miami University'],
      ['UConn', 'Connecticut College'],
      ['Penn State Behrend', 'Penn'],
      ['UIC', 'UIUC'],
      ['Washington University in St. Louis', 'University of Washington'],
      ['UMKC', 'Mizzou'],
      ['Indiana State University', 'Indiana University'],
    ])
      expect([a, b, schools.lookup(a!) === schools.lookup(b!)]).toEqual([a, b, false]);
  });
});
