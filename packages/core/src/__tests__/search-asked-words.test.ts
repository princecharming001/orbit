/**
 * The words an ask is made in: a field of work said as people ("marketing folks"), a degree alone ("PhDs"), a class year
 * ("seniors"), a level in the other order ("Manager, Engineering"), and the same word given as a title or as a kind of
 * work. Every person here is made up.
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
import { isOtherEngineering, readTitle } from '../search/titles';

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
  now: Date.parse('2027-01-01'),
};
type Education = NonNullable<DocProfile['education']>;

function person(said: string, education?: Education, line = said): PersonDoc {
  const [title, org] = said.split(' @ ');
  return buildPersonDoc(
    {
      id: said,
      displayName: 'Wren Talloway',
      headline: line,
      currentTitle: title,
      currentOrganizationRaw: org,
      tags: [],
    },
    [],
    { isSchool: (t) => schools.lookup(t) },
    [],
    undefined,
    education ? { experience: [], education } : undefined,
  );
}
const lint = (role: RoleSpec) => lintSpec({ ask: 'x', positions: [{ role }] }).spec;
const band = (role: RoleSpec, doc: PersonDoc) => runSpec(lint(role), [doc], ctx).rows[0]?.band ?? 'no';
const WAYS = ['families', 'titles'] as const;
/** The same answer whichever field the words arrive in. */
function expectBoth(said: string | string[], who: PersonDoc | string, answer: string) {
  const words = Array.isArray(said) ? said : [said];
  const doc = typeof who === 'string' ? person(who) : who;
  for (const way of WAYS)
    expect(`${words} (${way}) / ${doc.id}: ${band({ [way]: words } as RoleSpec, doc)}`).toBe(
      `${words} (${way}) / ${doc.id}: ${answer}`,
    );
}

