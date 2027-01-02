import { describe, expect, it } from 'vitest';
import {
  buildFactsIndex,
  buildPersonDoc,
  lintSpec,
  type QuerySpec,
  runSpec,
  type SearchContext,
} from '../search/index';
import { askedJobs, couldBeTitle, readTitle } from '../search/titles';

/** One ask said many ways finds the same people. Every person, title and company here is invented. */
const off = { connected: false };
const ctx = {
  facts: buildFactsIndex([]),
  schools: { lookup: () => undefined, namesOf: () => [] },
  rel: () => undefined,
  channels: { email: off, meeting: off, text: off, linkedin: off },
  mySchools: [],
  now: Date.parse('2027-01-01'),
} as unknown as SearchContext;
const person = (title: string) =>
  buildPersonDoc(
    {
      id: title,
      displayName: 'Wren Talloway',
      headline: `${title} @ Corvant`,
      currentTitle: title,
      currentOrganizationRaw: 'Corvant',
      tags: [],
    } as never,
    [],
    { isSchool: () => undefined } as never,
  );
type Role = Record<string, unknown>;
/** Who an ask finds, each with how surely: "strong: Designer". */
function found(role: Role, titles: string[] = PEOPLE): string[] {
  const { spec } = lintSpec({ ask: 'x', positions: [{ role }] } as unknown as QuerySpec);
  if (!spec.positions?.length) return [];
  return runSpec(spec, titles.map(docOf), ctx, { limit: 500 } as never)
    .rows.filter((r) => r.band === 'strong' || r.band === 'likely')
    .map((r) => `${r.band}: ${r.id}`)
    .sort();
}
const docs = new Map<string, ReturnType<typeof person>>();
const docOf = (t: string) => docs.get(t) ?? docs.set(t, person(t)).get(t)!;
const band = (role: Role, title: string) => found(role, [title])[0]?.split(':')[0] ?? 'no';
const WAYS = ['families', 'titles'] as const;

const PEOPLE = [
  'Software Engineer',
  'SWE',
  'Backend Engineer',
  'iOS Engineer',
  'Android Developer',
  'Mechanical Engineer',
  'Engineering Manager',
  'Director of Engineering',
  'Data Scientist',
  'Data Analyst',
  'Machine Learning Engineer',
  'Research Scientist',
  'Research Assistant',
  'Product Manager',
  'Head of Product',
  'Product Designer',
  'UX Designer',
  'Account Executive',
  'Sales Manager',
  'VP of Sales',
  'Partnerships Manager',
  'Business Development Manager',
  'Marketing Manager',
  'Head of Marketing',
  'Communications Manager',
  'PR Manager',
  'Public Relations Specialist',
  'Growth Lead',
  'Operations Manager',
  'Chief of Staff',
  'Financial Analyst',
  'Accountant',
  'Director of Finance',
  'Investor',
  'Angel Investor',
  'Venture Capital Associate',
  'Consultant',
  'Investment Banker',
  'Banking Manager',
  'Lawyer',
  'Legal Counsel',
  'Recruiter',
  'HR Manager',
  'VP of People',
  'Customer Success Manager',
  'Teacher',
  'Professor',
  'Lecturer',
  'Physician',
  'Registered Nurse',
  'Policy Analyst',
  'Journalist',
  'Editor',
  'Biologist',
  'Real Estate Agent',
  'Head of Strategy',
  'Security Engineer',
  'Founder',
  'Founder, Engineer',
  'Student',
  'Barista',
]; // prettier-ignore

const FIELDS = [
  'engineering',
  'software',
  'product',
  'design',
  'ux',
  'sales',
  'partnerships',
  'business development',
  'marketing',
  'comms',
  'pr',
  'growth',
  'operations',
  'finance',
  'accounting',
  'vc',
  'investing',
  'consulting',
  'banking',
  'legal',
  'law',
  'hr',
  'recruiting',
  'customer success',
  'research',
  'data',
  'ai',
  'machine learning',
  'healthcare',
  'nursing',
  'education',
  'policy',
  'journalism',
  'media',
  'real estate',
  'biotech',
  'mobile',
  'backend',
  'teaching',
  'strategy',
  'security',
]; // prettier-ignore
const JOBS: [string, string][] = [
  ['engineer', 'engineers'],
  ['software engineer', 'software engineers'],
  ['developer', 'developers'],
  ['coder', 'coders'],
  ['mobile engineer', 'mobile engineers'],
  ['data scientist', 'data scientists'],
  ['pm', 'pms'],
  ['designer', 'designers'],
  ['marketer', 'marketers'],
  ['accountant', 'accountants'],
  ['investor', 'investors'],
  ['seed investor', 'seed investors'],
  ['consultant', 'consultants'],
  ['banker', 'bankers'],
  ['lawyer', 'lawyers'],
  ['recruiter', 'recruiters'],
  ['doctor', 'doctors'],
  ['nurse', 'nurses'],
  ['professor', 'professors'],
  ['journalist', 'journalists'],
  ['founder', 'founders'],
]; // prettier-ignore
const AFTER = [
  'people',
  'folks',
  'guys',
  'pros',
  'experts',
  'bros',
  'talent',
  'professionals',
  'workers',
  'staff',
  'team',
  'person',
  'types',
]; // prettier-ignore
const BEFORE = [
  'people in',
  'people doing',
  'people who work in',
  'folks in',
  'anyone in',
  'someone in',
  'those in',
  'who works in',
]; // prettier-ignore

