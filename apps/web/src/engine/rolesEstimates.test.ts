/**
 * Plan 47 in the browser: every listed role has a number (the fit estimated from its listing until it is read
 * closely), "For you" shows at most two roles a company, places are matched by metro, the filters bring more roles
 * that pass them, and opening a role that only has an estimate asks for the close read.
 */
import {
  ESTIMATE_WEIGHTS,
  type Fit,
  type Job,
  type RoleMatch,
  type RoleProfile,
  type RolesListResponse,
  type RolesSearchResponse,
  type User,
} from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { refreshAccount } from '../integrations/orbitApi';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { setFeatureForTests } from './features';
import { ensureRolePlaces, resetRolePlacesForTests } from './rolePlaces';
import {
  capPerCompany,
  companyRoles,
  DEFAULT_FILTERS,
  ESTIMATED_WORDS,
  FEW_ROLES,
  filterMatches,
  forYouMatches,
  inPlace,
  keptMatches,
  keptSearch,
  liftedCompanies,
  listFilterOf,
  moreAtCompanies,
  moreForFilters,
  moreOf,
  narrows,
  onlyEstimated,
  partWords,
  placeOptions,
  quotesOf,
  readClosely,
  readProfile,
  refreshMatches,
  resetRolesForTests,
  rolesCall,
  runSearch,
  saveProfile,
  setCompanyPollForTests,
  sortMatches,
  tableMatches,
  whereWords,
} from './roles';
import { SAMPLE_JOBS, SAMPLE_MORE } from './rolesSample';
import { createRolesSim, postingText } from './rolesSim';

const T0 = '2026-11-24T12:00:00.000Z';
const GRAD = new Date().getFullYear() + 2;

async function seedResume(userId: string) {
  await db.resumes.put({
    id: 'r_test',
    userId,
    filename: 'Maya_Lin_Resume.pdf',
    text: '',
    isCurrent: true,
    createdAt: T0,
    parsedAt: T0,
  });
  await db.resumeFacets.bulkPut([
    {
      id: 'f1',
      resumeId: 'r_test',
      kind: 'experience',
      title: 'Software Engineering Intern',
      organizationName: 'Brex',
      startDate: '2026-06-01',
      endDate: '2026-08-15',
      text: 'Built a reconciliation service in Go; wrote SQL reports for the finance team.',
      keywords: [],
      confirmed: true,
    },
    {
      id: 'f2',
      resumeId: 'r_test',
      kind: 'project',
      title: 'Campus marketplace',
      text: 'React and Postgres marketplace used by 800 students.',
      keywords: [],
      confirmed: true,
    },
    {
      id: 'f3',
      resumeId: 'r_test',
      kind: 'education',
      title: 'BS Computer Science',
      organizationName: 'Cornell University',
      endDate: `${GRAD}-05-31`,
      text: 'BS Computer Science. Courses: distributed systems, databases.',
      keywords: [],
      confirmed: true,
    },
    {
      id: 'f4',
      resumeId: 'r_test',
      kind: 'skill_group',
      text: 'Go, Python, SQL, React, TypeScript',
      keywords: [],
      confirmed: true,
    },
  ]);
}

// ---- two a company: the rule itself -------------------------------------------------------------------------------------

const job = (id: string, company: string, over: Partial<Job> = {}): Job => ({
  id,
  source: 'greenhouse',
  externalId: id,
  companyKey: company.toLowerCase(),
  companyName: company,
  title: `Role ${id}`,
  places: ['New York, NY'],
  countries: ['US'],
  degrees: [],
  url: `https://example.com/${id}`,
  firstSeenAt: T0,
  ...over,
});
const fitAt = (score: number, estimated = false): Fit => ({
  score,
  raw: score,
  parts: {},
  weights: {},
  caps: [],
  band: score >= 80 ? 'strong' : score >= 65 ? 'good' : score >= 50 ? 'stretch' : 'out',
  scale: 100,
  ...(estimated ? { estimated: true as const } : {}),
});
const match = (
  id: string,
  company: string,
  score: number,
  o: Partial<RoleMatch> & { est?: boolean } = {},
): RoleMatch => {
  const { est, ...over } = o;
  return {
    id,
    job: job(id, company),
    state: est ? 'to_read' : 'read',
    rank: score,
    fit: fitAt(score, est),
    status: 'new',
    ...over,
  };
};