describe('a field of work said as people', () => {
  const FIELDS: [string[], string][] = [
    [
      ['marketing people', 'people in marketing', 'marketing folks', 'people who work in marketing'],
      'Marketing Manager',
    ],
    [['design people', 'people in design'], 'Product Designer'],
    [['consulting people', 'people in consulting', 'consulting professionals'], 'Consultant'],
    [['sales people', 'people in sales', 'sales team', 'someone in sales'], 'Account Executive'],
    [['ops people', 'operations people', 'folks in operations'], 'Operations Manager'],
    [['legal people', 'people in law', 'law people'], 'Attorney'],
    [['engineering people', 'people in engineering'], 'Software Engineer'],
    [['product people', 'people in product'], 'Product Manager'],
    [
      ['talent people', 'recruiting people', 'HR people', 'people in recruiting', 'people in HR'],
      'Recruiter',
    ],
    [['people in healthcare', 'healthcare workers', 'healthcare professionals'], 'Registered Nurse'],
    [['people in research', 'research people'], 'Research Scientist'],
    [['people in banking', 'banking people'], 'Investment Banking Analyst'],
    [['people in VC', 'VC people', 'people in venture capital'], 'Venture Capital Associate'],
    [['growth folks', 'people in growth'], 'Growth Lead'],
    [['media people', 'people in media'], 'Journalist'],
    [['finance people', 'people in finance'], 'Financial Analyst'],
    [['data science people', 'people in data science'], 'Data Scientist'],
    [['devs', 'developers'], 'Software Engineer'],
  ];
  it.each(FIELDS)('%j finds a %s', (asks, title) => {
    for (const said of asks) {
      expectBoth(said, `${title} @ Coppermill`, 'strong');
      expectBoth(said, 'Plumber @ Coppermill', 'no');
    }
  });
  it('is never worded as people', () => {
    for (const [asks] of FIELDS)
      for (const said of asks)
        for (const way of WAYS) {
          const { spec } = lintSpec({ ask: said, positions: [{ role: { [way]: [said] } as RoleSpec }] });
          const label = runSpec(spec, [person('Plumber @ Coppermill')], ctx).rows[0]?.checks[0]?.label ?? '';
          expect([said, JSON.stringify(spec.positions), label].slice(1).join(' ')).not.toMatch(
            /\b(?:people|folks|workers|professionals|team) |\b(?:people|folks|workers|professionals)"/,
          );
        }
  });
  it('leaders run it, and a title that only ends like one is left alone', () => {
    for (const [said, yes, no] of [
      ['engineering leaders', 'Director of Engineering', 'Software Engineer'],
      ['engineering leaders', 'VP Engineering', 'Senior Software Engineer'],
      ['product leaders', 'Head of Product', 'Product Manager'],
      ['product leaders', 'Chief Product Officer', 'Associate Product Manager'],
      ['marketing leaders', 'VP of Marketing', 'Marketing Coordinator'],
      ['legal leaders', 'Director of Legal Operations', 'Paralegal'],
      ['executives', 'Chief Financial Officer', 'Account Executive'],
      ['executives', 'VP of Sales', 'Software Engineer'],
    ] as const) {
      expectBoth(said, `${yes} @ Coppermill`, 'strong');
      expectBoth(said, `${no} @ Coppermill`, 'no');
    }
    expectBoth('chiefs of staff', 'Chief of Staff @ Coppermill', 'strong');
    expectBoth('social workers', 'Social Worker @ Coppermill', 'strong');
    expectBoth('members of technical staff', 'Member of Technical Staff @ Coppermill', 'strong');
  });
  it('leaders in either word order, the chief of the work included', () => {
    for (const said of ['engineering leaders', 'leaders in engineering']) {
      for (const t of ['CTO', 'Chief Technology Officer', 'Head of Engineering'])
        expectBoth(said, `${t} @ Dunlark`, 'strong');
      for (const t of ['CEO', 'Engineering Manager', 'Head of Sales'])
        expectBoth(said, `${t} @ Dunlark`, 'no');
    }
    for (const said of ['HR leaders', 'leaders in HR']) {
      for (const t of ['Head of People', 'Chief People Officer'])
        expectBoth(said, `${t} @ Dunlark`, 'strong');
      for (const t of ['Recruiter', 'People Partner', 'CTO']) expectBoth(said, `${t} @ Dunlark`, 'no');
    }
    const both = ['engineering leaders', 'HR people'];
    for (const t of ['CTO', 'Recruiter', 'HR Manager']) expectBoth(both, `${t} @ Dunlark`, 'strong');
    expectBoth(both, 'Software Engineer @ Dunlark', 'no');
    expectBoth(['senior engineers', 'HR people'], 'Recruiter @ Dunlark', 'strong');
  });
  it('people in banking', () => {
    for (const t of ['Investment Banker', 'M&A Analyst'])
      expectBoth('people in banking', `${t} @ Dunlark`, 'strong');
  });
  it('"people" that is the work itself is kept', () => {
    for (const said of ['head of people', 'heads of people']) {
      expectBoth(said, 'Head of People @ Dunlark', 'strong');
      expectBoth(said, 'Head of Product @ Dunlark', 'no');
    }
    expectBoth('VP of people', 'VP of People @ Dunlark', 'strong');
    expectBoth('VP of people', 'VP of Sales @ Dunlark', 'no');
    expectBoth('director of people', 'Director of People @ Dunlark', 'strong');
    expectBoth('director of people', 'Director of Sales @ Dunlark', 'no');
    for (const said of ['people team', 'people ops', 'people operations'])
      expectBoth(said, 'Recruiter @ Dunlark', 'strong');
    expectBoth('people partner', 'People Partner @ Dunlark', 'strong');
    expectBoth('people analytics', 'People Analytics Lead @ Dunlark', 'strong');
    expectBoth('chief people officer', 'Chief People Officer @ Dunlark', 'strong');
    for (const said of ['people team', 'people partner', 'people analytics', 'chief people officer'])
      expectBoth(said, 'Barista @ Dunlark', 'no');
  });
  it('people of a field Orbit does not know are left as said, with a note', () => {
    for (const said of ['tech people', 'people in tech'])
      for (const way of WAYS) {
        const { spec, notes } = lintSpec({ ask: said, positions: [{ role: { [way]: [said] } as RoleSpec }] });
        expect(spec.positions?.[0]?.role?.titles).toEqual([said]);
        expect(notes.join()).toContain(said);
        expectBoth(said, 'Tech Lead @ Dunlark', 'no');
      }
  });
  it('in a list, each keeps its own', () => {
    const asked = ['people in marketing', 'data scientists', 'legal people'];
    for (const who of ['Marketing Manager', 'Data Scientist', 'Attorney'])
      expectBoth(asked, `${who} @ Dunlark`, 'strong');
    expectBoth(asked, 'Software Engineer @ Dunlark', 'no');
  });
});

