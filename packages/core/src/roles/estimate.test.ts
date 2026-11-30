import { describe, expect, it } from 'vitest';
import {
  asJobFeatures,
  cosineOf,
  degreeNamed,
  ESTIMATE_WEIGHTS,
  estimateAll,
  estimateFit,
  fieldsAskedIn,
  idfOf,
  jobFeaturesOf,
  stemWord,
  workWords,
} from './estimate';
import { FIT_WEIGHTS } from './fit';
import { skillKey, skillsNamedIn } from './skillWords';
import type { Job, JobRequirement, RoleProfile } from './types';

// ---- a student and some postings -------------------------------------------------------------------------------------

const student = (over: Partial<RoleProfile> = {}): RoleProfile => ({
  level: 'student',
  graduation: '2028-05',
  degree: 'bachelor',
  field: 'Computer Science',
  school: 'Cornell University',
  courses: ['Operating Systems', 'Databases'],
  experience: [
    {
      title: 'Software Engineering Intern',
      org: 'Brex',
      start: '2026-06',
      end: '2026-08',
      fullTime: false,
      family: 'engineering',
      text: 'Built a reconciliation service in Go for card transactions. Wrote SQL reports for the finance team.',
    },
  ],
  projects: [{ title: 'Campus marketplace', text: 'React and Postgres marketplace used by 800 students.' }],
  skills: [
    { name: 'Go', from: 'written' },
    { name: 'SQL', from: 'written' },
    { name: 'React', from: 'written' },
    { name: 'Python', from: 'written' },
  ],
  kinds: [{ title: 'Software engineer', family: 'engineering', on: true }],
  wants: { levels: [], places: [], notPlaces: [], remote: false },
  eligibility: {},
  sources: ['resume'],
  fullTimeMonths: 0,
  ...over,
});

const job = (over: Partial<Job> = {}): Job => ({
  id: 'j1',
  source: 'greenhouse',
  externalId: '1',
  companyKey: 'ledgerline',
  companyName: 'Ledgerline',
  title: 'Software Engineer Intern',
  family: 'engineering',
  level: 'intern',
  places: ['New York, NY'],
  countries: ['US'],
  degrees: [],
  url: 'https://boards.greenhouse.io/ledgerline/jobs/1',
  firstSeenAt: '2026-11-20T00:00:00.000Z',
  ...over,
});

const SWE_POSTING = `About Ledgerline
Ledgerline builds accounting software for small businesses. We are a team of sixty.
What you'll do
- Build backend services for our payments ledger with a small team of engineers
- Write and review code, and ship features customers use every day
- Work with product and design to plan what to build next
Minimum requirements
- Pursuing a BS in Computer Science or a related field
- Experience with Go, Java or Python
- Comfortable writing SQL
Preferred qualifications
- Experience with distributed systems
- Familiarity with Kubernetes
Benefits
- Health insurance, a housing stipend and lunch. We use Excel for the lunch order.`;

const DESIGN_POSTING = `About the role
You will design the mobile onboarding for our consumer banking app.
What we're looking for
- 5+ years of experience designing consumer mobile apps
- A portfolio that shows interaction design and visual design craft
- Expert in Figma
- Experience running usability testing`;

