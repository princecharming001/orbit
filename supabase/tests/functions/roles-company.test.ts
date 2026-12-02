/**
 * Plan 48 on PGlite: a company's roles found on demand when a student searches for it by name, with every outside
 * service faked (no real network):
 *   - a company with nothing in the pool: its board is found by name on the public board APIs (Greenhouse here), kept
 *     in job_boards for everyone, read, and its roles listed for the student with their estimates
 *   - words that may not be a company (a guess): only boards that say their own name are asked, and a board with
 *     another name is not taken
 *   - a company with its own careers site (Google): no board is guessed at; a web search kept to its own site, within
 *     the student's Exa allowance, and only a posting's own page becomes a role
 *   - bounded: one look a company every few hours (a second ask makes no request), a few looks a day per student, and
 *     a look under way is not started twice (in production it runs after the answer, and the browser asks again)
 *   - nothing found: said plainly, never filled with other companies' roles; LinkedIn is never asked
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { RoleProfile, RolesCompanyResponse } from '../../../packages/core/src/roles/types.ts';
import { forgetFeatures } from '../../functions/_shared/features.ts';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import {
  COMPANY_CACHE_MS,
  COMPANY_FETCHES_PER_DAY,
  slugsOf,
  webTitle,
} from '../../functions/_shared/roles/company.ts';
import { resetIdfForTests } from '../../functions/_shared/roles/features.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import {
  ALL_KEYS,
  APP,
  agentConfig,
  anthropic,
  BASE,
  fakeNet,
  jsonRes,
  type NetCall,
  SECRET,
  signedInUser,
} from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';
import { fakeRolesModel } from '../helpers/rolesModel.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});
beforeEach(async () => {
  await t.pg.exec(`delete from orbit.role_matches; delete from orbit.role_searches; delete from orbit.role_profiles;
    delete from orbit_private.jobs; delete from orbit_private.job_boards; delete from orbit_private.job_board_lookups;
    delete from orbit_private.role_company_fetches; delete from orbit_private.roles_usage;
    delete from orbit_private.feature_launch; delete from orbit.usage_ledger;`);
  resetIdfForTests();
  forgetFeatures(t.db);
});

// before the sessions the tests sign in with expire, however far it is moved on
let clockMs = Date.parse('2026-11-20T15:00:00Z');
const now = () => new Date(clockMs);

const DUOLINGO_JOBS = {
  jobs: [
    {
      id: 4401,
      title: 'Software Engineer Intern',
      company_name: 'Duolingo',
      location: { name: 'Pittsburgh, PA' },
      absolute_url: 'https://boards.greenhouse.io/duolingo/jobs/4401',
      updated_at: '2026-11-28T10:00:00Z',
      first_published: '2026-11-28T10:00:00Z',
    },
    {
      id: 4402,
      title: 'Data Science Intern',
      company_name: 'Duolingo',
      location: { name: 'New York, NY' },
      absolute_url: 'https://boards.greenhouse.io/duolingo/jobs/4402',
      updated_at: '2026-11-27T10:00:00Z',
      first_published: '2026-11-27T10:00:00Z',
    },
    {
      id: 4403,
      title: 'Senior Staff Software Engineer',
      company_name: 'Duolingo',
      location: { name: 'Pittsburgh, PA' },
      absolute_url: 'https://boards.greenhouse.io/duolingo/jobs/4403',
      updated_at: '2026-11-26T10:00:00Z',
      first_published: '2026-11-26T10:00:00Z',
    },
  ],
};

const GOOGLE_TEXT = (role: string) =>
  `${role}\nLocations: Mountain View, CA; New York, NY\nMinimum qualifications:\nCurrently pursuing a Bachelor's degree in Computer Science or a related technical field.\nExperience in software development in one or more of Java, C++, Python or Go.\nPreferred qualifications:\nExperience with SQL and data analysis.\nAbout the job\nWork with a host team of Google engineers on a real project over 12 to 14 weeks, and ship code that reaches users.`;

/** The outside world: the job boards, Exa and the model, each call kept. */
function world() {
  const exa: { body: Record<string, unknown> }[] = [];
  /** while set, Duolingo's board answers only once it is let go */
  const gate: { held?: Promise<void> } = {};
  const boards = (c: NetCall): Response | Promise<Response> | undefined => {
    const u = new URL(c.url);
    if (u.hostname === 'boards-api.greenhouse.io' && u.pathname === '/v1/boards/duolingo/jobs') {
      return gate.held ? gate.held.then(() => jsonRes(200, DUOLINGO_JOBS)) : jsonRes(200, DUOLINGO_JOBS);
    }
    if (u.hostname === 'boards-api.greenhouse.io' && u.pathname === '/v1/boards/blorp/jobs')
      return jsonRes(200, {
        jobs: [{ ...DUOLINGO_JOBS.jobs[0], id: 9, company_name: 'Blorp Labs International' }],
      });
    if (u.hostname === 'api.exa.ai' && u.pathname === '/search') {
      exa.push({ body: c.body as Record<string, unknown> });
      return jsonRes(200, {
        results: [
          {
            url: 'https://www.google.com/about/careers/applications/jobs/results/1111111111-software-engineering-intern-bs?utm_source=x',
            title: 'Software Engineering Intern, BS, Summer 2027 — Google Careers',
            text: GOOGLE_TEXT('Software Engineering Intern, BS, Summer 2027'),
            publishedDate: '2026-11-25T00:00:00.000Z',
          },
          {
            url: 'https://www.google.com/about/careers/applications/jobs/results/2222222222-data-analyst-intern',
            title: 'Data Analyst Intern, Summer 2027 | Google Careers',
            text: GOOGLE_TEXT('Data Analyst Intern, Summer 2027'),
          },
          // a search page and a landing page are not postings
          {
            url: 'https://www.google.com/about/careers/applications/jobs/results/?q=intern',
            title: 'Search jobs — Google Careers',
            text: GOOGLE_TEXT('Jobs'),
          },
          {
            url: 'https://www.google.com/about/careers/',
            title: 'Google Careers',
            text: GOOGLE_TEXT('Careers'),
          },
        ],
        costDollars: { total: 0.015 },
      });
    }
    return undefined;
  };
  const claude = anthropic(fakeRolesModel());
  const net = fakeNet(claude.answer, boards);
  return { net, exa, claude, gate };
}