describe('a degree asked for alone', () => {
  const student = ['PhD Student @ MIT', 'PhD Candidate in Physics @ MIT', 'PhD Researcher @ UCLA'];
  it('is who has it and who is studying for it', () => {
    for (const said of ['PhDs', 'PhD', 'PhD holders']) {
      for (const who of [...student, 'Senior Scientist, PhD @ Tidegrove']) expectBoth(said, who, 'strong');
      expectBoth(said, 'PhD Recruiter @ Tidegrove', 'no');
      expectBoth(said, 'Undergraduate Student @ UCLA', 'no');
    }
    for (const said of ['MBA', 'MBAs']) {
      expectBoth(said, 'MBA Candidate @ Wharton', 'strong');
      expectBoth(said, 'MBA Student @ Kellogg', 'strong');
      expectBoth(said, 'PhD Student @ MIT', 'no');
    }
    expectBoth('JDs', 'JD Candidate @ Harvard University', 'strong');
    expectBoth('MDs', 'MD Candidate @ UCSF', 'strong');
    expectBoth('MDs', 'Managing Director @ Dunlark', 'strong');
    expectBoth('masters', "Master's Student @ UCLA", 'strong');
    expectBoth('masters', 'Scrum Master @ Dunlark', 'no');
    expectBoth('undergrads', 'Undergraduate Student @ UCLA', 'strong');
  });
  it('work around a degree is not the degree, and MD after a town is a state', () => {
    for (const [said, who] of [
      ['MBAs', 'MBA Admissions Officer @ Wharton'],
      ['MBAs', 'Director of the MBA Program @ Wharton'],
      ['MBAs', 'MBA Career Advisor @ Wharton'],
      ['MBAs', 'MBA Recruiter @ Dunlark'],
      ['PhDs', 'PhD Program Coordinator @ UCLA'],
      ['MDs', 'MD Program Coordinator @ UCSF'],
      ['MDs', 'Nurse in Bethesda, MD'],
      ['MDs', 'Realtor in Baltimore, MD'],
    ] as const)
      expectBoth(said, who, 'no');
  });
  it('is found at the end of a line, beside a school and after a name', () => {
    const line = (headline: string) => person(headline.split(' | ')[0]!, undefined, headline);
    expectBoth('MBAs', line('Product Manager | Wharton MBA'), 'strong');
    expectBoth('PhDs', line('Data Scientist | PhD in Physics'), 'strong');
    expectBoth('MDs', 'Physician, MD', 'strong');
    expectBoth('PhDs', { ...person('Chemist @ Tidegrove'), name: 'Wren Talloway, PhD' }, 'strong');
    expectBoth('PhDs', person('Chemist @ Tidegrove'), 'no');
  });
  it('is read from their education, whatever they do now', () => {
    const grad = person('Software Engineer @ Coppermill', [
      { school: 'Stanford University', degree: 'PhD', field: 'Physics', end: '2019-06' },
    ]);
    expectBoth('PhDs', grad, 'strong');
    expectBoth('PhD students', grad, 'no');
    expectBoth('MBAs', grad, 'no');
  });
  it('finds everyone the students of it do', () => {
    for (const who of student) {
      expectBoth('PhD students', who, 'strong');
      expectBoth('PhDs', who, 'strong');
    }
  });
  it('a PhD in progress is research, and no other degree is', () => {
    expect(band({ families: ['research'] }, person(student[0]!))).toBe('strong');
    expect(band({ families: ['research'], titles: ['PhD'] }, person(student[0]!))).toBe('strong');
    expect(band({ families: ['research'] }, person('MBA Candidate @ Wharton'))).toBe('no');
  });
});

