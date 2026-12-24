import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Claude } from '../../functions/_shared/claude.ts';
import { censusPeople } from '../../functions/_shared/search/census.ts';
import { loadCompanyFacts } from '../../functions/_shared/search/companyFacts.ts';
import {
  dateOf,
  educationOf,
  experienceOf,
  pageOf,
  pickPeople,
  profilePath,
  runReadingStep,
  saveProfile,
  schoolsRead,
} from '../../functions/_shared/search/reading.ts';
import { addPerson, api, fakeNet, instant, jsonRes, signedInUser, UNIPILE } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

/**
 * Profile reading on the server (plan 33): company pages and profiles read inside their ledger shares, About filled
 * where Orbit had none, and Claude's reading kept only where its quotes are really in the text.
 */

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const NOW = new Date('2026-11-08T12:00:00Z');

const RAMP_PAGE = {
  object: 'CompanyProfile',
  id: '1406226',
  name: 'Ramp',
  description: 'Ramp is a finance platform. We raised a $150M Series D led by Founders Fund.',
  tagline: 'The AI finance platform',
  public_identifier: 'ramp',
  website: 'https://ramp.com',
  industry: ['Financial Services'],
  employee_count: 2900,
  employee_count_range: { from: 1001, to: 5000 },
  foundation_date: '01/01/2019',
  locations: [{ city: 'New York', area: 'NY', country: 'US', is_headquarter: true }],
  insights: { employeesCount: { totalCount: 2900, growthGraph: [{ monthRange: 12, growthPercentage: 48 }] } },
};

describe('shapes', () => {
  it('reads Unipile dates, jobs and company pages', () => {
    expect(dateOf('1/1/2025')).toBe('2025-01');
    expect(dateOf('11/3/2019')).toBe('2019-11');
    expect(dateOf({ year: 2021, month: 6 })).toBe('2021-06');
    expect(dateOf('2024-03-01')).toBe('2024-03');
    expect(dateOf(null)).toBeUndefined();
    expect(
      experienceOf([
        { position: 'Founder', company: 'Lumen', company_id: '555', start: '1/1/2025', end: null },
        { position: 'SWE', company: 'Google', company_id: 1441, start: '6/1/2021', end: '12/1/2024' },
        { status: 'Full-time' },
      ]),
    ).toEqual([
      { title: 'Founder', company: 'Lumen', companyId: '555', current: true, start: '2025-01' },
      {
        title: 'SWE',
        company: 'Google',
        companyId: '1441',
        current: false,
        start: '2021-06',
        end: '2024-12',
      },
    ]);
    // schools with the major ("field of study"), for a search by major; a row with no school is dropped
    expect(
      educationOf([
        {
          school: 'University of California, Berkeley',
          degree: 'BA',
          field_of_study: 'Mathematics',
          start: '8/1/2021',
          end: '5/1/2025',
        },
        { school: 'Lowell High School' },
        { degree: 'MS' },
      ]),
    ).toEqual([
      {
        school: 'University of California, Berkeley',
        degree: 'BA',
        field: 'Mathematics',
        start: '2021-08',
        end: '2025-05',
      },
      { school: 'Lowell High School' },
    ]);
    expect(educationOf(undefined)).toEqual([]);
    expect(pageOf('1406226', RAMP_PAGE)).toMatchObject({
      name: 'Ramp',
      employeeCount: 2900,
      growth12m: 48,
      foundedYear: 2019,
      industries: ['Financial Services'],
      hq: 'New York, NY, US',
    });
  });

  it('keeps the census company ids', () => {
    expect(
      censusPeople([{ id: 'A', name: 'Ana', current_positions: [{ company: 'Ramp', company_id: 1406226 }] }]),
    ).toEqual([
      {
        memberId: 'A',
        name: 'Ana',
        companies: ['Ramp'],
        companyIds: { Ramp: '1406226' },
        headline: undefined,
        location: undefined,
      },
    ]);
  });
});

/** A Claude stand-in: answers people with one true quote and one made up, companies with a stage. */
function fakeClaude(calls: string[]): Claude {
  return {
    configured: true,
    structured: (async (req: { task: string; user: string; system: string }) => {
      calls.push(req.user);
      if (req.system.startsWith('You read the LinkedIn About sections of companies'))
        return {
          ok: true,
          data: {
            companies: [
              {
                company: 'C1',
                stage: 'series_b_plus',
                quote: 'raised a $150M Series D',
                kind: 'startup',
                what: 'Corporate cards and spend',
              },
            ],
          },
          model: 'claude-haiku-5-5',
          costUsd: 0,
          usage: {},
        };
      // the profiles of one step share a read time, so their order in the request is not fixed: answer for the block
      // that holds Ana's About, whichever number it has
      const ana = /<person id="(P\d+)">\n[^<]*Building Lumen/.exec(req.user)?.[1] ?? 'P1';
      return {
        ok: true,
        data: {
          people: [
            {
              person: ana,
              facts: [
                { kind: 'stage', value: 'seed', company: 'Lumen', quote: 'we just closed our seed round' },
                { kind: 'team_size', value: '9', company: 'Lumen', quote: 'a team of 9' },
                {
                  kind: 'focus',
                  value: 'AI agents for insurance',
                  company: '',
                  quote: 'AI agents for insurance claims',
                },
                // not in the text: dropped
                { kind: 'signal', value: 'raising', company: '', quote: 'we are raising a Series A now' },
                { kind: 'signal', value: 'hiring', company: '', quote: "We're hiring engineers" },
              ],
            },
          ],
        },
        model: 'claude-haiku-5-5',
        costUsd: 0,
        usage: {},
      };
    }) as unknown as Claude['structured'],
  };
}

