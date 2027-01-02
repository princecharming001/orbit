import type { FriendCloseness, User } from '@orbit/core';
import { lintSpec, type QuerySpec, readTitle, TITLE_FAMILIES, type TitleFamily } from '@orbit/core/search';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { setOrbitApiBaseForTests, setOrbitApiFetchForTests } from '../../integrations/orbitApi';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import {
  type FakeFriendShare,
  type FakeOrbitApi,
  fakeFriend,
  hasWordStart,
  withSchoolGroup,
} from '../../test/fakeOrbitApi';
import { createLocalUser } from '../account';
import { flushQueue } from '../serverSync';
import { resetSearchDataForTests } from './data';
import {
  FAMILY_STEMS,
  keepThrough,
  resetThroughForTests,
  searchThrough,
  type ThroughResult,
  throughCheck,
  throughOfSet,
} from './through';

const ANA = 'u_ana';

/** One invented person a friend shares. */
function shared(
  id: string,
  displayName: string,
  title: string | null,
  company: string | null,
  over: Partial<FakeFriendShare> = {},
): FakeFriendShare {
  return {
    personId: id,
    displayName,
    title,
    company,
    companyDomain: company ? `${company.toLowerCase().replace(/[^a-z0-9]+/g, '')}.com` : null,
    linkedinSlug: displayName.toLowerCase().replace(/[^a-z]+/g, '-'),
    school: null,
    isAlumni: false,
    photoUrl: null,
    closeness: 1,
    ...over,
  };
}

const PEOPLE: FakeFriendShare[] = [
  shared('a1', 'Tess Ardeny', 'Co-Founder & CEO', 'Lumenfold', { closeness: 2 }),
  shared('a2', 'Ivo Brantley', 'Founder', 'Pebblewise', { closeness: 3 }),
  shared('a3', 'Mira Coldwell', 'CS @ Stanford | Cofounder @ Tidegrove | ex-Stripe', 'Tidegrove'),
  shared('a4', 'Owen Dastrup', 'Founding Engineer', 'Lumenfold', { closeness: 3 }),
  shared('a5', 'Priya Elmont', 'Founder', 'Maple Robotics Club'),
  shared('a6', 'Zane Fallowes', 'Software Engineer | ex-founder', 'Stripe', { closeness: 3 }),
  shared('b1', 'Nadia Garrick', 'Talent Acquisition Partner', 'Stripe', { closeness: 2 }),
  shared('b2', 'Hugo Hartwin', 'University Recruiter', 'Figma', { closeness: 3 }),
  shared('b3', 'Lio Ironwood', 'Technical Sourcer', 'Notion'),
  shared('b4', 'Cleo Jessamy', 'Head of Talent', 'Pebblewise'),
  shared('c1', 'Rafe Kestrel', 'Data Scientist', 'Stripe', { school: 'UC Berkeley' }),
  shared('c2', 'Una Larkmoor', 'Product Manager', 'Instagram', {
    school: 'University of California, Berkeley',
    closeness: 2,
  }),
  shared('c3', 'Beck Mossgrove', 'PM', 'Figma', { school: 'University of California, Los Angeles' }),
  shared('c4', 'Ada Northcote', 'Analyst', 'Stripe Hollow Farms'),
  shared('c5', 'Kit Ostrander', null, 'Stripe'),
  // the student already has this one
  shared('c6', 'Remy Pellwood', 'Founder', 'Quillstone', { matchesPersonId: 'mine_1' }),
  ...Array.from({ length: 24 }, (_, i) =>
    shared(
      `f${i}`,
      `Filler ${String.fromCharCode(65 + i)}`,
      ['Software Engineer', 'Barista', 'Nurse', 'Sales Associate'][i % 4]!,
      ['Brightpan', 'Coppermill', 'Dunlark'][i % 3]!,
      { closeness: ((i % 3) + 1) as FriendCloseness },
    ),
  ),
];

const founders: QuerySpec = { ask: 'founders', positions: [{ role: { founder: true } }] };
const names = (r: ThroughResult | undefined) => r?.rows.map((x) => x.name);