describe('levels written the other way round', () => {
  it.each([
    ['engineering managers', 'Manager, Software Engineering'],
    ['engineering managers', 'Manager, Engineering'],
    ['engineering managers', 'Manager - Engineering'],
    ['engineering managers', 'Manager of Engineering'],
    ['engineering managers', 'Software Development Manager'],
    ['recruiting managers', 'Talent Acquisition Manager'],
    ['recruiting managers', 'Recruiting Manager'],
    ['entry level engineers', 'Junior Software Engineer'],
    ['entry level engineers', 'New Grad Software Engineer'],
    ['entry-level software engineers', 'Associate Software Engineer'],
    ['junior engineers', 'Associate Software Engineer'],
    ['new grad engineers', 'Junior Software Engineer'],
    ['UX researchers', 'User Researcher'],
    ['user researchers', 'UX Researcher'],
    ['consulting interns', 'Summer Consultant'],
  ])('%s finds a %s', (said, title) => expectBoth(said, `${title} @ Coppermill`, 'strong'));
  it('a manager of something else is none', () => {
    for (const t of ['Product Manager, Engineering', 'Engineering Program Manager', 'Software Engineer'])
      expectBoth('engineering managers', `${t} @ Coppermill`, 'no');
    expectBoth('entry level engineers', 'Senior Software Engineer @ Coppermill', 'no');
  });
});

describe('a job at a level', () => {
  it.each([
    [
      'finance directors',
      'Finance Director;Director of Finance;Head of Finance',
      'Financial Analyst;Finance Manager;VP Finance;CFO',
    ],
    [
      'legal directors',
      'Legal Director;Director of Legal;Head of Legal',
      'Legal Counsel;Legal Manager;Paralegal',
    ],
    [
      'marketing directors',
      'Marketing Director;Director of Marketing',
      'Marketing Manager;Marketing Coordinator;VP of Marketing',
    ],
    [
      'engineering managers',
      'Engineering Manager;Manager, Engineering',
      'Software Engineer;Director of Engineering',
    ],
    [
      'senior data scientists',
      'Senior Data Scientist',
      'Data Scientist;Data Science Intern;Director of Data Science',
    ],
    ['product leads', 'Product Lead;Lead Product Manager', 'Product Manager;Head of Product'],
    ['design interns', 'Design Intern;Product Design Intern', 'Product Designer;Design Director'],
    ['machine learning interns', 'Machine Learning Intern;ML Engineer Intern', 'Machine Learning Engineer'],
    ['banking managers', 'Banking Manager', 'Investment Banker;Banking Director'],
    ['investing leads', 'Investing Lead', 'Investor;Venture Partner'],
    ['finance managers', 'Finance Manager;Senior Finance Manager', 'Financial Analyst;Finance Director'],
    ['legal managers', 'Legal Manager;Legal Operations Manager', 'Legal Counsel;Legal Director'],
    ['research leads', 'Research Lead;Lead Researcher', 'Research Scientist;Research Assistant'],
    [
      'operations directors',
      'Director of Operations;Operations Director',
      'Operations Manager;Operations Associate',
    ],
  ])('%s: the field at that level, and nobody at another', (said, yes, no) => {
    for (const t of yes.split(';')) expectBoth(said, `${t} @ Dunlark`, 'strong');
    for (const t of no.split(';')) expectBoth(said, `${t} @ Dunlark`, 'no');
  });
  it('a neighbouring title at the level may be one', () => {
    expectBoth('finance directors', 'Director, FP&A @ Dunlark', 'likely');
    expectBoth('senior data scientists', 'Senior Applied Scientist @ Dunlark', 'likely');
    expectBoth('machine learning interns', 'AI Intern @ Dunlark', 'likely');
  });
  it('the same asked as a kind of work and a level', () => {
    for (const [family, level, title] of [
      ['banking', 'manager', 'Banking Manager'],
      ['finance', 'manager', 'Finance Manager'],
      ['legal', 'manager', 'Legal Manager'],
      ['marketing', 'manager', 'Marketing Manager'],
      ['investing', 'staff_lead', 'Investing Lead'],
      ['finance', 'director_head', 'Director of Finance'],
    ] as const) {
      const role: RoleSpec = { families: [family], seniority: [level] };
      expect([title, band(role, person(`${title} @ Dunlark`))]).toEqual([title, 'strong']);
      expect(band(role, person('Financial Analyst @ Dunlark'))).toBe('no');
    }
  });
  it("a level that is part of the job's name is no level", () => {
    expectBoth('account managers', 'Senior Account Manager @ Dunlark', 'strong');
    expectBoth('product managers', 'Senior Product Manager @ Dunlark', 'strong');
    expectBoth('data scientists', 'Senior Data Scientist @ Dunlark', 'strong');
  });
});