describe('the words that only say people change nothing', () => {
  for (const way of WAYS)
    it.each([...FIELDS, ...JOBS.map(([one]) => one)])(`%s (${way})`, (word) => {
      const plain = found({ [way]: [word] });
      expect(plain.length, `"${word}" finds someone`).toBeGreaterThan(0);
      for (const said of [...AFTER.map((s) => `${word} ${s}`), ...BEFORE.map((p) => `${p} ${word}`)])
        expect([said, found({ [way]: [said] })]).toEqual([said, plain]);
    });
  it.each(JOBS)('%s and %s are the same ask', (one, many) => {
    for (const way of WAYS) expect(found({ [way]: [many] })).toEqual(found({ [way]: [one] }));
  });
});

describe('several jobs in one entry are anyone in one of them', { timeout: 60_000 }, () => {
  const sum = (way: string, words: string[]) => {
    const best = new Map<string, string>();
    for (const w of words)
      for (const f of found({ [way]: [w] })) {
        const [b, t] = f.split(': ') as [string, string];
        if (best.get(t) !== 'strong') best.set(t, b);
      }
    return [...best].map(([t, b]) => `${b}: ${t}`).sort();
  };
  const LISTED = [
    'engineering',
    'pms',
    'design',
    'sales',
    'marketing',
    'finance',
    'consulting',
    'doctors',
    'nurses',
    'founders',
    'investors',
    'lawyers',
    'data scientists',
    'research',
    'hr',
  ]; // prettier-ignore
  const JOINED: [string, (a: string, b: string) => string][] = [
    ['and', (a, b) => `${a} and ${b}`],
    ['or', (a, b) => `${a} or ${b}`],
    ['a comma', (a, b) => `${a}, ${b}`],
    ['a slash', (a, b) => `${a}/${b}`],
    ['an ampersand', (a, b) => `${a} & ${b}`],
    ['people in', (a, b) => `people in ${a} and ${b}`],
  ];
  for (const way of WAYS)
    it.each(JOINED)(`joined by %s (${way})`, (_, join) => {
      for (const a of LISTED)
        for (const b of LISTED)
          if (a !== b)
            expect([join(a, b), found({ [way]: [join(a, b)] })]).toEqual([join(a, b), sum(way, [a, b])]);
    });
  it('three of them', () => {
    for (const way of WAYS)
      expect(found({ [way]: ['engineers, designers and PMs'] })).toEqual(
        sum(way, ['engineers', 'designers', 'PMs']),
      );
  });
  it.each([
    ['software engineers and PMs', ['software engineers', 'PMs']],
    ['founders and engineers', ['founders', 'engineers']],
    ['doctor or nurse', ['doctor', 'nurse']],
    ['sales and marketing managers', ['sales managers', 'marketing managers']],
    ['mechanical and electrical engineers', ['mechanical engineers', 'electrical engineers']],
    ['head of sales and marketing', ['head of sales', 'head of marketing']],
    ['founder & CEO', ['founder & CEO']],
    ['chief of staff', ['chief of staff']],
    ['PMs who used to be engineers', ['PMs', 'engineers']],
  ])('%s', (said, jobs) => {
    expect(askedJobs(said)).toEqual(jobs);
  });
  it('the head of two fields is the head of either, and of both', () => {
    for (const way of WAYS) {
      for (const t of ['Head of Sales', 'Director of Marketing', 'Head of Sales and Marketing'])
        expect(band({ [way]: ['head of sales and marketing'] }, t)).toBe('strong');
      expect(band({ [way]: ['VP of sales and marketing'] }, 'VP of Sales & Marketing')).toBe('strong');
      expect(band({ [way]: ['head of sales and marketing'] }, 'Marketing Manager')).toBe('no');
    }
  });
  it('"who are" asks for both, when one of them is founding', () => {
    for (const way of WAYS)
      for (const said of ['founders who are engineers', 'engineers who are founders'])
        expect(found({ [way]: [said] })).toEqual(['strong: Founder, Engineer']);
  });
});

describe('words no title is written in are the kinds of work they name', () => {
  it.each(['marketing wizards', 'marketing nerds', 'marketing geeks'])('%s', (said) => {
    for (const way of WAYS) expect(found({ [way]: [said] })).toEqual(found({ [way]: ['marketing'] }));
  });
  it.each([
    ['student leaders', 'student'],
    ['PM managers', 'product'],
    ['product manager managers', 'product'],
  ])('a level no one has on that job: %s', (said, work) => {
    const plain = found({ families: [work] });
    expect(plain.length).toBeGreaterThan(0);
    for (const way of WAYS) expect(found({ [way]: [said] })).toEqual(plain);
  });
  it('a subject that is no kind of work is asked of its students', () => {
    for (const way of WAYS) {
      expect(band({ [way]: ['CS'] }, 'CS Student')).toBe('strong');
      expect(band({ [way]: ['computer science'] }, 'Computer Science Student')).toBe('strong');
      expect(band({ [way]: ['marketing'] }, 'Marketing Student')).toBe('no');
    }
  });
  it('beside another job, each is asked for', () => {
    for (const way of WAYS)
      for (const t of ['Marketing Manager', 'Lawyer'])
        expect([way, t, band({ [way]: ['marketing wizards', 'lawyers'] }, t)]).toEqual([way, t, 'strong']);
  });
  it('a title someone could have stays the one job', () => {
    for (const t of [
      'quantum engineers',
      'machine learning',
      'growth hackers',
      'VP people',
      'people analytics',
      'data science',
    ])
      expect([t, couldBeTitle(t)]).toEqual([t, true]);
    expect(found({ families: ['quantum engineers'] })).toEqual([]);
  });
});