function harness(o: { waitUntil?: (p: Promise<unknown>) => void } = {}) {
  const w = world();
  const handler = makeApiHandler({
    env: {
      googleClientId: 'client-id-placeholder.apps.googleusercontent.com',
      googleClientSecret: 'client-secret-placeholder',
      googleRedirectUri: `${BASE}/auth/google/callback`,
      sessionSecret: SECRET,
      appUrl: APP,
      ownerId: '00000000-0000-4000-8000-0000000000ff',
      features: ['roles'],
    },
    db: t.db,
    fetch: w.net.fetch,
    take: memoryTake(),
    now,
    agent: agentConfig(w.net, ALL_KEYS),
    ...(o.waitUntil ? { waitUntil: o.waitUntil } : {}),
  });
  const call = async <T>(path: string, token: string, body: unknown) => {
    const r = await handler(
      new Request(`${BASE}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    return { status: r.status, body: (await r.json()) as T };
  };
  const company = (token: string, body: { company: string; guess?: boolean }) =>
    call<RolesCompanyResponse>('/roles/company', token, body);
  /** requests to anything but the model */
  const outside = () => w.net.calls.filter((c) => !c.url.startsWith('https://api.anthropic.com/'));
  return { ...w, call, company, outside };
}

const profile: RoleProfile = {
  level: 'student',
  graduation: '2028-05',
  degree: 'bachelor',
  field: 'Computer Science',
  school: 'Stanford',
  courses: [],
  experience: [
    {
      title: 'Software Engineering Intern',
      org: 'Ramp',
      start: '2026-06',
      end: '2026-08',
      fullTime: false,
      text: 'Built payment services in Python and Go; wrote SQL reports.',
    },
  ],
  projects: [],
  skills: [
    { name: 'Python', from: 'written' },
    { name: 'SQL', from: 'written' },
  ],
  kinds: [{ title: 'Software engineer', family: 'engineering', on: true }],
  wants: { levels: [], places: ['New York'], notPlaces: [], remote: false },
  eligibility: {},
  sources: ['resume'],
  fullTimeMonths: 0,
};

async function student(h: ReturnType<typeof harness>) {
  const u = await signedInUser(t);
  const r = await h.call('/roles/profile', u.token, { save: profile });
  expect(r.status).toBe(200);
  return u;
}

describe('a company found by name on the public job boards', () => {
  it('finds its Greenhouse board, keeps it for everyone, and lists its roles at the student level', async () => {
    const h = harness();
    const u = await student(h);
    const r = await h.company(u.token, { company: 'Duolingo' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ company: 'Duolingo', state: 'ready', known: true, via: 'board' });
    // the internships, at any kind and any place; not the senior role
    expect(r.body.matches.map((m) => m.job.title).sort()).toEqual([
      'Data Science Intern',
      'Software Engineer Intern',
    ]);
    expect(r.body.matches.every((m) => m.job.companyName === 'Duolingo')).toBe(true);
    expect(r.body.matches.every((m) => m.fit?.estimated === true)).toBe(true);
    expect(r.body.open).toBe(3);
    // every service was asked by the company's own name, side by side, and Greenhouse answered
    const asked = h.outside().map((c) => new URL(c.url).hostname);
    expect(new Set(asked)).toEqual(
      new Set([
        'boards-api.greenhouse.io',
        'api.lever.co',
        'api.ashbyhq.com',
        'api.smartrecruiters.com',
        'apply.workable.com',
      ]),
    );
    expect(asked.some((x) => /linkedin|unipile/.test(x))).toBe(false);
    // the board joins the pool, read every day for everyone
    const [board] = await t.db.sql<{
      service: string;
      token: string;
      found_via: string;
      company_key: string;
    }>`
      select service, token, found_via, company_key from orbit_private.job_boards`;
    expect(board).toEqual({
      service: 'greenhouse',
      token: 'duolingo',
      found_via: 'name',
      company_key: 'duolingo',
    });
    const [look] = await t.db.sql<{ state: string; via: string; roles: number }>`
      select state, via, roles from orbit_private.role_company_fetches`;
    expect(look).toEqual({ state: 'found', via: 'board', roles: 3 });
    // another student asks: from the pool, with no request at all and no look of theirs used
    const before = h.outside().length;
    const v = await student(h);
    const again = await h.company(v.token, { company: 'duolingo' });
    expect(again.body.matches).toHaveLength(2);
    expect(h.outside().length).toBe(before);
    const [used] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.usage_ledger where user_id = ${v.userId}::uuid and provider = 'roles'`;
    expect(used!.n).toBe(0);
    expect(h.claude.requests).toHaveLength(0);
  });

  it('a guess asks only the boards that say their own name, and takes none that names another company', async () => {
    const h = harness();
    const u = await student(h);
    const r = await h.company(u.token, { company: 'Blorp', guess: true });
    expect(r.body).toMatchObject({ state: 'ready', known: false, matches: [], open: 0 });
    expect(new Set(h.outside().map((c) => new URL(c.url).hostname))).toEqual(
      new Set(['boards-api.greenhouse.io', 'api.smartrecruiters.com']),
    );
    const boards = await t.db.sql`select 1 from orbit_private.job_boards`;
    expect(boards).toHaveLength(0);
  });

  it('the names a board goes by, from the company name', () => {
    expect(slugsOf('Jane Street')).toEqual(['janestreet', 'jane-street']);
    expect(slugsOf('Duolingo, Inc.')).toEqual(['duolingo']);
  });
});