describe('at most two roles a company', () => {
  // the owner's screenshot: four Bask Health roles in a row
  const rows = [
    match('b1', 'Bask Health', 78),
    match('b2', 'Bask Health', 74),
    match('s1', 'Stripe', 73),
    match('b3', 'Bask Health', 72),
    match('b4', 'Bask Health', 70),
    match('r1', 'Ramp', 66),
    match('s2', 'Stripe', 60),
  ];

  it('keeps the best two of each company, in the order given, and says how many it left out', () => {
    const c = capPerCompany(rows);
    expect(c.rows.map((m) => m.id)).toEqual(['b1', 'b2', 's1', 'r1', 's2']);
    expect(c.held).toEqual([{ key: 'bask health', company: 'Bask Health', more: 2 }]);
    for (const company of ['Bask Health', 'Stripe', 'Ramp'])
      expect(c.rows.filter((m) => m.job.companyName === company).length).toBeLessThanOrEqual(2);
  });

  it('the best two by score whatever the order shown: newest first still keeps the two best fits', () => {
    const newest = [rows[4]!, rows[3]!, rows[1]!, rows[0]!];
    expect(capPerCompany(newest).rows.map((m) => m.id)).toEqual(['b2', 'b1']);
    // a close read before an estimate of the same score, then the server's own order
    const tie = [
      match('e1', 'Acme', 70, { est: true, rank: 9 }),
      match('e2', 'Acme', 70, { est: true, rank: 5 }),
      match('r1', 'Acme', 70),
    ];
    expect(
      capPerCompany(tie)
        .rows.map((m) => m.id)
        .sort(),
    ).toEqual(['e1', 'r1']);
    // an estimate is a score: the better estimate is kept over the worse close read
    const mixed = [match('a', 'Acme', 55), match('b', 'Acme', 80, { est: true }), match('c', 'Acme', 60)];
    expect(capPerCompany(mixed).rows.map((m) => m.id)).toEqual(['b', 'c']);
  });

  it('is lifted for a company searched for by name, named in the profile, or opened', () => {
    expect([...liftedCompanies(rows, { query: 'bask' })]).toEqual(['bask health']);
    expect([...liftedCompanies(rows, { query: 'Bask Health' })]).toEqual(['bask health']);
    // words that are not a company's name lift nothing: "intern" is a search of titles
    expect(liftedCompanies(rows, { query: 'intern' }).size).toBe(0);
    expect([...liftedCompanies(rows, { named: ['Stripe'] })]).toEqual(['stripe']);
    expect([...liftedCompanies(rows, { expanded: ['ramp'] })]).toEqual(['ramp']);
    const lifted = liftedCompanies(rows, { query: 'bask' });
    const c = capPerCompany(rows, 2, lifted);
    expect(c.rows.filter((m) => m.job.companyName === 'Bask Health')).toHaveLength(4);
    expect(c.held).toEqual([]);
  });

  it('"2 more at Bask Health": what the browser holds back and what the server says it holds, for companies shown', () => {
    const c = capPerCompany(rows);
    const none = new Set<string>();
    expect(moreAtCompanies(c.rows, c.held, undefined, none)).toEqual([
      { key: 'bask health', company: 'Bask Health', more: 2, fetch: false },
    ]);
    // the server lists two a company too, and says a company has more: asked for when the line is opened
    const server = [
      { company: 'Stripe', more: 3 },
      { company: 'Bask Health', more: 1 },
      { company: 'Not Listed Co', more: 9 },
    ];
    expect(moreAtCompanies(c.rows, c.held, server, none)).toEqual([
      { key: 'bask health', company: 'Bask Health', more: 3, fetch: true },
      { key: 'stripe', company: 'Stripe', more: 3, fetch: true },
    ]);
    // opened: no line for it any more
    expect(moreAtCompanies(c.rows, c.held, server, new Set(['bask health'])).map((h) => h.key)).toEqual([
      'stripe',
    ]);
  });
});

// ---- against the sample server (the fake orbit-api) -----------------------------------------------------------------------