describe('other names for a job', () => {
  it.each([
    ['VC investor', 'Angel Investor'],
    ['venture investor', 'Venture Capital Associate'],
    ['startup investors', 'Investor'],
    ['comms people', 'Communications Manager'],
    ['PR people', 'Public Relations Specialist'],
    ['faculty', 'Professor'],
    ['faculty', 'Lecturer'],
    ['mobile engineers', 'iOS Engineer'],
    ['mobile engineers', 'Android Developer'],
    ['coders', 'Software Engineer'],
    ['biz dev', 'Business Development Manager'],
    ['finance bros', 'Financial Analyst'],
    ['senior devs', 'Senior Software Engineer'],
  ])('%s: %s', (said, title) => {
    for (const way of WAYS) expect(band({ [way]: [said] }, title)).toBe('strong');
  });
  it('an iOS engineer is a mobile engineer, and not the reverse', () => {
    expect(band({ families: ['iOS engineers'] }, 'Android Developer')).not.toBe('strong');
  });
});

describe('a level beside a field', () => {
  it.each([
    ['VP people', 'VP People', 'strong'],
    ['VP people', 'VP, People & Culture', 'strong'],
    ['VP people', 'VP of Sales', 'no'],
    ['finance directors', 'Director of Financial Planning', 'likely'],
    ['finance directors', 'Director, FP&A', 'likely'],
    ['finance directors', 'Director of Finance', 'strong'],
    ['AI directors', 'Director of Data Science', 'likely'],
    ['AI directors', 'Data Scientist', 'no'],
    ['HR leads', 'Lead Recruiter', 'likely'],
    ['software VPs', 'VP of Engineering', 'likely'],
    ['UX leaders', 'Head of Design', 'strong'],
    ['banking leaders', 'Head of Banking', 'strong'],
    ['HR leaders', 'VP, People & Culture', 'likely'],
    ['finance leaders', 'Director of Financial Planning', 'likely'],
    ['finance leaders', 'Financial Analyst', 'no'],
    ['chief engineers', 'CTO', 'likely'],
    ['chief marketing officers', 'CMO', 'strong'],
    ['chief engineers', 'Chief Engineer', 'strong'],
    ['chief engineers', 'Software Engineer', 'no'],
    ['chief designers', 'Design Partner', 'no'],
    ['junior analysts', 'Junior Analyst', 'strong'],
    // a title that says no level is somewhere in the middle
    ['junior analysts', 'Analyst', 'no'],
    ['interns', 'Marketing Intern', 'strong'],
    ['interns', 'Internship Coordinator', 'no'],
    ['president', 'President', 'strong'],
    ['presidents', 'President', 'strong'],
    ['president', 'Vice President', 'no'],
    ['presidents', 'Vice President, Sales', 'no'],
    ['vice presidents', 'Vice President', 'strong'],
    ['people who are directors', 'Director of Sales', 'strong'],
  ])('%s: %s is %s', (said, title, want) => {
    for (const way of WAYS) expect([way, band({ [way]: [said] }, title)]).toEqual([way, want]);
  });
});

describe('a level and a word for people is everyone at that level', () => {
  const AT = [
    ...PEOPLE,
    'Marketing Intern',
    'Recruiter Intern',
    'People Manager',
    'Lead Designer',
    'Senior Accountant',
    'Junior Analyst',
    'Director of People',
    'Head of People',
    'Chief People Officer',
  ]; // prettier-ignore
  it.each(['intern', 'manager', 'lead', 'senior', 'junior', 'VP', 'director'])('%s', (level) => {
    for (const way of WAYS) {
      const plain = found({ [way]: [level] }, AT);
      expect(plain.length).toBeGreaterThan(0);
      const words = ['folks', 'guys', 'talent', 'pros', ...(/VP|director/.test(level) ? [] : ['people'])];
      const many = /senior|junior/.test(level) ? [] : [`${level}s folks`, `${level}s people`];
      for (const said of [...words.map((w) => `${level} ${w}`), ...many])
        expect([said, found({ [way]: [said] }, AT)]).toEqual([said, plain]);
    }
  });
  it.each(['VP people', 'SVP people', 'head people', 'director people', 'chief people officer'])(
    '%s runs the People team',
    (said) => {
      for (const way of WAYS) {
        const who = found({ [way]: [said] }, AT);
        expect(who.some((f) => /^strong: .*People/.test(f))).toBe(true);
        expect(who.filter((f) => !/People|HR|Recruit/.test(f))).toEqual([]);
      }
    },
  );
});

describe('words that rule people out are read where the title names the job', () => {
  const ask = {
    families: ['software engineers'],
    exceptTitles: ['manager', 'director', 'head', 'VP', 'analytics', 'sales', 'solutions', 'intern'],
  };
  it.each([
    'Software Engineer, Analytics',
    'Software Engineer, Sales Platform',
    'Software Engineer, ex-Director',
    'Engineer, Head of Platform',
    'Software Engineer II, Sales Cloud',
    'Senior Software Engineer, Solutions',
    'Software Engineer (Analytics)',
    'Software Engineer | Sales Tools',
    'Software Engineer - Analytics',
  ])('%s stays', (t) => expect(band(ask, t)).toBe('strong'));
  it.each([
    'Engineering Manager',
    'Manager, Software Engineering',
    'VP, Engineering',
    'Analytics Engineer',
    'Sales Engineer',
    'Solutions Engineer',
    'Software Engineer, Intern',
  ])('%s is out', (t) => expect(band(ask, t)).toBe('no'));
});

describe('what a title only mentions', () => {
  it('a job they left, in brackets, is not the one they have', () => {
    for (const way of WAYS)
      expect(band({ [way]: ['VPs of engineering'] }, 'Software Engineer (ex-VP at Corvant)')).toBe('no');
    expect(readTitle('Software Engineer (ex-VP at Corvant)').seniority).toBe('mid');
  });
  it.each(['Director of Undergraduate Studies', 'Student Advisor', 'Dean of Students'])(
    'students are not the %s',
    (t) => {
      for (const way of WAYS)
        for (const said of ['students', 'undergrads'])
          expect([said, band({ [way]: [said] }, t)]).toEqual([said, 'no']);
    },
  );
});