describe('a reading step', () => {
  it('reads company pages and profiles inside its shares, fills About, keeps only quoted facts', async () => {
    const { userId, token } = await signedInUser(t);
    const ana = await addPerson(t, userId, { name: 'Ana Park', memberId: 'ACoAna' });
    const ben = await addPerson(t, userId, { name: 'Ben Ode', memberId: 'ACoBen' });
    await t.db.sql`update orbit.people set headline = 'Founder @ Lumen' where id = ${ana}::uuid`;
    await t.db.sql`update orbit.people set summary = 'Written by the student' where id = ${ben}::uuid`;
    // the census saw Ben at Ramp, with Ramp's LinkedIn id
    await t.db.sql`
      insert into orbit.facet_assertions (user_id, person_id, kind, value, positive, source, ref)
      values (${userId}::uuid, ${ben}::uuid, 'company', 'Ramp', true, 'census', '1406226')`;
    const net = fakeNet((c) => {
      if (c.url.startsWith(`${UNIPILE}/api/v1/linkedin/company/1406226`)) return jsonRes(200, RAMP_PAGE);
      if (c.url.startsWith(`${UNIPILE}/api/v1/linkedin/company/555`))
        return jsonRes(200, { id: '555', name: 'Lumen', employee_count: 9, website: 'https://lumen.dev' });
      if (c.url.startsWith(`${UNIPILE}/api/v1/users/ACoAna`))
        return jsonRes(200, {
          summary:
            "Building Lumen: AI agents for insurance claims. We're hiring engineers, and we just closed our seed round with a team of 9.",
          work_experience: [{ position: 'Founder', company: 'Lumen', company_id: '555', start: '1/1/2025' }],
          education: [
            { school: 'UC Berkeley', degree: 'BA', field_of_study: 'Applied Mathematics', end: '5/1/2024' },
          ],
        });
      if (c.url.startsWith(`${UNIPILE}/api/v1/users/ACoBen`))
        return jsonRes(200, {
          summary: 'Finance at Ramp.',
          work_experience: [{ position: 'Finance', company: 'Ramp', company_id: '1406226' }],
          education: [],
        });
      return undefined;
    });
    const calls: string[] = [];
    const deps = {
      fetch: net.fetch,
      apiKey: 'k',
      baseUrl: UNIPILE,
      claude: fakeClaude(calls),
      sleep: instant,
      random: () => 0,
      clock: Date.now,
    };
    const step = await runReadingStep(t.db, deps, userId, 'acc-r', NOW);
    expect(step).toMatchObject({ companies: 1, profiles: 2 });
    // profiles ask for About, experience and schools without telling the person
    const profileCall = net.calls.find((c) => c.url.includes('/users/ACoAna'))!;
    expect(profileCall.url).toContain('notify=false');
    expect(profileCall.url).toContain(
      'linkedin_sections=about&linkedin_sections=experience&linkedin_sections=education',
    );

    const people = await t.db.sql<{ id: string; summary: string | null }>`
      select id, summary from orbit.people where id = any(${[ana, ben]}::uuid[])`;
    const summary = Object.fromEntries(people.map((p) => [p.id, p.summary]));
    expect(summary[ana]).toContain('Building Lumen');
    // an About someone else wrote is never replaced
    expect(summary[ben]).toBe('Written by the student');
    // the school from the education section lands on the person; Ben listed none
    const schools = await t.db.sql<{ id: string; school: string | null }>`
      select id, school from orbit.people where id = any(${[ana, ben]}::uuid[])`;
    const school = Object.fromEntries(schools.map((p) => [p.id, p.school]));
    expect(school[ana]).toBe('UC Berkeley');
    expect(school[ben]).toBeNull();

    const [read] = await t.db.sql<{
      reading: Record<string, unknown>;
      experience: unknown[];
      education: unknown[];
    }>`
      select reading, experience, education from orbit.profile_reads where person_id = ${ana}::uuid`;
    expect(read!.experience).toHaveLength(1);
    expect(read!.education).toEqual([
      { school: 'UC Berkeley', degree: 'BA', field: 'Applied Mathematics', end: '2024-05' },
    ]);
    expect(read!.reading).toMatchObject({
      stage: { value: 'seed', quote: 'we just closed our seed round', company: 'Lumen' },
      teamSize: { value: 9, quote: 'a team of 9' },
      focus: [{ value: 'AI agents for insurance' }],
      signals: [{ value: 'hiring' }],
    });
    // the made-up quote did not survive
    expect(JSON.stringify(read!.reading)).not.toContain('raising');

    // Ramp's page: a shared fact with headcount, founding year, growth, and the stage its own About states
    const { facts } = await loadCompanyFacts(t.db);
    const ramp = facts.find((f) => f.linkedinId === '1406226');
    expect(ramp).toMatchObject({
      source: 'linkedin',
      name: 'Ramp',
      teamSize: 2900,
      foundedYear: 2019,
      growth12m: 48,
      stage: 'series_b_plus',
      stageEvidence: 'raised a $150M Series D',
      kind: 'startup',
    });

    // the next step reads Lumen's page (named by Ana's job) and nobody already read
    const again = await runReadingStep(t.db, deps, userId, 'acc-r', NOW);
    expect(again).toMatchObject({ companies: 1, profiles: 0 });

    // the browser's pull
    const call = api(t, fakeNet());
    const got = await call<{
      profiles: { personId: string; reading?: unknown; education?: unknown[] }[];
      progress: { read: number };
    }>('/search/profiles', token);
    expect(got.body.profiles.map((p) => p.personId).sort()).toEqual([ana, ben].sort());
    // the major goes to the browser with the profile; Ben's profile listed no school
    const byId = Object.fromEntries(got.body.profiles.map((p) => [p.personId, p]));
    expect(byId[ana]!.education).toEqual([
      { school: 'UC Berkeley', degree: 'BA', field: 'Applied Mathematics', end: '2024-05' },
    ]);
    expect(byId[ben]!.education).toBeUndefined();
    expect(got.body.progress.read).toBe(2);
  });

  it('plan 34 B1: a second student with the same person gets the first read and its reading, with no request', async () => {
    // the first test's student read Ana (ACoAna) with Claude; another student who has her reads nothing new
    const { userId } = await signedInUser(t);
    const ana2 = await addPerson(t, userId, { name: 'Ana Park', memberId: 'ACoAna' });
    const net = fakeNet(() => jsonRes(500, {}));
    const calls: string[] = [];
    const step = await runReadingStep(
      t.db,
      {
        fetch: net.fetch,
        apiKey: 'k',
        baseUrl: UNIPILE,
        claude: fakeClaude(calls),
        sleep: instant,
        random: () => 0,
        clock: Date.now,
      },
      userId,
      'acc-r2',
      NOW,
      { mode: 'ask', personIds: [ana2] },
    );
    expect(step.profiles).toBe(1);
    expect(net.calls.filter((c) => c.url.includes('/api/v1/users/'))).toHaveLength(0);
    // no model call for her either: the same text, the same reading
    expect(calls.filter((u) => u.includes('Building Lumen'))).toHaveLength(0);
    const [mine] = await t.db.sql<{ reading: Record<string, unknown>; about: string; education: unknown[] }>`
      select reading, about, education from orbit.profile_reads
       where user_id = ${userId}::uuid and person_id = ${ana2}::uuid`;
    expect(mine!.about).toContain('Building Lumen');
    // the schools come along with the shared read
    expect(mine!.education).toEqual([
      { school: 'UC Berkeley', degree: 'BA', field: 'Applied Mathematics', end: '2024-05' },
    ]);
    expect(mine!.reading).toMatchObject({ stage: { value: 'seed' }, teamSize: { value: 9 } });
    const [p] = await t.db.sql<{
      summary: string | null;
    }>`select summary from orbit.people where id = ${ana2}::uuid`;
    expect(p!.summary).toContain('Building Lumen');
    const [s] = await t.db.sql<{
      school: string | null;
    }>`select school from orbit.people where id = ${ana2}::uuid`;
    expect(s!.school).toBe('UC Berkeley');
  });

  it('stops at its share of the profile ledger and reads by pattern without Claude', async () => {
    const { userId } = await signedInUser(t);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++)
      ids.push(await addPerson(t, userId, { name: `Pat ${i}`, memberId: `ACoPat${i}` }));
    const day = NOW.toISOString().slice(0, 10);
    // background reads may fill the profile ledger to 60 of 100: one left
    await t.db.sql`
      insert into public.orbit_proxy_counters (bucket, count, expires_at)
      values (${`connectors:li:profile:${day}:acc-p`}, 59, now() + interval '1 day')`;
    const net = fakeNet((c) =>
      c.url.includes('/api/v1/users/')
        ? jsonRes(200, {
            summary: 'Founding engineer at a Series A startup. Team of 14.',
            work_experience: [],
          })
        : undefined,
    );
    const step = await runReadingStep(
      t.db,
      { fetch: net.fetch, apiKey: 'k', baseUrl: UNIPILE, sleep: instant, random: () => 0, clock: Date.now },
      userId,
      'acc-p',
      NOW,
    );
    expect(step).toMatchObject({ profiles: 1, stopped: 'ledger' });
    const [r] = await t.db.sql<{ reading: Record<string, unknown> }>`
      select reading from orbit.profile_reads where user_id = ${userId}::uuid`;
    expect(r!.reading).toMatchObject({ stage: { value: 'series_a' }, teamSize: { value: 14 } });
  });

  it('schools LinkedIn did not give are never saved as none, and are asked for again after a week', async () => {
    expect(profilePath('acc', 'ACoX')).toContain('linkedin_sections=education');
    expect(schoolsRead({})).toBe(false);
    expect(schoolsRead({ education: [] })).toBe(true);
    expect(schoolsRead({ education: [], throttled_sections: ['education'] })).toBe(false);
    expect(schoolsRead({ education: [{ school: 'MIT' }], throttled_sections: ['skills'] })).toBe(true);

    const { userId } = await signedInUser(t);
    const id = await addPerson(t, userId, { name: 'Sol Reyes', memberId: 'ACoSol' });
    const jobs = [{ position: 'Analyst', company: 'Acme' }];
    const kept = async () =>
      (
        await t.db.sql<{ education: { school: string }[]; dated: boolean; page: { school: string }[] }>`
          select r.education, r.schools_at is not null as dated, g.education as page
            from orbit.profile_reads r join orbit_private.profile_pages g on g.member_id = r.member_id
           where r.person_id = ${id}::uuid`
      )[0]!;
    const candidates = async () => (await pickPeople(t.db, userId, 10)).map((c) => c.id);
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000);

    // a read without the section, as the logo job made them: nothing known, so due again once a week old
    await saveProfile(t.db, userId, id, 'ACoSol', { work_experience: jobs }, 'background', ago(1));
    expect(await kept()).toMatchObject({ education: [], dated: false });
    expect(await candidates()).toEqual([]);
    await t.db
      .sql`update orbit.profile_reads set read_at = ${ago(8).toISOString()}::timestamptz where person_id = ${id}::uuid`;
    await t.db
      .sql`update orbit_private.profile_pages set read_at = ${ago(8).toISOString()}::timestamptz where member_id = 'ACoSol'`;
    expect(await candidates()).toEqual([id]);

    // the background step does not take the shared copy that has no schools either: it asks LinkedIn
    const net = fakeNet((c) =>
      c.url.includes('/api/v1/users/ACoSol')
        ? jsonRes(200, { work_experience: jobs, education: [{ school: 'Rice University' }] })
        : undefined,
    );
    const step = await runReadingStep(
      t.db,
      { fetch: net.fetch, apiKey: 'k', baseUrl: UNIPILE, sleep: instant, random: () => 0, clock: Date.now },
      userId,
      'acc-sol',
      new Date(),
    );
    expect(step.profiles).toBe(1);
    expect(net.calls.filter((c) => c.url.includes('/users/ACoSol'))).toHaveLength(1);
    const rice = [{ school: 'Rice University' }];
    expect(await kept()).toEqual({ education: rice, dated: true, page: rice });
    const [p] = await t.db.sql<{
      school: string | null;
    }>`select school from orbit.people where id = ${id}::uuid`;
    expect(p!.school).toBe('Rice University');
    expect(await candidates()).toEqual([]);

    // a later read that leaves the section out keeps what was found; one that says "none" is believed
    await saveProfile(t.db, userId, id, 'ACoSol', { work_experience: jobs }, 'background', new Date());
    expect(await kept()).toEqual({ education: rice, dated: true, page: rice });
    await saveProfile(
      t.db,
      userId,
      id,
      'ACoSol',
      { work_experience: jobs, education: [] },
      'background',
      new Date(),
    );
    expect(await kept()).toEqual({ education: [], dated: true, page: [] });
  });

  it('the read route checks its input and needs LinkedIn', async () => {
    const { userId, token } = await signedInUser(t);
    const p = await addPerson(t, userId, { name: 'Ida Lane', memberId: 'ACoIda' });
    const call = api(t, fakeNet());
    expect((await call('/search/read', token, { personIds: [] })).status).toBe(400);
    expect((await call('/search/read', token, { personIds: Array(7).fill(p) })).status).toBe(400);
    const off = await call<{ ok: boolean; reason: string }>('/search/read', token, { personIds: [p] });
    expect(off.body).toMatchObject({ ok: false });
  });
});