describe('estimates, more roles for a filter, and a close read when a role is opened', () => {
  let api: FakeOrbitApi;
  let user: User;
  beforeEach(async () => {
    await wipeDatabase();
    resetRolesForTests();
    ({ api, user } = await signInToFakeApi());
    api.state.features = ['roles'];
    // the wider sample too: what a filter and "2 more at Stripe" reach
    api.state.roles = createRolesSim({ step: 5, more: SAMPLE_MORE });
    await refreshAccount();
    await seedResume(user.id);
    await ensureRolePlaces();
  });
  afterEach(async () => {
    resetRolesForTests();
    setFeatureForTests('roles', undefined);
    await leaveFakeApi();
  });

  const calls = (route: string) => api.state.roleCalls.filter((c) => c.route === route);
  async function built(): Promise<RoleProfile> {
    const r = await readProfile(user, { resume: true, linkedin: false });
    if (!r.ok) throw new Error(r.message);
    return r.proposed;
  }
  const table = async () => tableMatches(await keptMatches(user.id), await keptSearch(user.id));

  it('the first answer of a search lists every role with a number; the close reads replace the estimates', async () => {
    await saveProfile(user, await built(), { search: false });
    const first = await rolesCall(user.id, '/roles/search', {});
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const r = first.value as RolesSearchResponse;
    expect(r.read).toBe(0);
    expect(r.matches).toHaveLength(r.listed);
    for (const m of r.matches) {
      expect(m.state).toBe('to_read');
      expect(m.fit).toMatchObject({ estimated: true, scale: 100 });
      expect(m.fit!.score).toBeLessThanOrEqual(ESTIMATE_WEIGHTS.ceiling.top);
      expect(m.answers).toBeUndefined();
      expect(onlyEstimated(m)).toBe(true);
    }
    // the sample server estimates with the server's own function: more than one number, and the roles that ask
    // for what the student has above the ones that do not
    expect(new Set(r.matches.map((m) => m.fit!.score)).size).toBeGreaterThan(3);
    // at most two a company in what a search lists, and it says which companies have more
    const per = new Map<string, number>();
    for (const m of r.matches) per.set(m.job.companyName, (per.get(m.job.companyName) ?? 0) + 1);
    expect(Math.max(...per.values())).toBeLessThanOrEqual(2);
    expect(r.held!.find((h) => h.company === 'Stripe')!.more).toBeGreaterThan(0);

    // read to the end: every role has the close read's score, none is an estimate, and the held companies are kept
    expect((await runSearch(user)).ok).toBe(true);
    const rows = await table();
    expect(rows).toHaveLength(r.listed);
    expect(rows.every((m) => m.state === 'read' && m.fit && !m.fit.estimated && m.answers)).toBe(true);
    expect((await keptSearch(user.id))!.held).toEqual(r.held);
  });

  it('an estimated fit says so, in words, with its parts and no quotes', async () => {
    await api.state.roles.setModelOff(true);
    await saveProfile(user, await built(), { search: false });
    await runSearch(user);
    const [m] = sortMatches(await table(), 'fit');
    expect(m!.fit!.estimated).toBe(true);
    expect(ESTIMATED_WORDS).toBe(
      'Estimated from the listing. Orbit reads the posting closely when you open it.',
    );
    const words = partWords(m!);
    expect(words.map((w) => w.part).sort()).toEqual(Object.keys(m!.fit!.parts).sort());
    for (const w of words) {
      expect(w.value).toBe(m!.fit!.parts[w.part]);
      expect(w.words.length).toBeGreaterThan(10);
      expect(w.words).not.toMatch(/[—!]|undefined/);
    }
    expect(quotesOf(m!)).toEqual({ posting: [], you: [] });
  });

  it('a place filter brings a long list: more roles in that metro, however each writes it, and no close read', async () => {
    await saveProfile(user, await built(), { search: false });
    await runSearch(user);
    const before = await table();
    const filters = { ...DEFAULT_FILTERS, place: 'SF Bay Area' };
    // few of the roles the search listed are there: that is when more are asked for
    const few = capPerCompany(filterMatches(before, filters)).rows;
    expect(few.length).toBeLessThan(FEW_ROLES);
    expect(narrows(filters)).toBe(true);
    expect(narrows(DEFAULT_FILTERS)).toBe(false);
    expect(narrows({ ...DEFAULT_FILTERS, minFit: 0 })).toBe(false);
    expect(listFilterOf(filters)).toEqual({ minFit: 50, place: 'SF Bay Area' });

    const reads = calls('/roles/more').length;
    const r = await moreForFilters(user, filters);
    expect(r.ok).toBe(true);
    expect(r.added).toBeGreaterThan(10);
    const after = await table();
    // what came back holds the search's own roles there too: the new ones are the rest
    expect(after.length).toBeGreaterThan(before.length + 10);
    expect(after.length).toBeLessThanOrEqual(before.length + r.added);
    const there = capPerCompany(filterMatches(after, filters)).rows;
    // a long list, not one role; two a company at most; every one in the Bay Area, written several ways
    expect(there.length).toBeGreaterThanOrEqual(FEW_ROLES);
    expect(there.every((m) => inPlace(m.job, 'San Francisco'))).toBe(true);
    const written = new Set(there.flatMap((m) => m.job.places));
    expect(written.has('SF')).toBe(true);
    expect([...written].some((p) => /San Jose|Palo Alto|Mountain View/.test(p))).toBe(true);
    expect(there.every((m) => whereWords(m.job).all.includes('SF Bay Area'))).toBe(true);
    const per = new Map<string, number>();
    for (const m of there) per.set(m.job.companyName, (per.get(m.job.companyName) ?? 0) + 1);
    expect(Math.max(...per.values())).toBeLessThanOrEqual(2);
    // each has a number at or over the least fit shown; the new ones are estimates, kept under the search
    expect(there.every((m) => m.fit && m.fit.score >= 50)).toBe(true);
    const under = moreOf((await keptSearch(user.id))!.searchId);
    const added = (await keptMatches(user.id)).filter((x) => x.searchId === under);
    expect(added.length).toBe(after.length - before.length);
    expect(added.every((x) => x.match.fit?.estimated && x.match.state === 'to_read')).toBe(true);
    // free: nothing was read closely for it, and the same question is not asked twice
    expect(calls('/roles/more').length).toBe(reads);
    expect(calls('/roles/score')).toHaveLength(0);
    const lists = calls('/roles/list').length;
    expect(await moreForFilters(user, filters)).toEqual({ ok: true, added: 0 });
    expect(calls('/roles/list').length).toBe(lists);
    // the next visit brings the search's own list up to date: the roles listed for the filter are still there
    expect(await refreshMatches(user)).toEqual({ ok: true });
    expect((await table()).length).toBe(after.length);
    expect((await table()).every((m) => m.state !== 'gone')).toBe(true);
  });

  it('"2 more at Stripe" asks for the rest of that company, and only that company', async () => {
    await saveProfile(user, await built(), { search: false });
    await runSearch(user);
    const before = await table();
    expect(before.filter((m) => m.job.companyName === 'Stripe').length).toBeLessThanOrEqual(2);
    const held = (await keptSearch(user.id))!.held!.find((h) => h.company === 'Stripe')!;
    const r = await moreForFilters(user, DEFAULT_FILTERS, { company: 'Stripe' });
    expect(r.ok).toBe(true);
    // every Stripe role that fits came back: the ones the search listed, and the ones it held
    expect(r.added).toBe(before.filter((m) => m.job.companyName === 'Stripe').length + held.more);
    expect(held.more).toBeGreaterThanOrEqual(2);
    const after = await table();
    expect(after.filter((m) => m.job.companyName !== 'Stripe').length).toBe(
      before.filter((m) => m.job.companyName !== 'Stripe').length,
    );
    const stripe = after.filter((m) => m.job.companyName === 'Stripe');
    expect(stripe.length).toBe(before.filter((m) => m.job.companyName === 'Stripe').length + held.more);
    // capped while not opened; all of them once the company is opened
    const shown = filterMatches(after, DEFAULT_FILTERS);
    expect(
      capPerCompany(shown).rows.filter((m) => m.job.companyName === 'Stripe').length,
    ).toBeLessThanOrEqual(2);
    expect(
      capPerCompany(shown, 2, liftedCompanies(shown, { expanded: ['stripe'] })).rows.filter(
        (m) => m.job.companyName === 'Stripe',
      ).length,
    ).toBe(shown.filter((m) => m.job.companyName === 'Stripe').length);
    const last = calls('/roles/list').at(-1)!;
    expect(last.body).toEqual({ view: 'matches', filter: { minFit: 50, company: 'Stripe' } });
  });

  it('opening a role that only has an estimate reads that one closely, once', async () => {
    await saveProfile(user, await built(), { search: false });
    await runSearch(user);
    await moreForFilters(user, { ...DEFAULT_FILTERS, place: 'SF Bay Area' });
    const est = (await table()).find((m) => m.fit?.estimated)!;
    expect(onlyEstimated(est)).toBe(true);
    const [a, b] = await Promise.all([readClosely(user, est), readClosely(user, est)]);
    // asked once however often it is opened while the read is going
    expect(calls('/roles/score')).toHaveLength(1);
    expect(calls('/roles/score')[0]!.body).toEqual({ matchId: est.id });
    expect(a).toMatchObject({ id: est.id, state: 'read' });
    expect(b).toBe(a);
    expect(a!.fit!.estimated).toBeUndefined();
    expect(a!.answers).toBeDefined();
    // kept where it was listed: still in the table, with the close read's score now
    const now = (await table()).find((m) => m.id === est.id)!;
    expect(now.state).toBe('read');
    expect(onlyEstimated(now)).toBe(false);
    // a role already read is never asked about
    expect(await readClosely(user, now)).toBeUndefined();
    expect(calls('/roles/score')).toHaveLength(1);
  });

  it('a company searched for and a role read closely stays out of For you when the list is brought up to date', async () => {
    await saveProfile(user, await built(), { search: false });
    await runSearch(user);
    const s = await keptSearch(user.id);
    const own = forYouMatches(await keptMatches(user.id), s).map((m) => m.id);
    setCompanyPollForTests(20);
    const got = await companyRoles(user, 'Google');
    expect(got.ok && got.ids.length).toBeGreaterThan(0);
    const est = (await table()).find((m) => m.job.companyName === 'Google' && onlyEstimated(m))!;
    expect(own).not.toContain(est.id);
    await readClosely(user, est);
    // the server lists a role read on its own with the search's roles: the kept copy still says it was searched for
    expect(await refreshMatches(user)).toEqual({ ok: true });
    const rows = await keptMatches(user.id);
    expect(forYouMatches(rows, s).map((m) => m.id)).toEqual(own);
    expect(tableMatches(rows, s).some((m) => m.id === est.id)).toBe(true);
    expect(rows.find((r) => r.match.id === est.id)?.searchId).toBe(moreOf(s!.searchId));
  });

  it('with no close read to be had the estimate stays, and the role is not asked about again this visit', async () => {
    await api.state.roles.setModelOff(true);
    await saveProfile(user, await built(), { search: false });
    await runSearch(user);
    const est = (await table())[0]!;
    const got = await readClosely(user, est);
    expect(got!.fit!.estimated).toBe(true);
    expect(await readClosely(user, est)).toBeUndefined();
    expect(calls('/roles/score')).toHaveLength(1);
    expect((await table()).find((m) => m.id === est.id)!.fit!.estimated).toBe(true);
  });
});