describe('a role that asks for nothing finds nobody', () => {
  it.each([[{ seniority: ['foo'] }], [{ families: ['  '] }], [{ titles: ['', ' '] }]])('%j', (role) => {
    expect(found(role)).toEqual([]);
    expect(lintSpec({ ask: 'x', positions: [{ role }] } as unknown as QuerySpec).error).toBe('empty');
  });
  it('a level nobody knows is said', () => {
    const r = lintSpec({
      ask: 'x',
      positions: [{ role: { families: ['sales'], seniority: ['foo'] } }],
    } as unknown as QuerySpec);
    expect(r.notes).toContain('"foo" is not a level the search knows');
  });
});

describe('a list of jobs is everyone in any of them', { timeout: 60_000 }, () => {
  const ASKS = [
    'chief of staff',
    'head of growth',
    'head of people',
    'VP of sales',
    'director of operations',
    'head of marketing',
    'staff engineer',
    'principal engineer',
    'senior engineer',
    'senior designer',
    'junior analyst',
    'engineering manager',
    'product lead',
    'sales manager',
    'chief engineer',
    'VP people',
    'engineering leaders',
    'intern',
    'manager',
    'director',
    'VP',
    'founder',
    'CEO',
    'CTO',
    'COO',
    'partner',
    'associate',
    'principal',
    'analyst',
    'financial analyst',
    'recruiter',
    'nurse',
    'teacher',
    'PM',
    'designer',
    'UX designer',
    'engineer',
    'software engineer',
    'mechanical engineer',
    'data scientist',
    'account executive',
    'SDR',
    'consultant',
    'investor',
    'angel investor',
    'lawyer',
    'professor',
    'PhD student',
    'student',
    'MBA',
    'accountant',
    'marketer',
    'journalist',
    'researcher',
    'operations manager',
  ]; // prettier-ignore
  const AT = [
    ...new Set([
      ...PEOPLE,
      'Chief of Staff',
      'Analyst',
      'Junior Analyst',
      'CEO',
      'COO',
      'CTO',
      'CFO',
      'Founding Engineer & CTO',
      'Founder & CEO',
      'Director of Operations',
      'Head of Growth',
      'Head of People',
      'Designer',
      'Senior Designer',
      'Staff Engineer',
      'Principal Engineer',
      'Senior Software Engineer',
      'Chief Engineer',
      'Product Lead',
      'Software Engineer Intern',
      'Marketing Intern',
      'Partner',
      'Associate',
      'Principal',
      'General Partner',
      'Sales Development Representative',
      'SDR',
      'VP of Engineering',
      'Director of Sales',
      'PhD Student',
      'PhD Candidate',
      'MBA Candidate',
      'CS Student',
      'Senior Consultant',
      'Senior Accountant',
      'Head of Sales and Marketing',
      'Attorney',
      'Paralegal',
      'Operations Analyst',
      'Vice President',
    ]),
  ]; // prettier-ignore
  const memo = new Map<string, string[]>();
  const alone = (way: string, w: string) => {
    const k = `${way} ${w}`;
    return memo.get(k) ?? memo.set(k, found({ [way]: [w] }, AT)).get(k)!;
  };
  const union = (way: string, words: string[]) => {
    const best = new Map<string, string>();
    for (const f of words.flatMap((w) => alone(way, w))) {
      const [b, t] = f.split(': ') as [string, string];
      if (best.get(t) !== 'strong') best.set(t, b);
    }
    return [...best].map(([t, b]) => `${b}: ${t}`).sort();
  };
  const JOINERS = [' and ', ' or ', ', ', ' / ', ' & '];
  /** "Founder & CEO" and "founder / CEO" are one person's title, not two jobs. */
  const oneTitle = (a: string, b: string, j: string) =>
    /[&/]/.test(j) && [a, b].includes('founder') && /^(?:CEO|CTO|COO|partner)$/.test(a === 'founder' ? b : a);

  it.each(ASKS)('%s finds someone alone', (a) => {
    for (const way of WAYS) expect(alone(way, a).length).toBeGreaterThan(0);
  });
  it.each(ASKS)('%s beside every other job', (a) => {
    const wrong: string[] = [];
    for (const way of WAYS)
      for (const b of ASKS) {
        if (a === b) continue;
        const want = union(way, [a, b]).join('; ');
        const check = (entries: string[]) => {
          const got = found({ [way]: entries }, AT).join('; ');
          if (got !== want) wrong.push(`${way} ${JSON.stringify(entries)}\n  found ${got}\n  not ${want}`);
        };
        check([a, b]);
        for (const j of JOINERS) if (!oneTitle(a, b, j)) check([`${a}${j}${b}`]);
      }
    expect(wrong).toEqual([]);
  });
  it('three of them', () => {
    for (const way of WAYS)
      for (let i = 0; i < ASKS.length; i++) {
        const three = [ASKS[i]!, ASKS[(i * 7 + 3) % ASKS.length]!, ASKS[(i * 11 + 5) % ASKS.length]!];
        if (new Set(three).size < 3) continue;
        const want = union(way, three);
        const [a, b, c] = three;
        for (const entries of [three, [`${a}, ${b} and ${c}`], [`${a}, ${b}, or ${c}`], [`${a} or ${b}`, c!]])
          expect([entries, found({ [way]: entries }, AT)]).toEqual([entries, want]);
      }
  });
  it.each([
    ['chiefs of staff or analysts', ['chiefs of staff', 'analysts']],
    ['chief of staff and founders', ['chief of staff', 'founders']],
    ['heads of growth or PMs', ['heads of growth', 'PMs']],
    ['VP of sales or account executives', ['VP of sales', 'account executives']],
    ['VPs of sales or heads of growth', ['VPs of sales', 'heads of growth']],
    ['VP of product or design', ['VP of product', 'VP of design']],
    ['directors of sales and marketing', ['directors of sales', 'directors of marketing']],
  ])('%s', (said, jobs) => {
    expect(askedJobs(said)).toEqual(jobs);
    for (const way of WAYS) expect(found({ [way]: [said] }, AT)).toEqual(union(way, jobs));
  });
  it('chiefs of staff and analysts, by name', () => {
    const who = ['Analyst', 'Chief of Staff', 'Data Analyst', 'Financial Analyst'];
    const among = [...who, 'CEO', 'COO', 'VP of Sales', 'Operations Manager', 'Director of Operations'];
    for (const way of WAYS)
      for (const entries of [['chiefs of staff', 'analysts'], ['chiefs of staff or analysts']])
        expect(found({ [way]: entries }, among)).toEqual(who.map((t) => `strong: ${t}`));
  });
});