describe('class years', () => {
  const at = (end: string) => person('Student @ UCLA', [{ school: 'UCLA', degree: 'BA', end }]);
  it('are students, never a level', () => {
    for (const [said, end, other] of [
      ['seniors', '2027-06', '2028-06'],
      ['juniors', '2028-06', '2027-06'],
      ['sophomores', '2029-06', '2027-06'],
      ['freshmen', '2030-06', '2027-06'],
      ['first years', '2030-06', '2027-06'],
      ['upperclassmen', '2028-06', '2030-06'],
      ['class of 2027', '2027-06', '2028-06'],
    ] as const) {
      expectBoth(said, at(end), 'strong');
      expectBoth(said, at(other), 'no');
      for (const job of ['Senior Software Engineer', 'Senior Product Manager', 'Junior Designer'])
        expectBoth(said, `${job} @ Coppermill`, 'no');
    }
  });
  it('are read from their own words with no year on file', () => {
    expectBoth('freshmen', 'Freshman @ UCLA', 'strong');
    expectBoth('sophomores', 'Sophomore @ UCLA', 'strong');
    expectBoth('juniors', 'Junior @ UCLA', 'strong');
    expectBoth('seniors', 'Senior @ UCLA', 'strong');
  });
  it('a class is everyone in it, working or not', () => {
    const line = "Software Engineer Intern @ Coppermill | CS @ UCLA '27";
    expectBoth('class of 2027', person('Software Engineer Intern @ Coppermill', undefined, line), 'strong');
    expectBoth('class of 2019', person('Software Engineer Intern @ Coppermill', undefined, line), 'no');
  });
  it('with a subject, both', () => {
    const cs = person('Student @ UCLA', [{ school: 'UCLA', field: 'Computer Science', end: '2027-06' }]);
    expectBoth('CS seniors', cs, 'strong');
    expectBoth('history seniors', cs, 'no');
  });
  it('a senior engineer is still a level', () => {
    expectBoth('senior engineers', 'Senior Software Engineer @ Coppermill', 'strong');
    expectBoth('senior engineers', 'Software Engineer @ Coppermill', 'no');
  });
});

