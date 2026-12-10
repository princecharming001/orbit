/**
 * People at a company with no warm path, found on LinkedIn by Orbit itself: one search a week per company, counted
 * against Discover's daily searches, never when LinkedIn is not connected, ranked for the student's goals, and nobody
 * added to People by looking.
 */
import type { User } from '@orbit/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import type { LinkedInFound } from '../integrations/unipile';
import { createLocalUser } from './account';

const li = vi.hoisted(() => ({
  ready: true,
  calls: [] as { keywords?: string; company?: string }[],
  result: [] as LinkedInFound[] | 'limit' | 'error',
}));
vi.mock('./linkedinSearch', async (orig) => {
  const real = await orig<typeof import('./linkedinSearch')>();
  return {
    ...real,
    linkedInLookupReady: async () => li.ready,
    searchLinkedInLive: async (
      _u: unknown,
      keywords: string | undefined,
      opts: { filters?: { company?: string } } = {},
    ) => {
      li.calls.push({ keywords, company: opts.filters?.company });
      if (li.result === 'limit') return { ok: false, message: 'used up', limit: true };
      if (li.result === 'error') return { ok: false, message: 'down' };
      return {
        ok: true,
        people: li.result.map((p) => ({ ...p, id: real.rememberFound(p), knownPersonId: undefined })),
      };
    },
  };
});

const {
  COMPANY_FINDS_FOR,
  addCompanyFind,
  alumOf,
  companyFindsForTurn,
  companyFindsKey,
  companyFindsView,
  findCompanyPeople,
  fitOf,
  rankCompanyFinds,
  readCompanyFinds,
  longShots,
  planPathsWeak,
  resetCompanyFindsForTests,
  warmPathStrength,
  worksThere,
} = await import('./companyFinds');
const { DISCOVER_SEARCHES_PER_DAY, discoverSearchesLeft, readFeedState } = await import('./discoverFeed');

const NOW = new Date('2026-11-30T15:00:00Z');
const DAY = 86_400_000;
const later = (days: number) => new Date(NOW.getTime() + days * DAY);

const person = (
  memberId: string,
  name: string,
  headline: string,
  extra: Partial<LinkedInFound> = {},
): LinkedInFound => ({
  memberId,
  name,
  headline,
  profileUrl: `https://www.linkedin.com/in/${memberId}`,
  ...extra,
});

const BASK = [
  person('m1', 'Dana Ruiz', 'Head of Sales at Bask Health', { distance: 2 }),
  person('m2', 'Omar Haddad', 'Software Engineer at Bask Health', { distance: 3 }),
  person('m3', 'Lena Park', 'Software Engineer at Bask Health | Michigan alum', { distance: 3 }),
  person('m4', 'Kai Chen', 'Software Engineer at Bask Health', { distance: 2, mutualCount: 4 }),
  person('m5', 'Ivy Moss', 'Marketing Lead at Bask Health | University of Michigan', { distance: 2 }),
  // the search is the company's; a result elsewhere is never kept for it
  person('p1', 'Pia Lund', 'Product Manager at Plaid', { distance: 2 }),
];