describe('words that start alike are other lines of work', () => {
  it.each([
    ['physicians', 'Physical Therapist'],
    ['physicians', 'Physicist'],
    ['physicists', 'Physician'],
    ['security analysts', 'Securities Analyst'],
    ['securities analysts', 'Security Analyst'],
    ['security analysts', 'Securities Trader'],
    ['investors', 'Private Investigator'],
    ['investigators', 'Investor'],
    ['investment bankers', 'Investigator'],
    ['policy analysts', 'Police Officer'],
    ['police officers', 'Policy Analyst'],
    ['communications managers', 'Community Manager'],
    ['community managers', 'Communications Manager'],
    ['product managers', 'Production Manager'],
    ['production managers', 'Product Manager'],
    ['producers', 'Product Manager'],
    ['developers', 'Business Development Manager'],
    ['business development', 'Developer Advocate'],
    ['software architects', 'Landscape Architect'],
    ['software architects', 'Architect'],
    ['landscape architects', 'Software Architect'],
    ['counselors', 'General Counsel'],
    ['counsel', 'School Counselor'],
    ['account executives', 'Accountant'],
    ['accountants', 'Account Executive'],
    ['designers', 'Mechanical Design Engineer'],
    ['analytics engineers', 'Financial Analyst'],
  ])('%s: no %s', (said, title) => {
    for (const way of WAYS) expect([way, band({ [way]: [said] }, title)]).not.toEqual([way, 'strong']);
    if (said !== 'designers') for (const way of WAYS) expect(band({ [way]: [said] }, title)).toBe('no');
  });
  it.each([
    ['physicians', 'Resident Physician', 'strong'],
    ['accountants', 'Accounting Manager', 'likely'],
    ['researchers', 'Research Scientist', 'strong'],
  ])('%s: %s is %s', (said, title, want) => {
    for (const way of WAYS) expect(band({ [way]: [said] }, title)).toBe(want);
  });
});

describe('two kinds of one job in a title are both', () => {
  it.each([
    ['UI designers', 'UI/UX Designer', 'strong'],
    ['UX designers', 'UI/UX Designer', 'strong'],
    ['frontend engineers', 'Frontend/Backend Engineer', 'strong'],
    ['backend engineers', 'Frontend / Backend Engineer', 'strong'],
    ['sales managers', 'Sales/Marketing Manager', 'strong'],
    ['marketing managers', 'Sales/Marketing Manager', 'strong'],
    ['AI engineers', 'AI/ML Engineer', 'strong'],
    ['ML engineers', 'AI/ML Engineer', 'strong'],
    // near enough to be who was meant
    ['UI designers', 'UX Designer', 'likely'],
    ['UI designers', 'Product Designer', 'likely'],
    ['UX designers', 'Product Designer', 'likely'],
    ['product designers', 'UX Designer', 'likely'],
    ['UI designers', 'Graphic Designer', 'no'],
    ['senior UX designers', 'Senior Product Designer', 'likely'],
    ['senior UX designers', 'Product Designer', 'no'],
  ])('%s: %s is %s', (said, title, want) => {
    for (const way of WAYS) expect([way, band({ [way]: [said] }, title)]).toEqual([way, want]);
  });
});

describe('the head of a field is whoever leads it', () => {
  it.each([
    [
      'marketing',
      ['Head of Marketing', 'VP of Marketing', 'CMO', 'Chief Marketing Officer', 'Director of Marketing'],
      'Marketing Manager',
    ],
    ['sales', ['Head of Sales', 'VP of Sales', 'CRO', 'Director of Sales'], 'Sales Manager'],
    [
      'product',
      ['Head of Product', 'VP of Product', 'Chief Product Officer', 'Director of Product'],
      'Product Manager',
    ],
    [
      'engineering',
      ['Head of Engineering', 'VP, Engineering', 'CTO', 'Director of Engineering'],
      'Engineering Manager',
    ],
    [
      'design',
      ['Head of Design', 'VP of Design', 'Chief Design Officer', 'Director of Design'],
      'Product Designer',
    ],
    [
      'growth',
      ['Head of Growth', 'VP Growth', 'Chief Growth Officer', 'Director of Growth'],
      'Growth Manager',
    ],
    [
      'people',
      ['Head of People', 'VP of People', 'Chief People Officer', 'Director of People'],
      'People Partner',
    ],
  ] as [string, string[], string][])('%s', (field, who, below) => {
    for (const way of WAYS)
      for (const said of [`head of ${field}`, `heads of ${field}`]) {
        for (const t of who) expect([said, t, band({ [way]: [said] }, t)]).toEqual([said, t, 'strong']);
        expect([said, below, band({ [way]: [said] }, below)]).toEqual([said, below, 'no']);
        expect(band({ [way]: [said] }, 'CFO')).toBe('no');
      }
  }); // prettier-ignore
  it('a VP asked for is only a VP', () => {
    for (const way of WAYS) expect(band({ [way]: ['VP of marketing'] }, 'CMO')).toBe('no');
  });
});