describe('a company with its own careers site', () => {
  it('Google: a web search kept to its own site, only posting pages kept, within the Exa allowance; no board guessed', async () => {
    const h = harness();
    const u = await student(h);
    const r = await h.company(u.token, { company: 'google' });
    expect(r.body).toMatchObject({ company: 'Google', state: 'ready', known: true, via: 'web' });
    expect(r.body.matches.map((m) => m.job.title).sort()).toEqual([
      'Data Analyst Intern, Summer 2027',
      'Software Engineering Intern, BS, Summer 2027',
    ]);
    // the posting's own page, its tracking taken off; where it is, from the posting
    const swe = r.body.matches.find((m) => m.job.title.startsWith('Software'))!;
    expect(swe.job.url).toBe(
      'https://www.google.com/about/careers/applications/jobs/results/1111111111-software-engineering-intern-bs',
    );
    expect(swe.job.places).toEqual(['Mountain View, CA', 'New York, NY']);
    expect(swe.fit?.estimated).toBe(true);
    // one search, kept to Google's site, for an internship; no job board was asked about Google
    expect(h.exa).toHaveLength(1);
    expect(h.exa[0]!.body).toMatchObject({ includeDomains: ['google.com'], numResults: 8 });
    expect(String(h.exa[0]!.body.query)).toMatch(/^Google .*internship/);
    expect(h.outside().filter((c) => !c.url.startsWith('https://api.exa.ai/'))).toHaveLength(0);
    // the student's Exa allowance pays for it, as every Exa call is paid
    const [spent] = await t.db.sql<{ usd: string }>`
      select sum(cost_usd)::text as usd from orbit.usage_ledger where user_id = ${u.userId}::uuid and provider = 'exa'`;
    expect(Number(spent!.usd)).toBeCloseTo(0.015, 5);
    // read closely when opened: the posting's own lists, in code
    const one = await h.call<{ match: { posting?: { ask: { text: string; met?: boolean }[] } } }>(
      '/roles/score',
      u.token,
      { matchId: swe.id },
    );
    expect(one.body.match.posting!.ask.map((l) => [l.text, !!l.met])).toEqual([
      ["Currently pursuing a Bachelor's degree in Computer Science or a related technical field.", true],
      ['Experience in software development in one or more of Java, C++, Python or Go.', true],
    ]);
    expect(h.claude.requests).toHaveLength(0);
  });

  it('with the Exa allowance used, nothing is searched and nothing is made up', async () => {
    const h = harness();
    const u = await student(h);
    await t.db.sql`
      insert into orbit.usage_ledger (user_id, provider, operation, units, cost_usd)
      values (${u.userId}::uuid, 'exa', 'search', 1, 0.5)`;
    const r = await h.company(u.token, { company: 'Google' });
    expect(r.body).toMatchObject({ state: 'ready', matches: [], open: 0 });
    expect(h.exa).toHaveLength(0);
  });

  it('a page title as a list shows it', () => {
    expect(webTitle('Software Engineer, Intern — Google Careers', 'Google')).toBe(
      'Software Engineer, Intern',
    );
    expect(webTitle('Data Analyst Intern | Google Careers', 'Google')).toBe('Data Analyst Intern');
    expect(webTitle('Jobs', 'Google')).toBeUndefined();
  });
});

