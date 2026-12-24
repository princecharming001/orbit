import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mainSchool } from '../../../packages/core/src/resume/schools.ts';
import {
  bestSchool,
  censusSchools,
  runSchoolCensusStep,
} from '../../functions/_shared/search/schoolCensus.ts';
import { addPerson, fakeNet, instant, jsonRes, signedInUser, UNIPILE } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

/**
 * School census: the student's connections searched one school at a time, so people get a school (and the alumni
 * mark) without a profile read each.
 */

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const NOW = new Date('2026-12-20T12:00:00Z');

describe('shapes', () => {
  it('picks the school to show and the schools to walk', () => {
    expect(
      mainSchool([
        { school: 'Lowell High School' },
        { school: 'UC Berkeley' },
        { school: 'Stanford University' },
      ]),
    ).toBe('UC Berkeley');
    expect(mainSchool([{ school: 'Dougherty Valley High School' }])).toBeUndefined();
    expect(mainSchool(undefined)).toBeUndefined();
    expect(censusSchools(null)).toEqual(['University of California, Berkeley', 'Stanford University']);
    // the student's own school is added once, never as a second Berkeley
    expect(censusSchools('UC Berkeley')).toHaveLength(2);
    expect(censusSchools('University of Michigan')).toEqual([
      'University of California, Berkeley',
      'Stanford University',
      'University of Michigan',
    ]);
    expect(
      bestSchool('University of California, Berkeley', [
        { id: '1', name: 'Berkeley College' },
        { id: '2786', name: 'University of California, Berkeley' },
      ]),
    ).toEqual({ id: '2786', name: 'University of California, Berkeley' });
    expect(
      bestSchool('Stanford University', [{ id: '9', name: 'Stanford Online High School' }]),
    ).toBeUndefined();
  });
});

describe('runSchoolCensusStep', () => {
  it('tags known connections at each school, keeps typed schools, marks alumni and resumes', async () => {
    const { userId } = await signedInUser(t);
    await t.db.sql`update orbit.users set school = 'UC Berkeley' where id = ${userId}::uuid`;
    const ana = await addPerson(t, userId, { name: 'Ana Park', memberId: 'ACoAna' });
    const ben = await addPerson(t, userId, { name: 'Ben Ode', memberId: 'ACoBen' });
    const cy = await addPerson(t, userId, { name: 'Cy Lee', memberId: 'ACoCy' });
    await t.db.sql`update orbit.people set school = 'Haas School of Business' where id = ${ben}::uuid`;
    const net = fakeNet((c) => {
      if (c.url.includes('/linkedin/search/parameters')) {
        const kw = new URL(c.url).searchParams.get('keywords') ?? '';
        return jsonRes(200, {
          items: kw.startsWith('Stanford')
            ? [{ id: '1792', title: 'Stanford University' }]
            : [{ id: '2786', title: 'University of California, Berkeley' }],
        });
      }
      if (c.url.includes('/linkedin/search?')) {
        const school = (c.body as { school?: string[] }).school?.[0];
        if (school === '2786')
          return jsonRes(200, {
            items: [
              { id: 'ACoAna', name: 'Ana Park', network_distance: 'DISTANCE_1' },
              { id: 'ACoBen', name: 'Ben Ode', network_distance: 'DISTANCE_1' },
              { id: 'ACoStranger', name: 'Not Known', network_distance: 'DISTANCE_1' },
            ],
            cursor: null,
          });
        return jsonRes(200, { items: [{ id: 'ACoCy', name: 'Cy Lee' }], cursor: null });
      }
      return undefined;
    });
    const deps = {
      fetch: net.fetch,
      apiKey: 'k',
      baseUrl: UNIPILE,
      sleep: instant,
      random: () => 0,
      clock: Date.now,
    };
    const step = await runSchoolCensusStep(t.db, deps, userId, 'acc-s', NOW);
    expect(step).toMatchObject({ pages: 2, matched: 3, allDone: false });
    // the searches are of 1st-degree connections with LinkedIn's school id
    const search = net.calls.find((c) => c.url.includes('/linkedin/search?'))!;
    expect(search.body).toMatchObject({ network_distance: [1], school: ['2786'] });

    const people = await t.db.sql<{ id: string; school: string | null; is_alumni: boolean | null }>`
      select id, school, is_alumni from orbit.people where id = any(${[ana, ben, cy]}::uuid[])`;
    const by = Object.fromEntries(people.map((p) => [p.id, p]));
    expect(by[ana]).toMatchObject({ school: 'University of California, Berkeley', is_alumni: true });
    // a school already on file is kept, and the alumni mark still lands
    expect(by[ben]).toMatchObject({ school: 'Haas School of Business', is_alumni: true });
    expect(by[cy]!.school).toBe('Stanford University');
    expect(by[cy]!.is_alumni).not.toBe(true);

    // both passes are done: the next run has nothing to walk and asks LinkedIn nothing
    const before = net.calls.length;
    expect(await runSchoolCensusStep(t.db, deps, userId, 'acc-s', NOW)).toMatchObject({
      pages: 0,
      allDone: true,
    });
    expect(net.calls.length).toBe(before);
  });

  it('stops at its ledger share', async () => {
    const { userId } = await signedInUser(t);
    const day = NOW.toISOString().slice(0, 10);
    await t.db.sql`
      insert into public.orbit_proxy_counters (bucket, count, expires_at)
      values (${`connectors:li:search:${day}:acc-full`}, 40, now() + interval '1 day')`;
    const net = fakeNet(() => jsonRes(500, {}));
    const deps = {
      fetch: net.fetch,
      apiKey: 'k',
      baseUrl: UNIPILE,
      sleep: instant,
      random: () => 0,
      clock: Date.now,
    };
    // the school ids are already known from the first test's student; the share is spent
    expect(await runSchoolCensusStep(t.db, deps, userId, 'acc-full', NOW)).toMatchObject({
      pages: 0,
      stopped: 'ledger',
    });
    expect(net.calls).toHaveLength(0);
    // a pass that has not started still has its row: the queue sees there is work left
    const rows = await t.db.sql<{ school: string; pass_done_at: string | null }>`
      select school, pass_done_at from orbit.search_census_schools where user_id = ${userId}::uuid order by school`;
    expect(rows).toEqual([
      { school: 'Stanford University', pass_done_at: null },
      { school: 'University of California, Berkeley', pass_done_at: null },
    ]);
  });
});