describe('a word asked for alone is that job, not one that only has the word', () => {
  const INTERNS = ['SWE Intern', 'Marketing Intern', 'IB Summer Analyst', 'Summer Associate'];
  it.each([
    ['interns', INTERNS],
    ['summer interns', INTERNS],
    ['summer analysts', ['IB Summer Analyst']],
    ['summer associates', ['Summer Associate']],
  ])('%s', (said, who) => {
    for (const way of WAYS)
      expect(found({ [way]: [said] }, [...INTERNS, 'Financial Analyst', 'Associate'])).toEqual(
        who.map((t) => `strong: ${t}`).sort(),
      );
  });
  it.each(['Partner', 'General Partner', 'Managing Partner', 'Tax Partner', 'Partner, Corporate'])(
    'partners: %s',
    (t) => {
      for (const way of WAYS) expect(band({ [way]: ['partners'] }, t)).toBe('strong');
    },
  );
  it.each([
    'HR Business Partner',
    'People Partner',
    'Talent Partner',
    'Design Partner',
    'Channel Partner Manager',
    'Alliance Partner Manager',
    'Partnerships Manager',
    'Partnerships Lead',
  ])('partners: no %s', (t) => {
    for (const way of WAYS)
      for (const said of [['partners'], ['investors', 'partners']])
        expect(band({ [way]: said }, t)).toBe('no');
  }); // prettier-ignore
  it.each([
    'Associate',
    'Associate Attorney',
    'Private Equity Associate',
    'Equity Research Associate',
    'Associate, Investment Banking',
    'Marketing Associate',
  ])('associates: %s', (t) => {
    for (const way of WAYS) expect(band({ [way]: ['associates'] }, t)).toBe('strong');
  }); // prettier-ignore
  it.each([
    'Sales Associate',
    'Store Associate',
    'Associate Product Manager',
    'Associate Professor',
    'Associate Director',
    'Associate Consultant',
    'Research Associate',
    'Summer Associate',
  ])('associates: no %s', (t) => {
    for (const way of WAYS)
      for (const said of [['associates'], ['lawyers', 'associates']])
        expect(band({ [way]: said }, t)).toBe('no');
  }); // prettier-ignore
  it('a level alone is its word in the title, alone and in a list', () => {
    const AT = [
      'Director of Sales',
      'Head of Talent',
      'VP of Sales',
      'Sales Manager',
      'Chief Financial Officer',
      'Marketing Intern',
      'Barista',
    ]; // prettier-ignore
    const LEVELS: [string, string][] = [
      ['director', 'Director of Sales'],
      ['head', 'Head of Talent'],
      ['VP', 'VP of Sales'],
      ['manager', 'Sales Manager'],
      ['chief', 'Chief Financial Officer'],
      ['intern', 'Marketing Intern'],
    ];
    for (const way of WAYS)
      for (const [a, who] of LEVELS) {
        for (const said of [a, `${a}s`]) expect(found({ [way]: [said] }, AT)).toEqual([`strong: ${who}`]);
        for (const [b, other] of LEVELS)
          if (a !== b)
            expect(found({ [way]: [`${a}s`, `${b}s`] }, AT)).toEqual(
              [`strong: ${who}`, `strong: ${other}`].sort(),
            );
      }
  });
});

describe('a word the search did not use is said', () => {
  const lint = (way: string, said: string) =>
    lintSpec({ ask: 'x', positions: [{ role: { [way]: [said] } }] } as unknown as QuerySpec); // prettier-ignore
  it('words left over keep the phrase as a title', () => {
    for (const way of WAYS) {
      expect(band({ [way]: ['social media people'] }, 'Social Media Coordinator')).toBe('strong');
      expect(band({ [way]: ['social media people'] }, 'Journalist')).toBe('no');
      expect(lint(way, 'social media people').notes.join()).toContain('"social"');
      expect(band({ [way]: ['growth equity people'] }, 'Head of Growth')).toBe('no');
      expect(band({ [way]: ['growth equity people'] }, 'Growth Equity Associate')).toBe('strong');
      expect(band({ [way]: ['hedge fund people'] }, 'Financial Analyst')).toBe('strong');
      expect(lint(way, 'hedge fund people').notes).toEqual([]);
      for (const said of ['healthcare execs', 'healthcare executives']) {
        for (const t of ['Chief Medical Officer', 'VP of Healthcare'])
          expect([said, t, band({ [way]: [said] }, t)]).toEqual([said, t, 'strong']);
        for (const t of ['Registered Nurse', 'Physical Therapist', 'Resident Physician'])
          expect([said, t, band({ [way]: [said] }, t)]).toEqual([said, t, 'no']);
      }
    }
  });
  it.each(['YC', 'female', 'technical', 'first-time', 'repeat', 'solo', 'startup', 'student'])(
    '%s founders',
    (word) => {
      for (const way of WAYS) {
        expect(found({ [way]: [`${word} founders`] })).toEqual(found({ [way]: ['founders'] }));
        expect(lint(way, `${word} founders`).notes.join().toLowerCase()).toContain(`"${word.toLowerCase()}"`);
      }
      expect(lint('families', 'founders').notes).toEqual([]);
    },
  );
  it.each([
    ['experienced engineers', 'engineers'],
    ['startup engineers', 'engineers'],
    ['top engineers', 'engineers'],
    ['talented designers', 'designers'],
    ['great PMs', 'PMs'],
    ['good recruiters', 'recruiters'],
    ['engineers at startups', 'engineers'],
  ])('%s are %s', (said, plain) => {
    for (const way of WAYS) {
      expect(found({ [way]: [said] })).toEqual(found({ [way]: [plain] }));
      expect(lint(way, said).notes.join()).toMatch(/left out/);
      expect(lint(way, plain).notes).toEqual([]);
    }
  });
});