describe('searchThrough', () => {
  let api: FakeOrbitApi;
  let user: User;
  const asked = () => api.calls.filter((c) => c.route === '/friends/find').map((c) => c.body);

  beforeEach(async () => {
    await wipeDatabase();
    resetThroughForTests();
    resetSearchDataForTests();
    ({ api, user } = await signInToFakeApi());
    api.state.friends.push(fakeFriend({ userId: ANA, name: 'Ana Quill', people: structuredClone(PEOPLE) }));
    const g = withSchoolGroup(api, 'berkeley', {
      joined: true,
      members: [{ name: 'Sol Reddick' }, { name: 'Wren Tolliver' }],
    });
    // Sol also knows Ivo, and someone Ana does not
    g.members[0]!.people = [
      shared('s1', 'Ivo Brantley', 'Founder', 'Pebblewise', { closeness: 3 }),
      shared('s2', 'Gil Underhay', 'Founder', 'Saltmarsh', { closeness: 3 }),
    ];
    g.members[1]!.people = [shared('w1', 'Faye Vantongeren', 'Nurse', 'Coppermill')];
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await flushQueue().catch(() => undefined);
    await leaveFakeApi();
  });

  it("finds a friend's founders, not their engineers, club presidents or people who used to be one", async () => {
    const r = await searchThrough(user, founders);
    expect(names(r)?.sort()).toEqual(['Gil Underhay', 'Ivo Brantley', 'Mira Coldwell', 'Tess Ardeny']);
    expect(r!.owners).toBe(3);
    expect(r!.total).toBe(4);
    expect(r!.notChecked).toEqual([]);
    const tess = r!.rows.find((x) => x.name === 'Tess Ardeny')!;
    expect(tess).toMatchObject({
      key: `${ANA}:a1`,
      company: 'Lumenfold',
      band: 'strong',
      linkedinUrl: 'https://www.linkedin.com/in/tess-ardeny',
      via: [{ friendUserId: ANA, name: 'Ana Quill', label: 'friend', targetId: 'a1', closeness: 2 }],
    });
    expect(tess.evidence).toContain('Co-Founder & CEO');
  });

  it('one person two of them share comes back once, the friend before the classmate', async () => {
    const r = await searchThrough(user, founders);
    const ivo = r!.rows.filter((x) => x.name === 'Ivo Brantley');
    expect(ivo).toHaveLength(1);
    expect(ivo[0]!.via.map((v) => [v.name, v.label, v.targetId])).toEqual([
      ['Ana Quill', 'friend', 'a2'],
      ['Sol Reddick', 'Berkeley', 's1'],
    ]);
    // equally close: through a friend before only through a group; then the less close
    expect(names(r)).toEqual(['Ivo Brantley', 'Gil Underhay', 'Tess Ardeny', 'Mira Coldwell']);
  });

  it('a kind of work finds its differently worded titles', async () => {
    const r = await searchThrough(user, {
      ask: 'recruiters',
      positions: [{ role: { families: ['people_recruiting'] } }],
    });
    expect(names(r)).toEqual(['Hugo Hartwin', 'Nadia Garrick', 'Cleo Jessamy', 'Lio Ironwood']);
    // the same when the title was named instead
    const named = await searchThrough(user, {
      ask: 'recruiters',
      positions: [{ role: { titles: ['recruiter'] } }],
    });
    expect(names(named)).toEqual(names(r));
  });

  it('one job by name is looked for by its own words and its short form', async () => {
    const ds = await searchThrough(user, {
      ask: 'data scientists',
      positions: [{ role: { titles: ['data scientist'] } }],
    });
    expect(names(ds)).toEqual(['Rafe Kestrel']);
    expect(asked()[0]).toEqual({ titles: ['data', 'scien'], limit: 400 });
    const pm = await searchThrough(user, {
      ask: 'product managers',
      positions: [{ role: { titles: ['product manager'] } }],
    });
    expect(names(pm)).toEqual(['Una Larkmoor', 'Beck Mossgrove']);
  });

  it('every job of a list is looked for, and every level', async () => {
    api.state.friends[0]!.people.push(
      shared('j1', 'Lark Amberley', 'Attorney', 'Brightpan'),
      shared('j2', 'Moss Bellweather', 'VP of Engineering', 'Dunlark'),
      shared('j3', 'Fern Cattermole', 'Director of Sales', 'Coppermill'),
      shared('j4', 'Reed Dunmore', 'Design Manager', 'Coppermill'),
    );
    const find = async (...families: string[]) => {
      const spec = {
        ask: families.join(' or '),
        positions: [{ role: { families } }],
      } as unknown as QuerySpec;
      return names(await searchThrough(user, lintSpec(spec).spec))?.sort();
    };
    expect(await find('data scientists', 'lawyers')).toEqual(['Lark Amberley', 'Rafe Kestrel']);
    // (a level asked for alone is the title that says it: a head of talent is not a director)
    expect(await find('directors', 'VPs')).toEqual(['Fern Cattermole', 'Moss Bellweather']);
    expect(await find('design managers', 'VPs of engineering')).toEqual(['Moss Bellweather', 'Reed Dunmore']);
    // the first job has many other names: the last is still asked for
    expect(
      await find('lawyers', 'doctors', 'software engineering managers', 'nurses', 'data scientists'),
    ).toEqual(expect.arrayContaining(['Lark Amberley', 'Rafe Kestrel']));
  });

  it('a company is that company and the ones it owns, never one that only shares the word', async () => {
    const r = await searchThrough(user, {
      ask: 'people at Stripe',
      positions: [{ company: { names: ['Stripe'] } }],
    });
    expect(names(r)?.sort()).toEqual(['Kit Ostrander', 'Nadia Garrick', 'Rafe Kestrel', 'Zane Fallowes']);
    const meta = await searchThrough(user, {
      ask: 'PMs at Meta',
      positions: [{ role: { families: ['product'] }, company: { names: ['Meta'] } }],
    });
    expect(names(meta)).toEqual(['Una Larkmoor']);
    expect(asked()[1]).toMatchObject({ companies: expect.arrayContaining(['meta', 'instagram']) });
  });

  it('a school is found however it was written, and no other campus', async () => {
    const r = await searchThrough(user, { ask: 'went to Cal', schools: [{ names: ['Cal'] }] });
    expect(names(r)).toEqual(['Una Larkmoor', 'Rafe Kestrel']);
  });

  it('"my school" is the school on file', async () => {
    await db.users.update(user.id, { school: 'University of California, Los Angeles' });
    const r = await searchThrough(user, {
      ask: 'PMs from my school',
      positions: [{ role: { families: ['product'] } }],
      relationship: { alumOfMySchool: true },
    });
    expect(names(r)).toEqual(['Beck Mossgrove']);
  });

  it('a job ruled out is never sent and still keeps people out', async () => {
    const r = await searchThrough(user, {
      ask: 'engineers not at Stripe',
      positions: [{ role: { families: ['engineering'] } }, { company: { names: ['Stripe'] }, negate: true }],
    });
    expect(asked()[0]).not.toHaveProperty('companies');
    expect(names(r)).toContain('Owen Dastrup');
    expect(names(r)).not.toContain('Zane Fallowes');
  });

  it('a topic ruled out keeps out whoever names it, and nobody else', async () => {
    const r = await searchThrough(user, {
      ask: 'founders, nothing to do with Tidegrove',
      positions: [{ role: { founder: true } }],
      keywords: { terms: ['"tidegrove"'], negate: true },
    });
    expect(names(r)).toEqual(['Ivo Brantley', 'Gil Underhay', 'Tess Ardeny']);
  });

  it('two different things asked for together are two requests', async () => {
    const r = await searchThrough(user, {
      ask: 'founders or anyone at Figma',
      positions: [
        { id: 'a', role: { founder: true } },
        { id: 'b', company: { names: ['Figma'] } },
      ],
      anyOf: [['a', 'b']],
    });
    expect(asked()).toHaveLength(2);
    expect(names(r)).toEqual(expect.arrayContaining(['Tess Ardeny', 'Hugo Hartwin', 'Beck Mossgrove']));
    expect(names(r)).not.toContain('Owen Dastrup');
  });

  it("what a friend's data cannot answer is left out and named", async () => {
    const r = await searchThrough(user, {
      ask: 'founders in Denver',
      positions: [
        { role: { founder: true }, startedWithinYears: 2 },
        { company: { names: ['Google'] }, when: 'past' },
      ],
      places: [{ names: ['Denver'] }],
      keywords: { terms: ['climate'] },
      criteria: [{ text: 'writes a newsletter', need: 'nice' }],
    });
    expect(names(r)).toHaveLength(4);
    expect([...r!.notChecked].sort()).toEqual([
      'the nice to haves',
      'the topic',
      'when they started the job',
      'where they live',
      'where they used to work',
    ]);
    const school = await searchThrough(user, {
      ask: 'CS at Berkeley, class of 2024',
      schools: [{ names: ['UC Berkeley'], fields: ['cs'], gradFrom: 2024, gradTo: 2024 }],
    });
    expect(school!.rows).toHaveLength(2);
    expect(school!.notChecked).toEqual(['what they studied', 'their class year']);
  });

  it('the cut keeps the best and the total says how many there were', async () => {
    const r = await searchThrough(user, founders, { limit: 2 });
    expect(names(r)).toEqual(['Ivo Brantley', 'Gil Underhay']);
    expect(r!.total).toBe(4);
  });

  it('nobody fits: it looked, and the list is empty', async () => {
    const r = await searchThrough(user, {
      ask: 'astronauts',
      positions: [{ role: { titles: ['astronaut'] } }],
    });
    expect(r).toEqual({
      rows: [],
      total: 0,
      owners: 3,
      notChecked: [],
      unsure: 0,
      partial: false,
      asked: { userId: user.id, hash: expect.any(String) },
    });
  });

  /** Ana shares these instead. */
  const anaShares = (...people: FakeFriendShare[]) => {
    api.state.friends.find((f) => f.userId === ANA)!.people = people;
  };

  it('a word counts where it starts: a cofounder in one word is found, "three" is not HR', async () => {
    anaShares(
      shared('w1', 'Ines Abernall', 'Cofounder', 'Fernmoor'),
      shared('w2', 'Joss Bellweth', 'Managing three retail stores', 'Fernmoor'),
      shared('w3', 'Kaya Corrin', 'HR Manager', 'Fernmoor'),
      shared('w4', 'Lars Dunmere', 'BizOps', 'Fernmoor'),
      shared('w5', 'Mona Eskdale', 'Fullstack Developer', 'Fernmoor'),
    );
    const of = (families: TitleFamily[]) =>
      searchThrough(user, { ask: 'x', positions: [{ role: { families } }] }).then(names);
    expect(names(await searchThrough(user, founders))).toContain('Ines Abernall');
    expect(asked()[0]!.titles).toEqual(expect.arrayContaining(['founder', 'cofounder']));
    expect(await of(['people_recruiting'])).toEqual(['Kaya Corrin']);
    expect(await of(['operations'])).toEqual(['Lars Dunmere']);
    expect(await of(['engineering'])).toEqual(['Mona Eskdale']);
  });

  it("someone the student already knows on Orbit is never offered as a friend's contact", async () => {
    api.state.friends.push(
      fakeFriend({
        userId: 'u_ben',
        name: 'Ben Thackery',
        people: [
          shared('t1', 'Ana Quill', 'Founder', 'Quillworks', { closeness: 3 }),
          shared('t2', 'Sol Reddick', 'Founder', 'Reddick Labs', { closeness: 3 }),
          shared('t3', 'Nell Umberly', 'Founder', 'Fernmoor'),
        ],
      }),
    );
    const r = await searchThrough(user, founders);
    expect(names(r)).toContain('Nell Umberly');
    expect(names(r)).not.toContain('Ana Quill');
    expect(names(r)).not.toContain('Sol Reddick');
  });

  it('names at most ten ways to reach one person', async () => {
    for (let i = 0; i < 12; i++)
      api.state.friends.push(
        fakeFriend({
          userId: `u_many_${i}`,
          name: `Many ${String.fromCharCode(65 + i)}`,
          people: [shared(`m${i}`, 'Gale Winslade', 'Founder', 'Fernmoor')],
        }),
      );
    const gale = (await searchThrough(user, founders))!.rows.find((x) => x.name === 'Gale Winslade')!;
    expect(gale.via).toHaveLength(10);
  });

  const atSeed: QuerySpec = {
    ask: 'engineers at seed-stage startups',
    positions: [{ role: { families: ['engineering'] }, company: { kinds: ['startup'], stages: ['seed'] } }],
  };
  it('a company Orbit knows nothing about is counted, not listed and not passed over in silence', async () => {
    anaShares(
      shared('k1', 'Odd Farrier', 'Software Engineer', 'Fernmoor'),
      shared('k2', 'Pia Gantry', 'Barista', 'Fernmoor'),
      shared('k3', 'Quin Hollis', 'Software Engineer', 'Oakmere University'),
    );
    const r = await searchThrough(user, atSeed);
    expect(r).toMatchObject({ rows: [], total: 0, unsure: 1, notChecked: ['what kind of company it is'] });
    // with no kind asked for there is nothing to be unsure of
    const any = await searchThrough(user, { ask: 'x', positions: [{ role: { families: ['engineering'] } }] });
    expect(any).toMatchObject({ unsure: 0, notChecked: [] });
  });

  it('only people who fit the rest of the ask are counted as unsure', async () => {
    anaShares(
      shared('k1', 'Odd Farrier', 'Software Engineer', 'Fernmoor'),
      shared('k4', 'Rue Ingleby', 'Software Engineer', 'Fernmoor', { school: 'UC Berkeley' }),
    );
    const r = await searchThrough(user, { ...atSeed, schools: [{ names: ['UC Berkeley'] }] });
    expect(r).toMatchObject({ rows: [], unsure: 1 });
    // one side of a choice left open by the company kind is open, whatever the other side says
    const either = await searchThrough(user, {
      ask: 'engineers at a fintech or at Figma',
      positions: [
        { id: 'a', role: { families: ['engineering'] }, company: { industries: ['fintech'] } },
        { id: 'b', role: { families: ['engineering'] }, company: { names: ['Figma'] } },
      ],
      anyOf: [['a', 'b']],
    });
    expect(either).toMatchObject({ rows: [], unsure: 2 });
  });

  it('says when the server had more people than it gave', async () => {
    anaShares(
      ...Array.from({ length: 405 }, (_, i) =>
        shared(`p${i}`, `Person N${i}`, 'Founder', `Firm ${i}`, { linkedinSlug: `person-n${i}` }),
      ),
    );
    expect(await searchThrough(user, founders)).toMatchObject({ partial: true, total: 400 });
    anaShares(shared('p0', 'Person One', 'Founder', 'Fernmoor'));
    expect(await searchThrough(user, founders)).toMatchObject({ partial: false });
  });

  it('what was kept answers only the same student and the same ask', async () => {
    const r = (await searchThrough(user, founders))!;
    keepThrough('rs1', r);
    expect(throughOfSet('rs1', throughCheck(user, founders))).toBe(r);
    // the same search in other words
    expect(
      throughOfSet('rs1', throughCheck(user, { ...founders, ask: 'people who started something' })),
    ).toBe(r);
    expect(throughOfSet('rs1', throughCheck({ id: 'someone_else' }, founders))).toBeUndefined();
    expect(throughOfSet('rs1', throughCheck(user, atSeed))).toBeUndefined();
  });

  const role = founders.positions!;
  const refused: [string, QuerySpec][] = [
    ['how warm they are', { ask: 'x', positions: role, relationship: { warmthAtLeast: 'warm' } }],
    ['whether they talked', { ask: 'x', positions: role, relationship: { contact: 'not_talked' } }],
    ['a quiet window', { ask: 'x', positions: role, relationship: { quietForDays: 90 } }],
    ['who else knows them', { ask: 'x', positions: role, relationship: { mutualWith: 'Ana' } }],
    ['a tag', { ask: 'x', positions: role, relationship: { tags: ['mentor'] } }],
    [
      'only these',
      { ask: 'x', positions: role, refine: { resultSetId: 'rs1', mode: 'narrow', onlyThese: true } },
    ],
    ['a must-have to be read', { ask: 'x', positions: role, criteria: [{ text: 'mentors students' }] }],
    ['a kind of company alone', { ask: 'x', positions: [{ company: { kinds: ['startup'] } }] }],
    ['an industry alone', { ask: 'x', positions: [{ company: { industries: ['fintech'] } }] }],
    ['a place alone', { ask: 'x', places: [{ names: ['Denver'] }] }],
    ['only a past job', { ask: 'x', positions: [{ company: { names: ['Google'] }, when: 'past' }] }],
    ['only a job ruled out', { ask: 'x', positions: [{ company: { names: ['Google'] }, negate: true }] }],
    ['my school, not on file', { ask: 'x', positions: role, relationship: { alumOfMySchool: true } }],
  ];
  it.each(refused)('does not ask about %s', async (what, spec) => {
    if (what.startsWith('my school')) await db.users.update(user.id, { school: undefined });
    expect(await searchThrough(user, spec)).toBeUndefined();
    expect(asked()).toEqual([]);
  });

  it('makes no request with the flag off, or once stopped', async () => {
    await db.kv.put({ key: 'flag:friendsInSearch', value: false });
    expect(await searchThrough(user, founders)).toBeUndefined();
    await db.kv.delete('flag:friendsInSearch');
    expect(await searchThrough(user, founders, { signal: AbortSignal.abort() })).toBeUndefined();
    expect(asked()).toEqual([]);
  });

  it('a server that fails gives nothing, and never throws', async () => {
    let hit = 0;
    setOrbitApiFetchForTests((async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.includes('/friends/find')) return api.fetch(input, init);
      hit++;
      return new Response(JSON.stringify({ error: { code: 'internal', message: 'broken' } }), {
        status: 500,
      });
    }) as typeof fetch);
    expect(await searchThrough(user, founders)).toBeUndefined();
    expect(hit).toBeGreaterThan(0);
  });
});

