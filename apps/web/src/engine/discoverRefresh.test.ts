import { DISCOVER_MIN_MATCH, type Person, type User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { setConnectorsMockForTests } from '../integrations/connectorsMock';
import { setUnipileUrlForTests } from '../integrations/unipile';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { recommendationsRefresh } from './brief';
import {
  DISCOVER_SEARCHES_PER_DAY,
  type DiscoverView,
  discoverView,
  type RefreshOutcome,
  readFeedState,
  refreshDiscover,
  loadMoreDiscover,
  refreshLine,
  shownOf,
} from './discoverFeed';

/**
 * Discover's Refresh: an entirely new set of people when any exist (the network first, then new people on LinkedIn,
 * through Orbit's server with an account), the old set kept with a plain reason when there are none, and nothing on
 * screen moved before the new set is in. The server is the in-memory fake orbit-api; nothing reaches LinkedIn.
 */

const NOW = new Date('2026-11-20T15:00:00.000Z');
const BANNED = /[–—!]/;

const at = NOW.toISOString();
const person = (id: string, userId: string, over: Partial<Person> = {}): Person =>
  ({
    id,
    userId,
    displayName: 'Priya Rao',
    firstName: 'Priya',
    lastName: 'Rao',
    nameNormalized: 'priya rao',
    emails: [],
    relationshipType: 'unknown',
    strength: 0.35,
    interactionCount: 2,
    sources: ['linkedin_csv'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
    currentTitle: 'Software Engineer',
    currentOrganizationRaw: 'Stripe',
    ...over,
  }) as Person;

const FIRSTS = ['Maya', 'Omar', 'Lena', 'Caleb', 'Jordan', 'Nadia', 'Theo', 'Ines', 'Ravi', 'Sofia'];
const LASTS = ['Haddad', 'Novak', 'Weber', 'Okafor', 'Lindqvist', 'Moreau'];

/** People LinkedIn finds for the student's goals: software engineers at Stripe, second degree, with mutuals. */
const found = (n: number, from = 0) =>
  Array.from({ length: n }, (_, k) => {
    const i = from + k;
    return {
      memberId: `ACo${i}`,
      name: `${FIRSTS[i % FIRSTS.length]} ${LASTS[Math.floor(i / FIRSTS.length) % LASTS.length]}`,
      headline: `Software Engineer at Stripe`,
      distance: 2,
      mutualCount: 4,
      profileUrl: `https://www.linkedin.com/in/found-${i}`,
    };
  });

/** The student's goals: software engineering, Stripe on the list. */
async function goalsFor(user: User) {
  await db.users.update(user.id, { school: 'University of Michigan', onboardingCompletedAt: at });
  await db.goals.put({
    userId: user.id,
    cycleLabel: 'Summer 2027',
    targetRoles: ['Software Engineering Intern'],
    targetFunctions: ['swe'],
    targetIndustries: [],
    targetLocations: ['New York'],
    ambition: 2,
  });
  await db.targetCompanies.put({
    id: 'tc1',
    userId: user.id,
    nameRaw: 'Stripe',
    priority: 1,
    status: 'researching',
  } as never);
}

const ids = (v: DiscoverView) => [
  ...v.found.map((c) => `li:${c.entry.memberId}`),
  ...v.network.filter((c) => c.rec.status === 'new').map((c) => c.person.id),
];

describe('Refresh with an Orbit account', () => {
  let api: FakeOrbitApi;
  let user: User;

  beforeEach(async () => {
    await wipeDatabase();
    const signedIn = await signInToFakeApi();
    api = signedIn.api;
    await goalsFor(signedIn.user);
    user = (await db.users.get(signedIn.user.id))!;
    api.state.linkedin.status = 'active';
    api.state.linkedin.discover = found(30);
    // two people the student knows at Stripe: the network's whole worth for these goals
    await db.people.bulkPut([
      person('p1', user.id),
      person('p2', user.id, { displayName: 'Sam Ortiz', firstName: 'Sam', lastName: 'Ortiz' }),
    ]);
    await recommendationsRefresh(user, NOW, { batchSize: 20 });
  });
  afterEach(async () => {
    await leaveFakeApi();
  });

  it('more people at the end of the Drafts strip come from the server, never "Connect LinkedIn" when it is linked there', async () => {
    const r = await loadMoreDiscover(user, { now: NOW });
    expect(r.status).not.toBe('not_connected');
    expect(api.state.linkedin.discoverAsks).toHaveLength(1);
  });

  it('the network has nobody new left: the server batch is fetched and replaces the list (the case that used to fail)', async () => {
    const before = await discoverView(user, NOW);
    // the network people are on screen, and nobody else
    expect(before.network.map((c) => c.person.id).sort()).toEqual(['p1', 'p2']);
    expect(before.found).toHaveLength(0);
    const r = await refreshDiscover(user, shownOf(before), { now: NOW, offline: false });
    expect(r.status).toBe('new');
    // the server was asked, with the student's own searches and nobody it already has
    const ask = api.state.linkedin.discoverAsks![0]!;
    expect((ask.queries as { key: string }[]).length).toBeGreaterThan(0);
    expect((ask.queries as { company?: string }[]).some((q) => q.company === 'Stripe')).toBe(true);
    const after = await discoverView(user, NOW);
    // an entirely new list: the people found, and nobody who was on screen
    expect(after.found.length).toBeGreaterThan(0);
    expect(after.network.filter((c) => c.rec.status === 'new')).toHaveLength(0);
    expect(r).toEqual({ status: 'new', count: ids(after).length });
    // the old set moved out for two weeks, not deleted
    const moved = await db.recommendations.where('personId').anyOf(['p1', 'p2']).toArray();
    expect(moved.every((m) => m.status === 'expired' && !!m.rotatedAt)).toBe(true);
    // the searches the server ran count against the browser's day too
    expect((await readFeedState(user.id, NOW)).searches).toBe(1);
  });

  it('Refresh twice gives two different sets', async () => {
    const first = await refreshDiscover(user, shownOf(await discoverView(user, NOW)), {
      now: NOW,
      offline: false,
    });
    expect(first.status).toBe('new');
    const one = await discoverView(user, NOW);
    const second = await refreshDiscover(user, shownOf(one), { now: NOW, offline: false });
    expect(second.status).toBe('new');
    const two = await discoverView(user, NOW);
    expect(ids(one).length).toBeGreaterThan(0);
    expect(ids(two).length).toBeGreaterThan(0);
    expect(ids(two).filter((x) => ids(one).includes(x))).toEqual([]);
    // the second ask told the server who was shown, and it sent nobody twice
    const shownTwice = api.state.linkedin.discoverShown!;
    expect(new Set(shownTwice).size).toBe(shownTwice.length);
    const second_ask = api.state.linkedin.discoverAsks![1]!;
    for (const c of one.found) expect(second_ask.exclude).toContain(c.entry.memberId);
  });

  it('with nobody left anywhere the list stays and the page says so plainly', async () => {
    api.state.linkedin.discover = [];
    const before = await discoverView(user, NOW);
    const r = await refreshDiscover(user, shownOf(before), { now: NOW, offline: false });
    expect(r).toEqual({ status: 'none', reason: 'exhausted' });
    expect(refreshLine(r, true)).toBe(
      'You have seen everyone Orbit can find for now. New people come as your network grows.',
    );
    // nothing moved: the same people are still on screen
    const after = await discoverView(user, NOW);
    expect(ids(after).sort()).toEqual(ids(before).sort());
  });

  it("today's searches used up: only people found before are asked for, and the reason is said", async () => {
    api.state.linkedin.discover = [];
    await db.kv.put({
      key: `discoverFeed:${user.id}`,
      value: {
        v: 1,
        day: NOW.toISOString().slice(0, 10),
        searches: DISCOVER_SEARCHES_PER_DAY,
        queries: {},
        people: [],
        dismissed: [],
        acted: [],
      },
    });
    const before = await discoverView(user, NOW);
    const r = await refreshDiscover(user, shownOf(before), { now: NOW, offline: false });
    expect(r).toEqual({ status: 'none', reason: 'budget' });
    // no search was asked for, only the pool
    expect(api.state.linkedin.discoverAsks![0]!.queries).toEqual([]);
    expect(refreshLine(r, true)).toMatch(/^Today's searches are used up; more tomorrow\./);
    expect(ids(await discoverView(user, NOW)).sort()).toEqual(ids(before).sort());
  });

  it('LinkedIn not connected, a server error, or offline: a calm line and the old list', async () => {
    const before = await discoverView(user, NOW);
    const keep = ids(before).sort();
    const cases: [() => void, RefreshOutcome, boolean][] = [
      [
        () => (api.state.linkedin.status = 'not_connected'),
        { status: 'none', reason: 'not_connected' },
        false,
      ],
      [
        () => {
          api.state.linkedin.status = 'active';
          api.state.linkedin.discoverReason = 'error';
        },
        { status: 'failed', reason: 'error', message: 'LinkedIn did not answer just now.' },
        false,
      ],
      [() => (api.state.linkedin.discoverReason = undefined), { status: 'failed', reason: 'offline' }, true],
    ];
    for (const [arrange, want, offline] of cases) {
      arrange();
      const r = await refreshDiscover(user, shownOf(before), { now: NOW, offline });
      expect(r).toEqual(want);
      const line = refreshLine(r, true);
      expect(line).toMatch(/still your best matches/);
      expect(line).not.toMatch(BANNED);
      expect(ids(await discoverView(user, NOW)).sort()).toEqual(keep);
    }
    // offline, the server was never asked
    expect(api.state.linkedin.discoverAsks).toHaveLength(2);
  });

  it('a network with people still to suggest comes first: no search is spent', async () => {
    await db.people.bulkPut(
      Array.from({ length: 12 }, (_, i) =>
        person(`n${i}`, user.id, {
          displayName: `${FIRSTS[i % FIRSTS.length]} ${LASTS[i % LASTS.length]}`,
          firstName: FIRSTS[i % FIRSTS.length]!,
          lastName: LASTS[i % LASTS.length]!,
          currentOrganizationRaw: ['Stripe', 'Plaid', 'Ramp', 'Brex'][i % 4],
        }),
      ),
    );
    const before = await discoverView(user, NOW);
    const r = await refreshDiscover(user, shownOf(before), { now: NOW, offline: false });
    expect(r.status).toBe('new');
    expect(api.state.linkedin.discoverAsks).toBeUndefined();
    const after = await discoverView(user, NOW);
    expect(ids(after).filter((x) => ids(before).includes(x))).toEqual([]);
  });
});

describe('the network batch a Refresh asks for', () => {
  const user: User = {
    id: 'u_local',
    email: 'ravi@umich.edu',
    fullName: 'Ravi Jain',
    firstName: 'Ravi',
    lastName: 'Jain',
    school: 'University of Michigan',
    majors: ['Computer Science'],
    timezone: 'America/Detroit',
    onboardingStep: 11,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  beforeEach(async () => {
    await wipeDatabase();
    await db.users.put(user);
    await goalsFor(user);
  });

  it('is drawn from people who clear the floor a card is shown at, and never the people on screen', async () => {
    // people who know the student a little (a real tie, so the ranker lists them) but whose work has nothing to do
    // with the goals: listed by rank, shown to nobody
    await db.people.bulkPut([
      ...Array.from({ length: 30 }, (_, i) =>
        person(`w${i}`, user.id, {
          displayName: `${FIRSTS[i % FIRSTS.length]} ${LASTS[i % LASTS.length]}`,
          currentTitle: 'Barista',
          currentOrganizationRaw: `Cafe ${i}`,
          strength: 0.6,
        }),
      ),
      person('s1', user.id, { strength: 0.1 }),
    ]);
    await recommendationsRefresh(user, NOW, {
      batchSize: 5,
      exclude: ['s0'],
      floor: { match: DISCOVER_MIN_MATCH, score: 0.15 },
    });
    const recs = await db.recommendations.toArray();
    expect(recs.length).toBeGreaterThan(0);
    for (const r of recs) expect(r.fitScore).toBeGreaterThanOrEqual(DISCOVER_MIN_MATCH);
    expect(recs.some((r) => r.personId === 's1')).toBe(true);
    // the people on screen are kept out
    await db.recommendations.clear();
    await recommendationsRefresh(user, NOW, {
      batchSize: 5,
      exclude: ['s1'],
      floor: { match: DISCOVER_MIN_MATCH, score: 0.15 },
    });
    expect((await db.recommendations.toArray()).some((r) => r.personId === 's1')).toBe(false);
  });
});

describe('Refresh from LinkedIn connected in this browser', () => {
  const BASE = 'https://proxy.test/functions/v1/orbit-connectors';
  const user: User = {
    id: 'u_live',
    email: 'ravi@umich.edu',
    fullName: 'Ravi Jain',
    firstName: 'Ravi',
    lastName: 'Jain',
    school: 'University of Michigan',
    majors: ['Computer Science'],
    timezone: 'America/Detroit',
    onboardingStep: 11,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  let pool: ReturnType<typeof found>;
  beforeEach(async () => {
    await wipeDatabase();
    await db.users.put(user);
    await goalsFor(user);
    await db.integrations.put({
      id: 'int_li',
      userId: user.id,
      provider: 'linkedin_live',
      externalAccountId: 'acc_1',
      accessToken: 'tok',
      status: 'active',
      scopes: [],
      syncState: {},
      connectedAt: at,
    } as never);
    setUnipileUrlForTests(BASE);
    setConnectorsMockForTests(false);
    pool = found(20);
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url.replace(BASE, '') !== '/search') return new Response('{}', { status: 404 });
      const body = JSON.parse((init.body as string) || '{}') as { cursor?: string };
      const from = Number(String(body.cursor ?? '0').replace('c', '')) || 0;
      return new Response(
        JSON.stringify({
          ok: true,
          people: pool.slice(from, from + 5),
          cursor: from + 5 < pool.length ? `c${from + 5}` : null,
        }),
        { status: 200 },
      );
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setConnectorsMockForTests(undefined);
  });

  it('brings new people from its own searches, and says so plainly when every search has run out', async () => {
    const first = await refreshDiscover(user, shownOf(undefined), { now: NOW, offline: false });
    expect(first.status).toBe('new');
    const one = await discoverView(user, NOW);
    const second = await refreshDiscover(user, shownOf(one), { now: NOW, offline: false });
    expect(second.status).toBe('new');
    const two = await discoverView(user, NOW);
    expect(ids(two).filter((x) => ids(one).includes(x))).toEqual([]);
    // run every search to its end: then the list stays and the reason is the plain one
    let r: RefreshOutcome = second;
    for (let i = 0; i < 10 && r.status === 'new'; i++)
      r = await refreshDiscover(user, shownOf(await discoverView(user, NOW)), { now: NOW, offline: false });
    expect(r.status).toBe('none');
    expect(refreshLine(r, false)).not.toMatch(BANNED);
  });
});