describe('everyday words for who someone is', () => {
  it.each([
    ['bizops', 'Business Operations Associate', 'strong'],
    ['product marketers', 'Product Marketing Manager', 'strong'],
    ['product marketers', 'Marketing Manager', 'no'],
    ['postdocs', 'Postdoctoral Scholar', 'strong'],
    ['postdocs', 'Postdoctoral Fellow', 'strong'],
    ['postdocs', 'Postdoctoral Researcher', 'strong'],
    ['postdocs', 'PhD Candidate', 'no'],
    ['execs', 'CFO', 'strong'],
    ['execs', 'VP of Sales', 'strong'],
    ['execs', 'Sales Manager', 'no'],
    ['C-suite', 'COO', 'strong'],
    ['C-suite', 'VP of Sales', 'no'],
    ['C-suite', 'Chief of Staff', 'no'],
    ['leaders', 'CEO', 'strong'],
    ['leadership', 'VP of Sales', 'strong'],
    ['leaders', 'Head of Design', 'strong'],
    ['leaders', 'Engineering Manager', 'no'],
    ['leaders', 'People Partner', 'no'],
    ['operators', 'Operations Manager', 'likely'],
    ['operators', 'COO', 'likely'],
    ['operators', 'Machine Operator', 'no'],
    ['freelancers', 'Freelance Designer', 'strong'],
    ['freelancers', 'Independent Consultant', 'strong'],
    ['freelancers', 'Consultant', 'no'],
    ['crypto people', 'Blockchain Developer', 'likely'],
    ['people in crypto', 'Web3 Engineer', 'likely'],
    ['people in crypto', 'Software Engineer', 'no'],
    ['mid-level engineers', 'Software Engineer', 'strong'],
    ['mid-level engineers', 'Software Engineer Intern', 'no'],
    ['mid-level engineers', 'Senior Software Engineer', 'no'],
    ['mid-level data scientists', 'Data Scientist', 'strong'],
    ['mid-level data scientists', 'Senior Data Scientist', 'no'],
    ['new grad engineers', 'Junior Software Engineer', 'strong'],
    ['new grad engineers', 'Software Engineer, New Grad', 'strong'],
    ['new grad engineers', 'Senior Software Engineer', 'no'],
  ])('%s: %s is %s', (said, title, want) => {
    for (const way of WAYS) expect([way, band({ [way]: [said] }, title)]).toEqual([way, want]);
  });
});

describe('words around a job that say nothing of it', { timeout: 60_000 }, () => {
  const lint = (way: string, said: string) =>
    lintSpec({ ask: 'x', positions: [{ role: { [way]: [said] } }] } as unknown as QuerySpec).notes;
  const JOBS = [
    'engineers',
    'software engineers',
    'designers',
    'PMs',
    'recruiters',
    'founders',
    'lawyers',
    'data scientists',
    'marketers',
    'investors',
    'consultants',
    'directors',
  ]; // prettier-ignore
  const AROUND: ((x: string) => string)[] = [
    (x) => `any ${x}`,
    (x) => `some ${x}`,
    (x) => `all the ${x}`,
    (x) => `a few ${x}`,
    (x) => `other ${x}`,
    (x) => `my ${x}`,
    (x) => `${x} I know`,
    (x) => `${x} I could talk to`,
    (x) => `${x} I should meet`,
    (x) => `${x} in my network`,
    (x) => `${x} to talk to`,
    (x) => `any ${x} I know`,
    (x) => `${x} near me`,
    (x) => `${x} at big companies`,
    (x) => `${x} hiring`,
    (x) => `${x} who can help me`,
    (x) => `${x} who hire interns`,
    (x) => `${x} with startup experience`,
    (x) => `${x} that mentor students`,
  ];
  it.each(JOBS)('%s', (job) => {
    for (const way of WAYS) {
      const plain = found({ [way]: [job] });
      expect(plain.length).toBeGreaterThan(0);
      for (const [i, around] of AROUND.entries()) {
        const said = around(job);
        expect([said, found({ [way]: [said] })]).toEqual([said, plain]);
        // a clause that said something is named, and pure filler is not
        if (i < 12) expect([said, lint(way, said)]).toEqual([said, []]);
        else expect(lint(way, said).join()).toContain(said.slice(job.length + 1));
      }
    }
  });
  it('the rest of an ask is kept', () => {
    for (const way of WAYS) {
      const same = (a: string, b: string) =>
        expect([a, found({ [way]: [a] })]).toEqual([a, found({ [way]: [b] })]);
      same('engineers I know and designers', 'engineers and designers');
      same('people I know in marketing', 'people in marketing');
      same('some people who work in marketing', 'marketing');
      same('PMs who are designers', 'PMs and designers');
      same('engineers who became founders', 'engineers and founders');
      same('recruiters for SWE roles', 'recruiters');
      same('engineer friends', 'engineers');
      // a word before the job that is not known stays part of it
      for (const said of ['engineering recruiters', 'social media managers'])
        expect(
          band({ [way]: [said] }, said === 'engineering recruiters' ? 'HR Manager' : 'Brand Manager'),
        ).toBe('no');
      expect(band({ [way]: ['executive assistants to the CEO'] }, 'Executive Assistant to the CEO')).toBe(
        'strong',
      );
    }
  });
});