describe('one word, one answer', () => {
  it('founders', () => {
    for (const said of ['founders', 'founder', 'startup founders', 'technical founders', 'co-founders']) {
      expectBoth(said, 'Co-Founder @ Saltmarsh', 'strong');
      expectBoth(said, 'Incoming Founder Fellow @ Saltmarsh', 'no');
      expectBoth(said, 'Founding Engineer @ Saltmarsh', 'no');
    }
  });
  it('salespeople', () => expectBoth('salespeople', 'Account Executive @ Dunlark', 'strong'));
  it('words that rule a title out are read in any number', () => {
    for (const w of ['managers', 'manager', 'Managers']) {
      const role: RoleSpec = { families: ['engineering'], exceptTitles: [w] };
      expect(band(role, person('Engineering Manager @ Dunlark'))).toBe('no');
      expect(band(role, person('Software Engineer @ Dunlark'))).toBe('strong');
    }
  });
  it('a word to rule out that only looks plural still rules out', () => {
    const role: RoleSpec = { families: ['engineering'], exceptTitles: ['solutions'] };
    expect(band(role, person('Solutions Engineer @ Dunlark'))).toBe('no');
    expect(band(role, person('Software Engineer @ Dunlark'))).toBe('strong');
  });
  it('a level beside a job narrows nothing, and is an ask of its own', () => {
    for (const asked of [
      ['directors', 'engineers'],
      ['engineers', 'directors'],
    ]) {
      expectBoth(asked, 'Software Engineer @ Dunlark', 'strong');
      expectBoth(asked, 'Director of Sales @ Dunlark', 'strong');
      expectBoth(asked, 'Barista @ Dunlark', 'no');
    }
    for (const asked of [
      ['founders', 'directors'],
      ['VPs', 'founders', 'managers'],
    ]) {
      expectBoth(asked, 'Founder @ Dunlark', 'strong');
      expectBoth(asked, 'Barista @ Dunlark', 'no');
    }
  });
  it('levels beside founders are found too', () => {
    expectBoth(['founders', 'directors'], 'Director of Sales @ Dunlark', 'strong');
    expectBoth(['VPs', 'founders', 'managers'], 'VP of Sales @ Dunlark', 'strong');
    expectBoth(['VPs', 'founders', 'managers'], 'Director of Sales @ Dunlark', 'no');
  });
  it('levels and nothing else are those levels', () => {
    for (const asked of [
      ['directors', 'VPs'],
      ['director', 'vp'],
    ]) {
      for (const t of ['Director of Sales', 'VP of Product']) expectBoth(asked, `${t} @ Dunlark`, 'strong');
      for (const t of ['Barista', 'Software Engineer', 'Nurse', 'Teacher', 'Chef'])
        expectBoth(asked, `${t} @ Dunlark`, 'no');
    }
    expectBoth(['managers', 'interns'], 'Engineering Manager @ Dunlark', 'strong');
    expectBoth(['managers', 'interns'], 'Design Intern @ Dunlark', 'strong');
    expectBoth(['managers', 'interns'], 'Nurse @ Dunlark', 'no');
    // a partner or a principal is a title
    for (const t of ['Partner', 'Principal'])
      expectBoth(['partners', 'principals'], `${t} @ Dunlark`, 'strong');
    for (const t of ['Nurse', 'Director of Sales'])
      expectBoth(['partners', 'principals'], `${t} @ Dunlark`, 'no');
    expectBoth('partners', 'Partner @ Dunlark', 'strong');
  });
  it('the usual titles of investors are investors, in no other trade', () => {
    const asked = ['investor', 'partner', 'principal', 'associate', 'venture partner', 'general partner'];
    for (const t of ['Investor', 'General Partner', 'Venture Partner'])
      expectBoth(asked, `${t} @ Oakline Ventures`, 'strong');
    for (const who of [
      'Partner @ Cravath',
      'Partner @ Deloitte',
      'Associate @ Skadden',
      'Principal @ Lincoln High School',
      'Sales Associate @ Target',
    ])
      expectBoth(asked, who, 'no');
  });
  it('executives', () => {
    for (const asked of [['executives'], ['executives', 'engineers'], ['executives', 'founders']])
      expectBoth(asked, 'Chief Financial Officer @ Dunlark', 'strong');
    expectBoth(['executives', 'founders'], 'Founder @ Dunlark', 'strong');
    expectBoth(['executives', 'engineers'], 'Founder @ Dunlark', 'no');
  });
  it('each engineer in a list keeps its own branch', () => {
    const asked = ['software engineers', 'mechanical engineers'];
    for (const t of ['Software Engineer', 'Mechanical Engineer'])
      expectBoth(asked, `${t} @ Dunlark`, 'strong');
    expectBoth(asked, 'Civil Engineer @ Dunlark', 'no');
    expectBoth(['engineers', 'software engineers'], 'Civil Engineer @ Dunlark', 'strong');
    for (const way of WAYS) {
      const mixed = { [way]: ['senior software engineers', 'product managers'] } as RoleSpec;
      expect(band(mixed, person('Senior Civil Engineer @ Dunlark'))).toBe('no');
      expect(band(mixed, person('Senior Software Engineer @ Dunlark'))).toBe('strong');
    }
  });
  it.each([
    ...['Water Resources', 'Food', 'Packaging', 'Textile', 'Ceramic', 'Metallurgical', 'Welding', 'Plastics'],
    ...['Forest', 'Ocean', 'Naval', 'Rail', 'Highway', 'Transportation', 'Sanitary'],
  ])('%s Engineer is no software engineer', (branch) => {
    expect(isOtherEngineering(`${branch} Engineer`)).toBe(true);
    expectBoth('software engineers', `${branch} Engineer @ Dunlark`, 'no');
  });
  it('abbreviations', () => {
    for (const [short, long] of [
      ['SDR', 'Sales Development Representative'],
      ['BDR', 'Business Development Representative'],
      ['RN', 'Registered Nurse'],
    ] as const) {
      expectBoth(`${short}s`, `${long} @ Dunlark`, 'strong');
      expectBoth(`${long.toLowerCase()}s`, `${short} @ Dunlark`, 'strong');
    }
    expectBoth('nurses', 'RN @ Dunlark', 'strong');
    expectBoth('account executives', 'AE @ Dunlark', 'strong');
    expectBoth('account executives', 'AE, Enterprise @ Dunlark', 'strong');
    expectBoth('account executives', 'Aerospace AE Systems @ Dunlark', 'no');
  });
  it('a second lint changes nothing', () => {
    for (const words of [
      ['directors', 'engineers'],
      ['people in marketing', 'data scientists', 'legal people'],
      ['engineering leaders'],
      ['engineering leaders', 'designers'],
      ['seniors'],
      ['PhDs'],
      ['software engineers', 'mechanical engineers'],
      ['technical founders', 'lawyers'],
      ['executives'],
      ['executives', 'engineers'],
      ['directors', 'VPs'],
      ['founders', 'directors'],
      ['engineering leaders', 'HR people'],
      ['senior engineers', 'HR people'],
      ['tech people'],
      ['head of people'],
      ['people team'],
    ])
      for (const way of WAYS) {
        const once = lint({ [way]: words } as RoleSpec);
        expect(lintSpec(once).spec.positions).toEqual(once.positions);
      }
  });
});