describe('estimateFit: worked examples', () => {
  it('an engineering student and an engineering internship that asks for what they have', () => {
    const f = estimateFit(job(), SWE_POSTING, student());
    expect(f.estimated).toBe(true);
    expect(f.scale).toBe(100);
    expect(f.score).toBeGreaterThanOrEqual(70);
    expect(f.score).toBeLessThanOrEqual(ESTIMATE_WEIGHTS.ceiling.top);
    expect(f.band === 'good' || f.band === 'strong').toBe(true);
    // the same five parts, each 0 to 1, with the close read's shares
    expect(Object.keys(f.parts).sort()).toEqual(['education', 'experience', 'goals', 'level', 'skills']);
    for (const v of Object.values(f.parts)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
    expect(f.weights).toEqual(FIT_WEIGHTS.parts);
    expect(f.parts.experience).toBe(1);
    expect(f.parts.level).toBe(1);
    expect(f.parts.education).toBe(1);
    expect(f.caps).toEqual([]);
  });

  it('the same student and a senior design role: low, and capped by the years it asks for', () => {
    const f = estimateFit(
      job({ title: 'Senior Product Designer', family: 'design', level: 'senior' }),
      DESIGN_POSTING,
      student(),
    );
    expect(f.score).toBeLessThan(30);
    expect(f.band).toBe('out');
    expect(f.parts.skills).toBe(0);
    expect(f.parts.level).toBe(0);
    expect(f.caps.map((c) => c.kind)).toContain('years');
  });

  it('gives the same score for the same role and profile every time, from text or from kept features', () => {
    const a = estimateFit(job(), SWE_POSTING, student());
    const b = estimateFit(job(), SWE_POSTING, student());
    const kept = JSON.parse(JSON.stringify(jobFeaturesOf(job(), SWE_POSTING)));
    const c = estimateFit(job(), kept, student());
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });

  it('a part the listing says nothing about is left out, and the others share its weight', () => {
    const f = estimateFit(
      job({ title: 'Operations Associate', family: 'operations', level: undefined }),
      undefined,
      student({ kinds: [] }),
    );
    expect(f.parts.skills).toBeUndefined();
    expect(f.parts.education).toBeUndefined();
    expect(f.parts.goals).toBeUndefined();
    const sum = Object.values(f.weights).reduce((s, w) => s + (w ?? 0), 0);
    expect(sum).toBeCloseTo(1, 9);
    // a listing with no level: what an unlabelled role usually is for a student
    expect(f.parts.level).toBe(ESTIMATE_WEIGHTS.unsaidLevel.student);
  });

  it('a job of a family near the role counts as related experience, a far one as none', () => {
    const data = estimateFit(job({ title: 'Data Analyst Intern', family: 'data_ml' }), undefined, student());
    const design = estimateFit(
      job({ title: 'Brand Designer Intern', family: 'design' }),
      undefined,
      student(),
    );
    expect(data.parts.experience).toBeGreaterThanOrEqual(ESTIMATE_WEIGHTS.experience.nearFamily);
    expect(data.parts.experience).toBeLessThanOrEqual(ESTIMATE_WEIGHTS.experience.related);
    expect(design.parts.experience).toBeLessThan(0.3);
  });

  it('with the requirements known it reads them: where each skill is shown, and a missing must-have costs', () => {
    const reqs: JobRequirement[] = [
      { kind: 'skill', need: 'must', name: 'Go or Java', quote: 'Experience with Go, Java or Python' },
      { kind: 'skill', need: 'must', name: 'React', quote: 'React' },
      { kind: 'skill', need: 'must', name: 'Python', quote: 'Python' },
      { kind: 'skill', need: 'nice', name: 'Kubernetes', quote: 'Familiarity with Kubernetes' },
    ];
    const f = estimateFit(job(), SWE_POSTING, student(), { requirements: reqs });
    // Go in a job line 1, React in a project 0.75, Python listed 0.35, Kubernetes nowhere: (2 + 1.5 + 0.7) / 7
    expect(f.parts.skills).toBeCloseTo((2 * 1 + 2 * 0.75 + 2 * 0.35 + 0) / 7, 9);
    const missing = estimateFit(job(), SWE_POSTING, student(), {
      requirements: [...reqs, { kind: 'skill', need: 'must', name: 'Rust', quote: 'Rust' }],
    });
    expect(missing.raw).toBeLessThan(f.raw);
  });

  it('a kind of work the posting asks for is shown by a line that does it', () => {
    const reqs: JobRequirement[] = [
      { kind: 'skill', need: 'must', name: 'card reconciliation', quote: 'x', named: false },
    ];
    const f = estimateFit(job(), SWE_POSTING, student(), { requirements: reqs });
    expect(f.parts.skills).toBe(ESTIMATE_WEIGHTS.byWords.work);
  });

  it('estimateAll gives each role what estimateFit gives it', () => {
    const jobs = [
      job(),
      job({ id: 'j2', title: 'Senior Product Designer', family: 'design', level: 'senior' }),
    ];
    const all = estimateAll(
      [
        { job: jobs[0]!, features: jobFeaturesOf(jobs[0]!, SWE_POSTING) },
        { job: jobs[1]!, features: { broken: true } },
      ],
      student(),
    );
    expect(all[0]).toEqual(estimateFit(jobs[0]!, SWE_POSTING, student()));
    // features of an older or broken shape are left out: the title alone still gives a number
    expect(all[1]).toEqual(estimateFit(jobs[1]!, undefined, student()));
  });
});

// ---- never falsely sure ---------------------------------------------------------------------------------------------

describe('estimateFit: an estimate is never as sure as a read', () => {
  const perfect = student({
    wants: { levels: [], places: ['New York'], notPlaces: [], remote: false },
    skills: [
      { name: 'Go', from: 'written' },
      { name: 'SQL', from: 'written' },
      { name: 'Kubernetes', from: 'written' },
      { name: 'Distributed systems', from: 'written' },
    ],
    experience: [
      {
        title: 'Software Engineer Intern',
        org: 'Brex',
        fullTime: false,
        family: 'engineering',
        text: 'Built backend services in Go and SQL for a payments ledger on Kubernetes, a distributed systems team.',
      },
    ],
  });

  it('is never above 85, whatever the listing and the profile say', () => {
    const f = estimateFit(job(), SWE_POSTING, perfect);
    expect(f.raw).toBeGreaterThan(90);
    expect(f.score).toBe(ESTIMATE_WEIGHTS.ceiling.top);
  });

  it('a listing that says little (a title and a place) is never above 65', () => {
    const f = estimateFit(job(), undefined, perfect);
    expect(f.raw).toBeGreaterThan(90);
    expect(f.score).toBeLessThanOrEqual(ESTIMATE_WEIGHTS.ceiling.thin);
    // and with its text the same role may be higher
    expect(estimateFit(job(), SWE_POSTING, perfect).score).toBeGreaterThan(f.score);
  });

  it('is pulled toward the middle by how little the listing gives to go on', () => {
    const mid = ESTIMATE_WEIGHTS.shrink.mid;
    const far = job({ title: 'Senior Product Designer', family: 'design', level: 'senior' });
    const thin = estimateFit(far, undefined, student());
    const full = estimateFit(far, DESIGN_POSTING.replace('5+ years of experience', 'Experience'), student());
    // far below the middle on paper: the thin listing's estimate stays nearer the middle than its raw score
    expect(thin.raw).toBeLessThan(mid);
    expect(thin.score).toBeGreaterThan(thin.raw);
    expect(thin.score).toBeLessThanOrEqual(mid);
    // and the full posting's estimate is surer of it
    expect(Math.abs(full.score - full.raw)).toBeLessThan(Math.abs(thin.score - thin.raw));
  });
});

// ---- caps -------------------------------------------------------------------------------------------------------------

describe('estimateFit: the caps hold', () => {
  it('an internship, for someone who has finished studying', () => {
    const worker = student({ level: 'mid', fullTimeMonths: 60, graduation: '2021-05' });
    const f = estimateFit(job(), SWE_POSTING, worker);
    expect(f.caps.map((c) => c.kind)).toEqual(['graduation']);
    expect(f.score).toBeLessThanOrEqual(FIT_WEIGHTS.caps.graduation);
  });

  it('no sponsorship, for someone who needs it', () => {
    const f = estimateFit(
      job({ sponsorship: 'none' }),
      SWE_POSTING,
      student({ eligibility: { needsSponsorship: true } }),
    );
    expect(f.caps.map((c) => c.kind)).toEqual(['sponsorship']);
    expect(f.score).toBeLessThanOrEqual(FIT_WEIGHTS.caps.sponsorship);
  });

  it('on site in a place the student ruled out, matched by its words', () => {
    const p = student({ wants: { levels: [], places: [], notPlaces: ['New York'], remote: false } });
    const f = estimateFit(job(), SWE_POSTING, p);
    expect(f.caps.map((c) => c.kind)).toEqual(['place']);
    expect(f.score).toBeLessThanOrEqual(FIT_WEIGHTS.caps.place);
  });

  it('the years a posting asks for, and a doctorate its title names', () => {
    const years = estimateFit(
      job({ title: 'Software Engineer', level: 'senior' }),
      'Requirements\n- 6+ years of experience building backend systems in Go',
      student(),
    );
    expect(years.caps.map((c) => c.kind)).toContain('years');
    expect(years.score).toBeLessThanOrEqual(FIT_WEIGHTS.caps.years);
    const phd = estimateFit(
      job({ title: 'PhD Data Scientist, Intern', family: 'data_ml' }),
      SWE_POSTING,
      student(),
    );
    expect(phd.caps.map((c) => c.kind)).toContain('degree');
    expect(phd.score).toBeLessThanOrEqual(FIT_WEIGHTS.caps.degree);
  });

  it('the requirements, once known, cap as the close read caps', () => {
    const reqs: JobRequirement[] = [
      {
        kind: 'eligibility',
        need: 'must',
        name: 'US citizenship',
        quote: 'US citizens only',
        eligibility: 'citizenship',
      },
    ];
    const f = estimateFit(job(), SWE_POSTING, student({ eligibility: { usCitizen: false } }), {
      requirements: reqs,
    });
    expect(f.caps.map((c) => c.kind)).toEqual(['citizenship_no']);
    expect(f.score).toBeLessThanOrEqual(FIT_WEIGHTS.caps.citizenship_no);
  });
});

// ---- the property ---------------------------------------------------------------------------------------------------

/** A small seeded generator, so a failure can be run again. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('estimateFit: adding a skill the posting names never lowers the estimate', () => {
  const POOL = [
    'Python',
    'SQL',
    'Go',
    'Java',
    'React',
    'Figma',
    'Excel',
    'Kubernetes',
    'Tableau',
    'TypeScript',
    'AWS',
    'R',
  ];
  const LINES = [
    'Built dashboards for the growth team',
    'Shipped a payments service used by merchants',
    'Ran user interviews and wrote up what we heard',
    'Modelled revenue for three product lines',
    'Designed the onboarding flow for a mobile app',
  ];
  it('over 600 generated profiles and listings, with and without requirements, text and kept features', () => {
    const r = rng(47);
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
    const some = <T>(xs: readonly T[], p: number) => xs.filter(() => r() < p);
    let checked = 0;
    for (let n = 0; n < 600; n++) {
      const asked = some(POOL, 0.35);
      const text = [
        'What you will do',
        `- ${pick(LINES)}`,
        'Requirements',
        ...asked.slice(0, 3).map((s) => `- Experience with ${s}`),
        asked.length > 3 ? `- One of ${asked.slice(3).join(', ')} or similar` : '',
        r() < 0.3 ? '- 2+ years of experience' : '',
      ].join('\n');
      const reqs: JobRequirement[] | undefined =
        r() < 0.4
          ? asked.map((s) => ({
              kind: 'skill' as const,
              need: r() < 0.6 ? ('must' as const) : ('nice' as const),
              name: r() < 0.2 ? `${s} or ${pick(POOL)}` : s,
              quote: `Experience with ${s}`,
            }))
          : undefined;
      const j = job({
        title: pick(['Software Engineer Intern', 'Data Analyst', 'Product Designer', 'Operations Associate']),
        family: pick(['engineering', 'data_ml', 'design', undefined] as const),
        level: pick(['intern', 'entry', 'mid', undefined] as const),
      });
      const source = r() < 0.5 ? text : r() < 0.5 ? jobFeaturesOf(j, text) : undefined;
      const have = some(POOL, 0.3);
      const base = student({
        level: pick(['student', 'new_grad', 'early', 'mid'] as const),
        skills: have.map((name) => ({ name, from: 'written' as const })),
        experience:
          r() < 0.7
            ? [
                {
                  title: pick(['Analyst Intern', 'Software Engineering Intern']),
                  fullTime: false,
                  text: `${pick(LINES)} in ${pick(POOL)}`,
                },
              ]
            : [],
        projects: r() < 0.5 ? [{ text: `${pick(LINES)} with ${pick(POOL)}` }] : [],
        kinds: r() < 0.5 ? [{ title: 'Software engineer', on: true }] : [],
      });
      const before = estimateFit(j, source, base, { requirements: reqs });
      for (const add of POOL) {
        if (have.includes(add)) continue;
        const more: RoleProfile = { ...base, skills: [...base.skills, { name: add, from: 'added' }] };
        const after = estimateFit(j, source, more, { requirements: reqs });
        expect(after.score, `${add} for ${text}`).toBeGreaterThanOrEqual(before.score);
        expect(after.raw).toBeGreaterThanOrEqual(before.raw);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(3_000);
  }, 60_000);
});

// ---- what a listing gives -----------------------------------------------------------------------------------------

describe('jobFeaturesOf', () => {
  const f = jobFeaturesOf(job(), SWE_POSTING);

  it('the skills it asks for weigh 2, a bonus 1, and what it says of itself and its benefits nothing', () => {
    const w = new Map(f.skills);
    expect(w.get('sql')).toBe(2);
    expect(w.get('distributed systems')).toBe(1);
    expect(w.get('kubernetes')).toBe(1);
    // "accounting software" is what the company makes, "Excel" is in its benefits
    expect(w.has('accounting')).toBe(false);
    expect(w.has('excel')).toBe(false);
  });

  it('skills it accepts any one of are one thing asked', () => {
    const w = new Map(f.skills);
    expect(w.get('go|java|python')).toBe(2);
    expect(w.has('go')).toBe(false);
    // someone with one of them has all of it
    const one = estimateFit(
      job(),
      'Requirements\n- Experience with Go, Java or Python',
      student({ skills: [], projects: [] }),
    );
    expect(one.parts.skills).toBe(1);
  });

  it('keeps its commonest words about the work, the title counting more, and how much it says', () => {
    const words = new Map(f.tokens);
    expect(words.get('engineer')).toBeGreaterThanOrEqual(3);
    expect(words.has('ledger')).toBe(true);
    // the benefits and the company blurb are not about the work
    expect(words.has('insurance')).toBe(false);
    expect(words.has('lunch')).toBe(false);
    expect(f.tokens.length).toBeLessThanOrEqual(48);
    expect(f.words).toBeGreaterThan(40);
    expect(JSON.stringify(f).length).toBeLessThan(1500);
  });

  it('reads the degree, the fields and the years it asks for', () => {
    expect(f.degree).toBe('bachelor');
    expect(f.fields).toEqual(['computer science']);
    expect(f.relatedField).toBe(true);
    expect(jobFeaturesOf(job(), DESIGN_POSTING).years).toBe(5);
    expect(f.years).toBeUndefined();
  });

  it("the company's own name is not a skill it asks for, and AI in passing is not one either", () => {
    const own = jobFeaturesOf(
      { title: 'Account Executive', companyName: 'Snowflake' },
      'Requirements\n- You will sell Snowflake to enterprise teams using AI tools\n- Experience with Salesforce',
    );
    expect(own.skills.map(([k]) => k)).toEqual(['salesforce']);
    expect(jobFeaturesOf({ title: 'AI Engineer' }).skills).toEqual([['artificial intelligence', 2]]);
  });

  it('a title alone still gives the words and skills of the title', () => {
    const t = jobFeaturesOf({ title: 'Python Data Engineer', team: 'Analytics' });
    expect(t.words).toBe(0);
    expect(t.skills).toEqual([['python', 2]]);
    expect(t.tokens.map(([w]) => w)).toContain('analyst');
  });

  it('features of another shape are not read', () => {
    expect(asJobFeatures(f)).toBe(f);
    expect(asJobFeatures(null)).toBeUndefined();
    expect(asJobFeatures({ v: 0, skills: [], tokens: [] })).toBeUndefined();
    expect(asJobFeatures({ v: 1, skills: 'x' })).toBeUndefined();
  });
});

describe('skills named in a posting', () => {
  it('whole words, capitals where a name is also a word, and short names only in a list', () => {
    const named = (t: string) => [...skillsNamedIn(t).keys()].sort();
    expect(named('Experience with JavaScript and Postgres')).toEqual(['javascript', 'postgresql']);
    expect(named('You excel at working across teams and act with a swift sense of urgency')).toEqual([]);
    expect(named('Advanced Excel and Swift')).toEqual(['excel', 'swift']);
    expect(named('We raised our Series C and Go to market fast')).toEqual([]);
    expect(named('Languages: Python, R, Go and C++')).toEqual(['c++', 'go', 'python', 'r']);
    expect(named('Spring 2027 internship')).toEqual([]);
    expect(named('Java, Spring, Hibernate')).toEqual(['java', 'spring']);
    expect(named('proficiency in SQL; cad 80,000')).toEqual(['sql']);
    expect(named('CapIQ, FactSet and three-statement models')).toEqual([
      'capital iq',
      'factset',
      'financial statements',
    ]);
  });

  it('a skill has one key however it is written', () => {
    expect(skillKey('Postgres')).toBe('postgresql');
    expect(skillKey('JS')).toBe('javascript');
    expect(skillKey('CapIQ')).toBe('capital iq');
    expect(skillKey('Underwater basket weaving')).toBe('underwater basket weaving');
  });
});

describe('words and their closeness', () => {
  it('one form for a word, and the words that say nothing left out', () => {
    expect(stemWord('Engineering')).toBe('engineer');
    expect(stemWord('pipelines')).toBe('pipeline');
    expect(stemWord('shipped')).toBe('ship');
    expect(stemWord('building')).toBe('build');
    expect(
      workWords('We are looking for a strong team player with 3 years of experience building data pipelines'),
    ).toEqual(['player', 'build', 'data', 'pipeline']);
  });

  it('the cosine is 1 for the same words, 0 for none shared, and higher for shared rare words', () => {
    const a = new Map([
      ['ledger', 2],
      ['data', 1],
    ]);
    expect(cosineOf(a, a)).toBeCloseTo(1, 9);
    expect(cosineOf(a, new Map([['figma', 1]]))).toBe(0);
    expect(cosineOf(a, new Map())).toBe(0);
    const table = { n: 1000, df: { data: 900, ledger: 4, design: 500 } };
    expect(idfOf('ledger', table)).toBeGreaterThan(idfOf('data', table));
    expect(idfOf('never seen', table)).toBe(1);
    // sharing the rare word is worth more than sharing the common one
    const rare = cosineOf(
      a,
      new Map([
        ['ledger', 1],
        ['design', 1],
      ]),
      table,
    );
    const common = cosineOf(
      a,
      new Map([
        ['data', 1],
        ['design', 1],
      ]),
      table,
    );
    expect(rare).toBeGreaterThan(common);
  });

  it('the table of the open roles changes the closeness, never whether there is a number', () => {
    const table = { n: 5000, df: { engineer: 3000, build: 2500, service: 2000, ledger: 12 } };
    const f = estimateFit(job(), SWE_POSTING, student(), { idf: table });
    expect(f.score).toBeGreaterThan(0);
    expect(f.estimated).toBe(true);
  });
});

describe('degrees and fields', () => {
  it('a degree as a listing writes it', () => {
    expect(degreeNamed("Bachelor's")).toBe('bachelor');
    expect(degreeNamed('BS')).toBe('bachelor');
    expect(degreeNamed("Master's")).toBe('master');
    expect(degreeNamed('PhD')).toBe('phd');
    expect(degreeNamed('MBA')).toBe('mba');
    expect(degreeNamed('Certificate')).toBeUndefined();
  });

  it('a field is asked for only in a sentence about a degree', () => {
    expect(fieldsAskedIn('You will design and build finance tools.\nStrong communication skills.')).toEqual(
      [],
    );
    expect(fieldsAskedIn('Pursuing a degree in Finance, Economics or a related field')).toEqual([
      'finance',
      'economics',
    ]);
    expect(fieldsAskedIn('BS in CS or EE')).toEqual(['computer science', 'electrical engineering']);
  });

  it('education: the field fits, is near, or is another; an internship is for someone studying', () => {
    const posting = 'Requirements\n- Pursuing a BS in Computer Science or a related field';
    const V = ESTIMATE_WEIGHTS.education;
    expect(estimateFit(job(), posting, student()).parts.education).toBe(V.fits);
    expect(estimateFit(job(), posting, student({ field: 'Statistics' })).parts.education).toBeCloseTo(
      V.related + V.orRelated,
      9,
    );
    expect(estimateFit(job(), posting, student({ field: 'Art History' })).parts.education).toBe(
      V.unknownField,
    );
    expect(estimateFit(job(), posting, student({ field: 'Psychology' })).parts.education).toBe(V.other);
    expect(estimateFit(job(), posting, student({ level: 'mid', fullTimeMonths: 50 })).parts.education).toBe(
      V.notStudying,
    );
    // a listing's own degree field
    expect(
      estimateFit(job({ degrees: ["Master's"], level: 'entry' }), undefined, student()).parts.education,
    ).toBe(V.degreeShort);
  });
});