// ---- places ---------------------------------------------------------------------------------------------------------------

describe('places in the browser', () => {
  const rows = [
    match('a', 'A', 70, { job: job('a', 'A', { places: ['SF'] }) }),
    match('b', 'B', 70, { job: job('b', 'B', { places: ['San Jose, CA'] }) }),
    match('c', 'C', 70, { job: job('c', 'C', { places: ['San Francisco, CA', 'New York, NY'] }) }),
    match('d', 'D', 70, { job: job('d', 'D', { places: ['NYC'] }) }),
    match('e', 'E', 70, { job: job('e', 'E', { places: ['Remote - US'], remote: 'remote' }) }),
  ];

  it('with the index: one option a metro, a filter that finds every spelling, one label on the card', async () => {
    await ensureRolePlaces();
    expect(placeOptions(rows)).toEqual(['SF Bay Area', 'New York']);
    const sf = filterMatches(rows, { ...DEFAULT_FILTERS, place: 'SF Bay Area' });
    expect(sf.map((m) => m.id)).toEqual(['a', 'b', 'c']);
    // a filter kept from before, as a city's name, means the same
    expect(filterMatches(rows, { ...DEFAULT_FILTERS, place: 'San Francisco' }).map((m) => m.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(filterMatches(rows, { ...DEFAULT_FILTERS, place: 'New York' }).map((m) => m.id)).toEqual([
      'c',
      'd',
    ]);
    expect(whereWords(rows[0]!.job).place).toBe('SF Bay Area');
    expect(whereWords(rows[1]!.job).place).toBe('SF Bay Area');
    expect(whereWords(rows[2]!.job)).toMatchObject({
      place: 'SF Bay Area and 1 more',
      all: 'SF Bay Area; New York',
    });
    expect(whereWords(rows[4]!.job).place).toBe('Remote');
  });

  it('before the index is there: the words as written, as before', () => {
    resetRolePlacesForTests();
    expect(filterMatches(rows, { ...DEFAULT_FILTERS, place: 'San Francisco' }).map((m) => m.id)).toEqual([
      'c',
    ]);
    expect(whereWords(rows[1]!.job).place).toBe('San Jose');
    expect(placeOptions(rows)).toContain('San Jose');
  });
});

// ---- the sample server ------------------------------------------------------------------------------------------------------

describe('the sample server estimates as the server does', () => {
  it('a sample posting reads as a posting: what it asks, what is a bonus, and nothing else', () => {
    const stripe = SAMPLE_JOBS.find((j) => j.id === 'j_stripe_swe_intern')!;
    const text = postingText(stripe);
    expect(text).toContain('Requirements\n- Experience with Go, Java or Ruby');
    expect(text).toContain('Preferred qualifications\n- Coursework in distributed systems is a plus');
    expect(text).toContain('Pursuing a BS in Computer Science');
  });

  it('the wider sample: many companies, the Bay Area written several ways, no id shared with the listed sample', () => {
    expect(SAMPLE_MORE.length).toBeGreaterThan(60);
    expect(new Set(SAMPLE_MORE.map((j) => j.company)).size).toBeGreaterThan(20);
    const ids = new Set([...SAMPLE_JOBS, ...SAMPLE_MORE].map((j) => j.id));
    expect(ids.size).toBe(SAMPLE_JOBS.length + SAMPLE_MORE.length);
    const places = new Set(SAMPLE_MORE.flatMap((j) => j.places));
    for (const p of ['SF', 'San Francisco, CA', 'San Jose, CA', 'NYC', 'New York, NY'])
      expect(places.has(p)).toBe(true);
  });

  it('with no wider sample (the tests of the listed sample), a filter brings nothing more and no company has more', async () => {
    await ensureRolePlaces();
    const sim = createRolesSim({ step: 50 });
    const profile: RoleProfile = {
      level: 'student',
      graduation: `${GRAD}-05`,
      degree: 'bachelor',
      field: 'Computer Science',
      courses: [],
      experience: [
        {
          title: 'Software Engineering Intern',
          org: 'Brex',
          fullTime: false,
          family: 'engineering',
          text: 'Built a reconciliation service in Go; wrote SQL reports.',
        },
      ],
      projects: [],
      skills: [
        { name: 'Go', from: 'written' },
        { name: 'SQL', from: 'written' },
      ],
      kinds: [{ title: 'Software engineer', family: 'engineering', on: true }],
      wants: { levels: [], places: [], notPlaces: [], remote: false },
      eligibility: {},
      sources: ['resume'],
      fullTimeMonths: 0,
    };
    await sim.handle('/roles/profile', { save: profile });
    const s = await sim.handle('/roles/search', {});
    expect(s.ok && (s.value as RolesSearchResponse).held).toBeUndefined();
    const l = await sim.handle('/roles/list', { view: 'matches', filter: { place: 'New York', minFit: 0 } });
    expect(l.ok).toBe(true);
    if (!l.ok) return;
    const v = l.value as RolesListResponse;
    // only roles of the listed sample that are in New York, each with a number
    expect(v.more!.length).toBeGreaterThan(0);
    const listed = v.matches.filter((m) => v.more!.includes(m.id));
    expect(
      listed.every(
        (m) => m.job.places.some((p) => /New York|NYC/.test(p)) && typeof m.fit?.score === 'number',
      ),
    ).toBe(true);
    expect(listed.every((m) => SAMPLE_JOBS.some((j) => j.id === m.job.id))).toBe(true);
  });
});