describe('a role that asks for something never fits someone by default', () => {
  const said: string[][] = [
    ...['directors', 'VPs', 'managers', 'interns', 'executives', 'partners', 'principals', 'associates'].map(
      (w) => [w],
    ),
    ...['leads', 'heads', 'analysts', 'senior', 'staff', 'officers', 'chiefs', 'leaders', 'leadership'].map(
      (w) => [w],
    ),
    ...['people', 'some people', 'anyone', 'people in', 'folks', 'workers', 'professionals', 'team'].map(
      (w) => [w],
    ),
    ...['tech people', 'people in tech', 'zorbists', 'people in zorbing', '!!', '...', 'of', 'the'].map(
      (w) => [w],
    ),
    ...['constructor', 'C-suite', 'head of', 'VP of people', 'seniors', 'class of 2027', 'PhDs', 'MDs'].map(
      (w) => [w],
    ),
    ['directors', 'VPs'],
    ['managers', 'interns'],
    ['partners', 'principals'],
    ['directors', 'partners'],
    ['directors', 'directors'],
    ['executives', 'directors'],
    ['associates', 'analysts', 'managers'],
    ['founders', 'directors'],
    ['founders', 'VPs', 'managers'],
    ['founders', 'partners'],
    ['founders', 'zorbists'],
    ['directors', 'engineers'],
    ['directors', 'zorbists'],
    ['directors', 'people'],
    ['people in tech', 'VPs'],
    ['tech people', 'people'],
    ['leaders', 'managers'],
    ['engineering leaders', 'directors'],
    ['senior engineers', 'managers'],
    ['!!', 'directors'],
    ['!!', '??'],
    ['PhDs', 'directors'],
    ['seniors', 'managers'],
  ];
  const others = ['Barista', 'Nurse', 'Teacher'].map((t) => person(`${t} @ Dunlark`));
  const none = (role: RoleSpec) =>
    runSpec(lint(role), others, ctx)
      .rows.filter((r) => r.band !== 'no')
      .map((r) => r.id);
  it.each(said)('%s %s %s', (...words) => {
    const list = words.filter((w) => typeof w === 'string');
    for (const way of WAYS) {
      expect(none({ [way]: list } as RoleSpec)).toEqual([]);
      expect(none({ [way]: list, founder: true } as RoleSpec)).toEqual([]);
      expect(none({ [way]: list, seniority: ['vp'] } as RoleSpec)).toEqual([]);
    }
    expect(none({ families: ['engineering'], titles: list })).toEqual([]);
  });
  it('words to rule out still leave everyone else', () => {
    expect(none({ exceptTitles: ['nurse'] })).toHaveLength(2);
  });
});

describe('titles read outside search', () => {
  it('a software development manager is an engineering manager', () => {
    expect(readTitle('Software Development Manager')).toMatchObject({
      families: ['engineering'],
      seniority: 'manager',
    });
  });
  it('a clinical job is in health care and in its own work', () => {
    expect(readTitle('Clinical Data Manager').families.sort()).toEqual(['data_ml', 'healthcare']);
    expect(readTitle('Clinical Operations Manager').families).toEqual(
      expect.arrayContaining(['operations', 'healthcare']),
    );
    expect(isOtherEngineering('Clinical Engineer')).toBe(true);
  });
});