describe('people at a company with no warm path', { timeout: 60_000 }, () => {
  let user: User;
  beforeEach(async () => {
    await wipeDatabase();
    resetCompanyFindsForTests();
    li.ready = true;
    li.calls = [];
    li.result = BASK;
    user = await createLocalUser({
      fullName: 'Ravi Jain',
      email: 'ravi@umich.edu',
      school: 'University of Michigan',
    });
    await db.goals.put({
      userId: user.id,
      cycleLabel: 'Summer 2027 internship',
      targetRoles: ['Software Engineer Intern'],
      targetFunctions: ['swe'],
      targetIndustries: [],
      targetLocations: [],
      ambition: 2,
    });
  }, 60_000);

  it('ranks target roles first, then alumni, then 2nd before 3rd degree', async () => {
    const r = await findCompanyPeople(user, 'Bask Health', { now: NOW });
    expect(r.status).toBe('found');
    if (r.status !== 'found') return;
    const view = await companyFindsView(user, r.record);
    // engineers (the target role): the alum first, then 2nd degree before 3rd; then the other alum; then the rest
    expect(view.map((p) => p.name)).toEqual([
      'Lena Park',
      'Kai Chen',
      'Omar Haddad',
      'Ivy Moss',
      'Dana Ruiz',
    ]);
    expect(view[0]).toMatchObject({ alum: true, fit: 'role', distance: 3, title: 'Software Engineer' });
    expect(view.find((p) => p.name === 'Ivy Moss')).toMatchObject({ alum: true, fit: undefined });
    // one search, filtered on the company
    expect(li.calls).toEqual([{ keywords: undefined, company: 'Bask Health' }]);
  });

  it('a target function ranks like a role, and a school is matched by its short name', () => {
    expect(fitOf('Product Manager', { targetFunctions: ['pm'] })).toBe('function');
    expect(fitOf('Software Engineer II', { targetRoles: ['Software Engineer Intern'] })).toBe('role');
    expect(fitOf('Account Executive', { targetFunctions: ['swe'] })).toBeUndefined();
    expect(alumOf('Analyst at Ramp | Michigan alum', 'University of Michigan')).toBe(true);
    expect(alumOf('Analyst at Ramp', 'University of Michigan')).toBe(false);
    const ranked = rankCompanyFinds(
      [
        person('a', 'Third Degree', 'Designer at X', { distance: 3 }),
        person('b', 'Second Degree', 'Designer at X', { distance: 2 }),
        person('c', 'More Mutuals', 'Designer at X', { distance: 2, mutualCount: 9 }),
      ],
      {},
    );
    expect(ranked.map((p) => p.memberId)).toEqual(['c', 'b', 'a']);
  });

  it('keeps the answer a week: no second search inside seven days, one after', async () => {
    await findCompanyPeople(user, 'Bask Health', { now: NOW });
    expect(li.calls).toHaveLength(1);
    const kept = await readCompanyFinds(user.id, 'bask health');
    expect(kept?.at).toBe(NOW.toISOString());
    expect(await db.kv.get(companyFindsKey(user.id, 'Bask Health, Inc.'))).toBeTruthy();
    // another view six days on, the name written another way: the kept answer, no search
    const again = await findCompanyPeople(user, 'BASK HEALTH', { now: later(6) });
    expect(again).toMatchObject({ status: 'found', cached: true });
    expect(li.calls).toHaveLength(1);
    // past the week: it looks again by itself
    const week = await findCompanyPeople(user, 'Bask Health', {
      now: new Date(NOW.getTime() + COMPANY_FINDS_FOR + 1),
    });
    expect(week).toMatchObject({ status: 'found', cached: false });
    expect(li.calls).toHaveLength(2);
  });

  it('two views at once share one search', async () => {
    const [a, b] = await Promise.all([
      findCompanyPeople(user, 'Bask Health', { now: NOW }),
      findCompanyPeople(user, 'Bask Health', { now: NOW }),
    ]);
    expect(a.status).toBe('found');
    expect(b.status).toBe('found');
    expect(li.calls).toHaveLength(1);
  });

  it("counts against Discover's daily searches, and stops when they are used", async () => {
    await findCompanyPeople(user, 'Bask Health', { now: NOW });
    expect((await readFeedState(user.id, NOW)).searches).toBe(1);
    expect(await discoverSearchesLeft(user.id, NOW)).toBe(DISCOVER_SEARCHES_PER_DAY - 1);
    const s = await readFeedState(user.id, NOW);
    await db.kv.put({ key: `discoverFeed:${user.id}`, value: { ...s, searches: DISCOVER_SEARCHES_PER_DAY } });
    const r = await findCompanyPeople(user, 'Plaid', { now: NOW });
    expect(r.status).toBe('budget');
    expect(li.calls).toHaveLength(1);
    // Search again asks too, and is refused the same way
    expect((await findCompanyPeople(user, 'Plaid', { now: NOW, force: true })).status).toBe('budget');
    expect(li.calls).toHaveLength(1);
    // tomorrow the budget is back
    expect((await findCompanyPeople(user, 'Plaid', { now: later(1) })).status).toBe('found');
  });

  it("LinkedIn's own limit stops today's lookups", async () => {
    li.result = 'limit';
    expect((await findCompanyPeople(user, 'Bask Health', { now: NOW })).status).toBe('limit');
    expect(await discoverSearchesLeft(user.id, NOW)).toBe(0);
    li.result = BASK;
    expect((await findCompanyPeople(user, 'Plaid', { now: NOW })).status).toBe('budget');
    expect(li.calls).toHaveLength(1);
  });

  it('does nothing when LinkedIn is not connected', async () => {
    li.ready = false;
    const r = await findCompanyPeople(user, 'Bask Health', { now: NOW });
    expect(r.status).toBe('not_connected');
    expect(li.calls).toHaveLength(0);
    expect(await readCompanyFinds(user.id, 'Bask Health')).toBeUndefined();
    expect((await readFeedState(user.id, NOW)).searches).toBe(0);
  });

  it('nobody found is kept a week too, and says so', async () => {
    li.result = [person('x1', 'Max Ode', 'Engineer at Google')];
    const r = await findCompanyPeople(user, 'Bask Health', { now: NOW });
    expect(r.status).toBe('none');
    expect((await findCompanyPeople(user, 'Bask Health', { now: later(3) })).status).toBe('none');
    expect(li.calls).toHaveLength(1);
  });

  it('a failed search is not tried again by itself in the session; Search again can', async () => {
    li.result = 'error';
    expect((await findCompanyPeople(user, 'Bask Health', { now: NOW })).status).toBe('error');
    expect((await findCompanyPeople(user, 'Bask Health', { now: NOW })).status).toBe('error');
    expect(li.calls).toHaveLength(1);
    li.result = BASK;
    expect((await findCompanyPeople(user, 'Bask Health', { now: NOW, force: true })).status).toBe('found');
    expect(li.calls).toHaveLength(2);
  });

  it('keeps only people there now: not another employer, a hoped-for role, or the student', () => {
    const kept = worksThere(
      [
        person('a', 'Dana Ruiz', 'Head of Sales at Bask Health'),
        person('b', 'Max Ode', 'Engineer at Google'),
        person('c', 'Sam Lee', 'Aspiring Product Manager'),
        person('d', 'Ravi Jain', 'Software Engineer at Bask Health'),
        person('a', 'Dana Ruiz', 'Head of Sales at Bask Health'),
      ],
      'Bask Health',
      { fullName: 'Ravi Jain' },
    );
    expect(kept.map((p) => p.memberId)).toEqual(['a']);
  });

  it('looking adds nobody; a save adds to People with one card at To contact, and a second save adds no second', async () => {
    const before = await db.people.count();
    const r = await findCompanyPeople(user, 'Bask Health', { now: NOW });
    if (r.status !== 'found') throw new Error(r.status);
    expect(await db.people.count()).toBe(before);
    expect(await db.chats.count()).toBe(0);
    const [first, second] = await companyFindsView(user, r.record);
    const saved = await addCompanyFind(user, first!, { now: NOW });
    if (!saved.ok) throw new Error('expected a save');
    expect(await db.people.count()).toBe(before + 1);
    const cards = await db.chats.where('personId').equals(saved.personId).toArray();
    expect(cards.map((c) => c.stage)).toEqual(['identified']);
    expect(saved.chatId).toBe(cards[0]!.id);
    // the student's own add: People lists them
    expect((await db.people.get(saved.personId))?.sources).toContain('manual');
    // the list now shows them as in People
    const view = await companyFindsView(user, r.record);
    expect(view.find((p) => p.memberId === first!.memberId)?.personId).toBe(saved.personId);
    // saved again from a list that has not caught up: the same person, the same card
    const again = await addCompanyFind(user, { ...first!, personId: undefined }, { now: NOW });
    expect(again.ok && again.personId).toBe(saved.personId);
    expect(await db.chats.where('personId').equals(saved.personId).count()).toBe(1);
    const started = await addCompanyFind(user, second!, { now: NOW });
    expect(started.ok && started.chatId).toBeTruthy();
    expect(await db.chats.count()).toBe(2);
  });

  it('a shared connection LinkedIn names shows as the way in, matched to the person in Orbit', async () => {
    const r0 = await findCompanyPeople(user, 'Bask Health', { now: NOW });
    if (r0.status !== 'found') throw new Error(r0.status);
    const { addPersonByHand } = await import('./people');
    const m = await addPersonByHand(user.id, { name: 'Maya Chen', title: 'Engineer', company: 'Ramp' });
    const record = {
      ...r0.record,
      people: r0.record.people.map((p, i) => (i === 0 ? { ...p, mutualNames: ['Maya Chen'] } : p)),
    };
    const view = await companyFindsView(user, record);
    const via = view.find((p) => p.through);
    expect(via?.through).toEqual({ name: 'Maya Chen', firstName: 'Maya', personId: m!.person.id });
  });

  it('a chat turn spends one search at most: a second company reads only what is kept', async () => {
    const turn = 'conv1|who do I know at bask and plaid';
    const a = await companyFindsForTurn(user, 'Bask Health', turn, NOW);
    expect(a.lookup.status).toBe('found');
    expect(a.people.length).toBeGreaterThan(0);
    const b = await companyFindsForTurn(user, 'Plaid', turn, NOW);
    expect(b.lookup.status).toBe('not_looked');
    expect(li.calls).toHaveLength(1);
    // the kept answer still comes back in the same turn
    expect((await companyFindsForTurn(user, 'Bask Health', turn, NOW)).lookup.status).toBe('found');
    // the next turn may look again
    expect((await companyFindsForTurn(user, 'Plaid', 'conv1|and plaid?', NOW)).lookup.status).toBe('found');
    expect(li.calls).toHaveLength(2);
  });
});