it('a student with no account is not asked about', async () => {
  await wipeDatabase();
  setOrbitApiBaseForTests(null);
  const user = await createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex' });
  expect(await searchThrough(user, founders)).toBeUndefined();
  setOrbitApiBaseForTests(undefined);
});

it('keeps what a search found by its set', () => {
  const r: ThroughResult = {
    rows: [],
    total: 0,
    owners: 2,
    notChecked: [],
    unsure: 0,
    partial: false,
  };
  keepThrough('rs1', r);
  // kept with nothing to check it by, it does not answer a caller who checks
  expect(throughOfSet('rs1', { userId: 'u', hash: 'h' })).toBeUndefined();
  expect(throughOfSet('rs1')).toBe(r);
  expect(throughOfSet('rs2')).toBeUndefined();
  for (let i = 0; i < 40; i++) keepThrough(`x${i}`, r);
  expect(throughOfSet('rs1')).toBeUndefined();
  expect(throughOfSet('x39')).toBe(r);
  resetThroughForTests();
  expect(throughOfSet('x39')).toBeUndefined();
});

/** Titles core reads as each kind of work: if its patterns and these words part ways, this says so. */
const SAMPLES: Record<TitleFamily, string[]> = {
  founder: ['Co-founder', 'Cofounder & CTO', 'Founding Partner', 'Stealth Startup', 'Gründer', 'Fundadora'],
  executive: ['Chief of Staff', 'President', 'COO', 'SVP, Payments', 'EVP', 'General Manager'],
  engineering: [
    'SWE',
    'Full-Stack Developer',
    'Fullstack',
    'Front-End Lead',
    'Backend',
    'SRE',
    'Front End Lead',
    'Programmer',
    'Mobile Lead',
  ],
  data_ml: ['Data Analyst', 'ML Engineer', 'AI Researcher', 'Quantitative Trader', 'Machine Learning Lead'],
  research: ['Research Assistant', 'Postdoc', 'PhD', 'Scientist II'],
  product: ['PM', 'Group Product Manager', 'TPM', 'APM', 'Program Manager', 'Head of Product'],
  design: ['Product Designer', 'UX Lead', 'Art Director', 'Illustrator'],
  sales: ['Account Executive', 'SDR', 'Biz Dev', 'BD Lead', 'Head of Partnerships'],
  marketing: ['Brand Manager', 'CMO', 'SEO Lead', 'Head of Communications', 'Marketer'],
  growth: ['Growth Lead', 'User Acquisition Manager'],
  operations: ['BizOps', 'Supply Chain Analyst', 'Project Manager', 'Head of Operations'],
  finance: ['Financial Analyst', 'FP&A Manager', 'Accountant', 'Trader', 'Tax Associate'],
  investing: ['Angel Investor', 'General Partner', 'VC', 'Investment Associate', 'Private Equity Analyst'],
  consulting: ['Management Consultant', 'Engagement Manager'],
  banking: ['Investment Banking Analyst', 'IB Analyst', 'M&A Associate', 'Capital Markets'],
  legal: ['Attorney', 'General Counsel', 'Paralegal', 'Lawyer'],
  people_recruiting: ['Talent Acquisition', 'University Recruiter', 'HRBP', 'People Ops', 'Sourcer'],
  customer: ['Customer Success Manager', 'Support Engineer', 'Implementation Lead'],
  education_academia: ['Lecturer', 'Teaching Assistant', 'Professor', 'Dean'],
  healthcare: ['Registered Nurse', 'Physician', 'Medical Student', 'Pharmacist', 'Therapist'],
  student: ['Undergraduate', 'MBA Candidate', 'Rising Junior', 'Incoming Analyst', 'Student'],
  creator: ['Content Creator', 'Writer', 'Podcaster'],
  policy_government: ['Policy Analyst', 'Legislative Aide', 'Public Affairs'],
  media: ['Journalist', 'Editor', 'Producer', 'Photographer'],
  life_sciences: ['Biologist', 'Biochemist', 'Clinical Research Lead', 'Neuroscientist'],
  real_estate: ['Realtor', 'Broker', 'Property Manager'],
  military: ['Army Officer', 'Navy Veteran', 'Lieutenant'],
};
it('the word rule is the start of a word', () => {
  const yes: [string, string][] = [
    ['HRBP', 'hr'],
    ['Senior Recruiter', 'recruit'],
    ['Data Scientist', 'scien'],
    ['Co-Founder', 'founder'],
    ['UI/UX', 'ux'],
    ['M&A Associate', 'm&a'],
    ['Mitgründer, Gründer', 'gründer'],
  ];
  const no: [string, string][] = [
    ['Managing three stores', 'hr'],
    ['Retail', 'ai'],
    ['Director', 'cto'],
    ['Cofounder', 'founder'],
    ['Mitgründer', 'gründer'],
    ['égypt', 'gypt'],
    ['J.P. Morgan', 'jxp'],
  ];
  for (const [text, term] of yes) expect([text, hasWordStart(text, term)]).toEqual([text, true]);
  for (const [text, term] of no) expect([text, hasWordStart(text, term)]).toEqual([text, false]);
});

it.each(TITLE_FAMILIES)('the words for %s find the titles core reads as it', (family) => {
  const stems = FAMILY_STEMS[family];
  expect(stems.length).toBeLessThanOrEqual(24);
  expect(stems.every((s) => s.length >= 2 && s.length <= 60)).toBe(true);
  for (const title of SAMPLES[family]) {
    const read = readTitle(title);
    expect([title, [...read.families, ...read.maybe].includes(family)]).toEqual([title, true]);
    expect([title, stems.some((s) => hasWordStart(title, s))]).toEqual([title, true]);
  }
});