describe('the gate list: who an ask is and is not', () => {
  it.each([
    // a first job that has not started is an entry level one
    ['new grad software engineers', 'Incoming Software Engineer', 'strong'],
    ['entry-level engineers', 'Incoming Software Engineer', 'strong'],
    ['junior engineers', 'Incoming Software Engineer', 'strong'],
    ['junior analysts', 'Incoming Analyst', 'strong'],
    ['senior engineers', 'Incoming Software Engineer', 'no'],
    ['new grad software engineers', 'Incoming Software Engineer Intern', 'no'],
    ['interns', 'Incoming Software Engineer Intern', 'strong'],
    ['interns', 'Incoming Summer Analyst', 'strong'],
    ['interns', 'Incoming Software Engineer', 'no'],
    // a chief in the title who is someone else, and an award
    ...['CEO', 'CEOs', 'C-suite', 'leadership', 'execs', 'presidents'].flatMap((a) =>
      [
        'Executive Assistant to the CEO',
        'EA to CEO',
        'Advisor to the CEO',
        'Assistant to the President',
        'Engineer, reports to the CTO',
        'Analyst, Office of the CEO',
        "Enterprise Sales | President's Club",
        'Account Executive, Presidents Club',
        "Economics Student, Dean's List",
      ].map((t) => [a, t, 'no']),
    ),
    ['CEOs', 'Chief of Staff to the CEO', 'no'],
    ['C-suite', 'Chief of Staff to the CEO', 'no'],
    ['chiefs of staff', 'Chief of Staff to the CEO', 'strong'],
    ['CEOs', 'Founder & CEO', 'strong'],
    ['presidents', 'President', 'strong'],
    ['execs', 'President & COO', 'strong'],
    ['salespeople', "Enterprise Sales | President's Club", 'strong'],
    ['business operations', 'BizOps', 'strong'],
    ['business operations', 'BizOps Lead', 'strong'],
    ...['software people', 'people in software'].flatMap((a) => [
      [a, 'Software Engineer', 'strong'],
      [a, 'Mechanical Engineer', 'no'],
      [a, 'Civil Engineer', 'no'],
      [a, 'Chemical Engineer', 'no'],
    ]),
    ...[
      'tech recruiters',
      'technical recruiters',
      'university recruiters',
      'campus recruiters',
      'talent acquisition',
    ].flatMap((a) => [
      [a, 'Technical Recruiter', 'strong'],
      [a, 'Recruiter', 'strong'],
      [a, 'Talent Acquisition Partner', 'strong'],
      [a, 'Sourcer', 'strong'],
      [a, 'HR Manager', 'no'],
      [a, 'Chief People Officer', 'no'],
      [a, 'People Partner', 'no'],
    ]), // prettier-ignore
    ...['private equity', 'PE people', 'private equity investors'].flatMap((a) => [
      [a, 'Private Equity Associate', 'strong'],
      [a, 'Investor', 'likely'],
      [a, 'Angel Investor', 'no'],
      [a, 'Venture Partner', 'no'],
      [a, 'VC Associate', 'no'],
    ]),
    ...['venture capitalists', 'people in VC', 'VCs', 'VC investors'].flatMap((a) => [
      [a, 'VC Associate', 'strong'],
      [a, 'Investor', 'strong'],
      [a, 'Angel Investor', 'strong'],
      [a, 'Private Equity Associate', 'no'],
      [a, 'Portfolio Manager', 'no'],
    ]),
    ...['investors', 'VC and PE people'].flatMap((a) => [
      [a, 'VC Associate', 'strong'],
      [a, 'Private Equity Associate', 'strong'],
    ]),
    ...['management consultants', 'strategy consultants'].flatMap((a) => [
      [a, 'Management Consultant', 'strong'],
      [a, 'Consultant', 'strong'],
      [a, 'IT Consultant', 'no'],
    ]),
    ['consultants', 'IT Consultant', 'strong'],
    ['financial analysts', 'Senior Financial Analyst', 'strong'],
    ['financial analysts', 'CFO', 'no'],
    ['teaching assistants', 'Teaching Assistant', 'strong'],
    ['teaching assistants', 'High School Math Teacher', 'no'],
    ['designers', 'UX Researcher', 'likely'],
    ['designers and researchers', 'UX Researcher', 'strong'],
    ['UX researchers', 'UX Researcher', 'strong'],
    ['product managers', 'Technical Program Manager', 'likely'],
    ['product managers', 'Group Product Manager', 'strong'],
    ['technical program managers', 'Technical Program Manager', 'strong'],
    ['healthcare workers', 'Registered Nurse', 'strong'],
    ['healthcare workers', 'Strategy Consultant, Healthcare', 'likely'],
  ] as [string, string, string][])('%s: %s is %s', (said, title, want) => {
    for (const way of WAYS) expect([way, band({ [way]: [said] }, title)]).toEqual([way, want]);
  });
  it('a chief who is someone else gives no level', () => {
    expect(readTitle('Executive Assistant to the CEO').seniority).toBe('entry');
    expect(readTitle("Enterprise Sales | President's Club").seniority).toBe('mid');
    expect(readTitle("Enterprise Sales | President's Club").families).toEqual(['sales']);
    expect(readTitle('From Intern to CEO').seniority).not.toBe('mid');
    expect(readTitle('Vice President').seniority).toBe('vp');
  });
});