describe('the cost stays bounded', () => {
  it('one look a company every few hours: asked again, no request; after that, looked for again', async () => {
    const h = harness();
    const u = await student(h);
    const first = await h.company(u.token, { company: 'Quokka Robotics' });
    expect(first.body).toMatchObject({ state: 'ready', matches: [], open: 0 });
    const asked = h.outside().length;
    expect(asked).toBeGreaterThan(0);
    const again = await h.company(u.token, { company: 'Quokka Robotics' });
    expect(again.body.matches).toEqual([]);
    expect(h.outside().length).toBe(asked);
    clockMs += COMPANY_CACHE_MS + 60_000;
    await h.company(u.token, { company: 'Quokka Robotics' });
    expect(h.outside().length).toBeGreaterThan(asked);
  });

  it(`at most ${COMPANY_FETCHES_PER_DAY} looks a day per student; then only what the pool has, and it says so`, async () => {
    const h = harness();
    const u = await student(h);
    for (let i = 0; i < COMPANY_FETCHES_PER_DAY; i++)
      await h.company(u.token, { company: `Nowhere Co ${i}` });
    const asked = h.outside().length;
    const capped = await h.company(u.token, { company: 'Duolingo' });
    expect(capped.body).toMatchObject({ state: 'ready', capped: true, matches: [] });
    expect(h.outside().length).toBe(asked);
    // the next day, the look is made
    clockMs += 86_400_000;
    const next = await h.company(u.token, { company: 'Duolingo' });
    expect(next.body.matches.length).toBe(2);
  });

  it('in production the look runs after the answer: fetching, never started twice, then the roles', async () => {
    const pending: Promise<unknown>[] = [];
    const h = harness({ waitUntil: (p) => pending.push(p) });
    const u = await student(h);
    let letGo = () => {};
    h.gate.held = new Promise<void>((r) => {
      letGo = r;
    });
    const first = await h.company(u.token, { company: 'Duolingo' });
    expect(first.body).toMatchObject({ state: 'fetching', matches: [] });
    expect(pending).toHaveLength(1);
    // asked again while it runs: still fetching, and no second look
    const meanwhile = await h.company(u.token, { company: 'Duolingo' });
    expect(meanwhile.body.state).toBe('fetching');
    expect(pending).toHaveLength(1);
    letGo();
    await Promise.all(pending);
    const done = await h.company(u.token, { company: 'Duolingo' });
    expect(done.body.state).toBe('ready');
    expect(done.body.matches).toHaveLength(2);
    const [looks] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.usage_ledger where provider = 'roles' and operation = 'company_fetch'`;
    expect(looks!.n).toBe(1);
  });

  it('nothing found: an empty answer for that company, never other companies roles', async () => {
    const h = harness();
    const u = await student(h);
    // a role elsewhere that names the word, as a skill would
    await h.company(u.token, { company: 'Duolingo' });
    const r = await h.company(u.token, { company: 'Quokka Robotics' });
    expect(r.body).toMatchObject({ company: 'Quokka Robotics', state: 'ready', matches: [], open: 0 });
    const bad = await h.call<{ error: { code: string } }>('/roles/company', u.token, { company: ' ' });
    expect(bad.status).toBe(400);
  });
});