/** A person at the company with a way in, as reachCompany lists them. */
const at = (
  first: string,
  route: {
    kind: 'direct' | 'warm' | 'cold';
    score: number;
    band?: 'strong' | 'possible' | 'long_shot';
    via?: string;
  },
) =>
  ({
    person: { id: first.toLowerCase(), firstName: first, displayName: `${first} Doe` },
    team: 'product',
    alum: false,
    action: route.kind === 'warm' ? 'ask' : 'write',
    route: {
      kind: route.kind,
      score: route.score,
      band: route.band,
      line: '',
      ...(route.via ? { via: { id: route.via.toLowerCase(), name: route.via } } : {}),
    },
  }) as never;

describe('weak warm paths count as none: the find runs', () => {
  it('faint-only ways in fire it, and stay listed as long shots', () => {
    // the owner's Triumph Arcade: nobody known, no alumni, one way in through Anika to Blaise, both links faint
    const triumph = {
      people: [at('Blaise', { kind: 'warm', score: 0.06, band: 'long_shot', via: 'Anika' })],
      twoHop: [{ target: {} as never, path: { hops: [], score: 0.06, band: 'long_shot' as const } }],
      alumni: [],
    };
    expect(warmPathStrength(triumph)).toBe('weak');
    expect(longShots(triumph)).toEqual(['A long shot: Anika knows Blaise a little']);
    // a tie of the student's own too faint to write on is a long shot too
    expect(warmPathStrength({ people: [at('Sam', { kind: 'direct', score: 0.12 })], twoHop: [] })).toBe(
      'weak',
    );
    expect(longShots({ people: [at('Sam', { kind: 'direct', score: 0.12 })] })).toEqual([
      'A long shot: you know Sam only slightly',
    ]);
    // nobody at all, or people saved with no way in
    expect(warmPathStrength({ people: [], twoHop: [] })).toBe('none');
    expect(warmPathStrength({ people: [at('Lee', { kind: 'cold', score: 0 })], twoHop: [] })).toBe('none');
  });

  it('one direct or strong path does not fire it', () => {
    const faint = at('Blaise', { kind: 'warm', score: 0.06, band: 'long_shot', via: 'Anika' });
    expect(
      warmPathStrength({ people: [faint, at('Dana', { kind: 'direct', score: 0.55 })], twoHop: [] }),
    ).toBe('strong');
    expect(
      warmPathStrength({
        people: [faint, at('Kai', { kind: 'warm', score: 0.4, band: 'strong', via: 'Mia' })],
        twoHop: [],
      }),
    ).toBe('strong');
    // an alum the student knows there is a way in
    expect(warmPathStrength({ people: [faint], twoHop: [], alumni: [{} as never] })).toBe('strong');
  });

  it("a plan whose picks are all long shots counts as weak; one strong pick doesn't", () => {
    expect(planPathsWeak([{ route: { kind: 'warm', score: 0.08, band: 'long_shot' } }])).toBe(true);
    expect(planPathsWeak([{ route: { kind: 'cold', score: 0 } }])).toBe(true);
    expect(
      planPathsWeak([
        { route: { kind: 'warm', score: 0.08, band: 'long_shot' } },
        { route: { kind: 'direct', score: 0.6 } },
      ]),
    ).toBe(false);
  });
});
