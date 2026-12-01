/**
 * People at X, found in the open role: the pane reads the shared lookup (engine/companyFinds.ts), so the look it
 * makes by itself is one LinkedIn search for the company at most once a week, counted against Discover's daily
 * searches and kept under the same key every other list of people there reads. Who is picked and why, each way a
 * look can fail, and the row actions (Write first message, Warm up through the one-click start, an intro through
 * someone the student knows) adding the person only then.
 */
import type { Job, Person, RoleMatch, User } from '@orbit/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import type { LinkedInFound } from '../integrations/unipile';
import { createLocalUser } from './account';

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

// LinkedIn as the shared lookup asks it: one search filtered on the company, and whether it is connected at all
const linkedin = vi.hoisted(() => ({
  calls: [] as { keywords?: string; company?: string }[],
  ready: true,
  result: [] as unknown as LinkedInFound[] | 'limit' | 'error',
}));
vi.mock('./linkedinSearch', async (orig) => {
  const real = await orig<typeof import('./linkedinSearch')>();
  return {
    ...real,
    linkedInLookupReady: async () => linkedin.ready,
    searchLinkedInLive: async (
      _u: unknown,
      keywords: string | undefined,
      opts: { filters?: { company?: string } } = {},
    ) => {
      linkedin.calls.push({ keywords, company: opts.filters?.company });
      if (linkedin.result === 'limit') return { ok: false, message: 'used up', limit: true };
      if (linkedin.result === 'error') return { ok: false, message: 'down' };
      return {
        ok: true,
        people: linkedin.result.map((p) => ({ ...p, id: real.rememberFound(p), knownPersonId: undefined })),
      };
    },
  };
});
// whether Orbit runs warm-ups for the student: then Warm up is the one-click start
const auto = vi.hoisted(() => ({ runs: false }));
vi.mock('./warmupAuto', async (orig) => {
  const real = await orig<typeof import('./warmupAuto')>();
  return { ...real, orbitRunsWarmUp: async () => auto.runs };
});

const {
  askIntroToFind,
  findPeopleAt,
  findReason,
  findStep,
  forgetIntros,
  formerAt,
  keptFindsAt,
  warmUpFind,
  writeToFind,
} = await import('./rolesWayIn');
const { COMPANY_FINDS_FOR, companyFindsKey, findCompanyPeople, resetCompanyFindsForTests } = await import(
  './companyFinds'
);
const { DISCOVER_SEARCHES_PER_DAY, readFeedState } = await import('./discoverFeed');

const NOW = new Date('2026-11-24T15:00:00Z');

const job: Job = {
  id: 'j1',
  source: 'greenhouse',
  externalId: 'j1',
  companyKey: 'bask-health',
  companyName: 'Bask Health',
  title: 'Software Engineer Intern',
  places: ['New York, NY'],
  countries: ['US'],
  degrees: [],
  url: 'https://boards.greenhouse.io/bask/jobs/j1',
  firstSeenAt: '2026-11-20T00:00:00.000Z',
};
const match: RoleMatch = { id: 'm1', job, state: 'read', rank: 0, status: 'new' };

/** An engineer, an alum, someone the student shares connections with, a recruiter, and one at another company. */
const BASK = [
  person('T1', 'Tom Bay', 'Software Engineer at Bask Health'),
  person('X1', 'Max Ode', 'Recruiter at Google'),
  person('R1', 'Rae Lin', 'Technical Recruiter at Bask Health'),
  person('T2', 'Uma Rao', 'Operations at Bask Health', { mutualCount: 2 }),
  person('A1', 'Ana Ruiz', 'Product Manager at Bask Health | Michigan alum'),
];

async function knows(userId: string, id: string, name: string, org: string): Promise<Person> {
  const now = NOW.toISOString();
  const p = {
    id,
    userId,
    displayName: name,
    firstName: name.split(' ')[0]!,
    lastName: name.split(' ')[1] ?? '',
    nameNormalized: name.toLowerCase(),
    emails: [],
    primaryEmail: `${id}@example.com`,
    currentOrganizationRaw: org,
    currentTitle: 'Engineer',
    relationshipType: 'peer',
    strength: 0.7,
    tieScore: 80,
    interactionCount: 5,
    // they write to each other: a close tie, in the stored warm-connector pool
    connectorReason: 'email',
    connectorStrength: 0.75,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: now,
    updatedAt: now,
  } as Person;
  await db.people.put(p);
  return p;
}

describe('Find people at X, where the role is open', { timeout: 60_000 }, () => {
  let user: User;
  beforeEach(async () => {
    linkedin.calls = [];
    linkedin.ready = true;
    linkedin.result = BASK;
    auto.runs = false;
    await wipeDatabase();
    forgetIntros();
    resetCompanyFindsForTests();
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

  it('looks by itself with one search for the company; picks only people there, in the shared order, each with why', async () => {
    const r = await findPeopleAt(user, match, NOW);
    // one search, filtered on the company, counted against Discover's searches for the day
    expect(linkedin.calls).toEqual([{ keywords: undefined, company: 'Bask Health' }]);
    expect((await readFeedState(user.id, NOW)).searches).toBe(1);
    if (!r.ok) throw new Error(r.reason);
    // the student's target role first, then the alum, then shared connections
    expect(r.people.map((f) => [f.name, f.picked, findReason(f, user), findStep(f)])).toEqual([
      ['Tom Bay', 'team', 'On the team', 'warm'],
      ['Ana Ruiz', 'alum', 'Also went to Michigan', 'write'],
      ['Uma Rao', 'there', '2 mutual connections', 'write'],
      ['Rae Lin', 'recruiter', 'Recruits there', 'warm'],
    ]);
    expect(r.people[0]!.profileUrl).toBe('https://www.linkedin.com/in/T1');
    // the one at another company is never picked, and looking adds nobody to People or the pipeline
    expect(r.people.some((f) => f.name === 'Max Ode')).toBe(false);
    expect(await db.people.where('userId').equals(user.id).count()).toBe(0);
    expect(await db.chats.count()).toBe(0);
    expect(await db.outbound.count()).toBe(0);
    expect(await db.targetCompanies.count()).toBe(0);
  });

  it('one cache for every list: a look from the Company page shows in the pane, and the pane keeps the shared key', async () => {
    // the Company page (or the Map, or the chat) looked first
    await findCompanyPeople(user, 'Bask Health', { now: NOW });
    expect(linkedin.calls).toHaveLength(1);
    const kept = await keptFindsAt(user, match, NOW);
    expect(kept?.ok && kept.people.map((f) => f.name)).toEqual(['Tom Bay', 'Ana Ruiz', 'Uma Rao', 'Rae Lin']);
    expect(await findPeopleAt(user, match, NOW)).toEqual(kept);
    expect(linkedin.calls).toHaveLength(1);
    expect(await db.kv.get(companyFindsKey(user.id, 'Bask Health'))).toBeTruthy();
    expect(await db.kv.where('key').startsWith('roles:finds:').count()).toBe(0);
  });

  it('Search again looks once more, even with a fresh answer kept', async () => {
    await findPeopleAt(user, match, NOW);
    linkedin.result = [...BASK, person('V1', 'Vic Ito', 'Software Engineer at Bask Health')];
    const r = await findPeopleAt(user, match, NOW, { again: true });
    expect(linkedin.calls).toHaveLength(2);
    if (!r.ok) throw new Error(r.reason);
    expect(r.people.map((f) => f.name)).toContain('Vic Ito');
    expect(await db.people.where('userId').equals(user.id).count()).toBe(0);
  });

  it('a recruiter is called one only when the headline says so', async () => {
    linkedin.result = [person('E1', 'Eli Fox', 'Designer at Bask Health')];
    const r = await findPeopleAt(user, match, NOW);
    if (!r.ok) throw new Error(r.reason);
    expect(r.people.map((f) => [f.name, f.picked, findReason(f, user)])).toEqual([
      // no label of their own: the row shows the headline alone
      ['Eli Fox', 'there', ''],
    ]);
  });

  it('is kept a week: the role opened again, or the page reloaded, asks LinkedIn nothing', async () => {
    expect(await keptFindsAt(user, match, NOW)).toBeUndefined();
    const first = await findPeopleAt(user, match, NOW);
    expect(linkedin.calls).toHaveLength(1);
    // again in the same visit
    expect(await findPeopleAt(user, match, NOW)).toEqual(first);
    expect(await keptFindsAt(user, match, NOW)).toEqual(first);
    // after a reload, six days on
    forgetIntros();
    resetCompanyFindsForTests();
    const later = new Date('2026-11-30T15:00:00Z');
    expect(await keptFindsAt(user, match, later)).toEqual(first);
    expect(await findPeopleAt(user, match, later)).toEqual(first);
    expect(linkedin.calls).toHaveLength(1);
    // a week on, the copy is too old to show, and the next look searches once more
    const week = new Date(NOW.getTime() + COMPANY_FINDS_FOR + 1);
    expect(await keptFindsAt(user, match, week)).toBeUndefined();
    await findPeopleAt(user, match, week);
    expect(linkedin.calls).toHaveLength(2);
  });

  it('nobody there: says so, and does not look again for a week, even after a reload', async () => {
    linkedin.result = [person('X1', 'Max Ode', 'Engineer at Google')];
    expect(await findPeopleAt(user, match, NOW)).toEqual({ ok: true, people: [] });
    expect(await findPeopleAt(user, match, NOW)).toEqual({ ok: true, people: [] });
    resetCompanyFindsForTests();
    expect(await findPeopleAt(user, match, NOW)).toEqual({ ok: true, people: [] });
    expect(linkedin.calls).toHaveLength(1);
  });

  it('LinkedIn not connected: says so without searching or spending a search', async () => {
    linkedin.ready = false;
    expect(await findPeopleAt(user, match, NOW)).toEqual({ ok: false, reason: 'not_connected' });
    expect(await findPeopleAt(user, match, NOW, { again: true })).toEqual({
      ok: false,
      reason: 'not_connected',
    });
    expect(linkedin.calls).toHaveLength(0);
    expect((await readFeedState(user.id, NOW)).searches).toBe(0);
  });

  it("LinkedIn's limit, or LinkedIn not answering: the reason, nothing kept, and Search again looks again", async () => {
    linkedin.result = 'limit';
    expect(await findPeopleAt(user, match, NOW)).toEqual({ ok: false, reason: 'limit' });
    expect(await keptFindsAt(user, match, NOW)).toBeUndefined();
    // the limit holds for the day: tomorrow, LinkedIn down
    const tomorrow = new Date(NOW.getTime() + 86_400_000);
    linkedin.result = 'error';
    expect(await findPeopleAt(user, match, tomorrow)).toEqual({ ok: false, reason: 'unavailable' });
    expect(await keptFindsAt(user, match, tomorrow)).toBeUndefined();
    linkedin.result = BASK;
    const r = await findPeopleAt(user, match, tomorrow, { again: true });
    expect(r.ok && r.people.length).toBe(4);
  });

  it("counts against Discover's daily searches, and stops when they are used", async () => {
    const s = await readFeedState(user.id, NOW);
    await db.kv.put({
      key: `discoverFeed:${user.id}`,
      value: { ...s, searches: DISCOVER_SEARCHES_PER_DAY - 1 },
    });
    const r = await findPeopleAt(user, match, NOW);
    // one search was left: the look makes it, and the day's searches are now spent
    expect(linkedin.calls).toHaveLength(1);
    expect(r.ok && r.people.length).toBe(4);
    expect((await readFeedState(user.id, NOW)).searches).toBe(DISCOVER_SEARCHES_PER_DAY);
    // Search again has no search left today
    expect(await findPeopleAt(user, match, NOW, { again: true })).toEqual({ ok: false, reason: 'limit' });
    expect(linkedin.calls).toHaveLength(1);
  });

  it('Write first message adds the person and writes it; nothing is sent, and no target is made', async () => {
    const r = await findPeopleAt(user, match, NOW);
    if (!r.ok) throw new Error(r.reason);
    const rae = r.people.find((f) => f.name === 'Rae Lin')!;
    const out = await writeToFind(user, match, rae);
    expect(out.kind).toBe('draft');
    const people = await db.people.where('userId').equals(user.id).toArray();
    expect(people.map((p) => [p.displayName, p.linkedinMemberId, p.currentOrganizationRaw])).toEqual([
      ['Rae Lin', 'R1', 'Bask Health'],
    ]);
    const drafts = await db.outbound.where('personId').equals(people[0]!.id).toArray();
    expect(drafts.map((d) => [d.kind, d.status])).toEqual([['outreach', 'draft']]);
    // no warm-up was started in its place: the student asked to write
    expect((await db.chats.where('personId').equals(people[0]!.id).first())?.stage).not.toBe('warming');
    // writing to someone does not quietly make the company a target
    expect(await db.targetCompanies.where('userId').equals(user.id).count()).toBe(0);
    // a second click reopens the same message
    const again = await writeToFind(user, match, rae);
    expect(again.kind === 'draft' && out.kind === 'draft' && again.draft.id === out.draft.id).toBe(true);
    expect(await db.people.where('userId').equals(user.id).count()).toBe(1);
  });

  it('Warm up adds the person, and only that person; the others found stay search results', async () => {
    const r = await findPeopleAt(user, match, NOW);
    if (!r.ok) throw new Error(r.reason);
    const tom = r.people.find((f) => f.name === 'Tom Bay')!;
    expect(findStep(tom)).toBe('warm');
    const out = await warmUpFind(user, match, tom);
    expect(['warmup', 'draft']).toContain(out.kind);
    const people = await db.people.where('userId').equals(user.id).toArray();
    expect(people.map((p) => [p.displayName, p.linkedinMemberId])).toEqual([['Tom Bay', 'T1']]);
    expect(await db.targetCompanies.count()).toBe(0);
  });

  it('Warm up, when Orbit runs warm-ups: the one-click start takes the person, no sheet', async () => {
    auto.runs = true;
    const r = await findPeopleAt(user, match, NOW);
    if (!r.ok) throw new Error(r.reason);
    const rae = r.people.find((f) => f.name === 'Rae Lin')!;
    const started: string[] = [];
    const out = await warmUpFind(user, match, rae, async (personId) => {
      started.push(personId);
      return {
        kind: 'manual',
        notice: { text: 'Warm-up started. Orbit reminds you of each step.', tone: 'good' },
      };
    });
    const people = await db.people.where('userId').equals(user.id).toArray();
    expect(people.map((p) => p.displayName)).toEqual(['Rae Lin']);
    expect(started).toEqual([people[0]!.id]);
    expect(out).toEqual({ kind: 'warmup', text: 'Warm-up started. Orbit reminds you of each step.' });
    // a refusal says why, under the row
    const uma = r.people.find((f) => f.name === 'Uma Rao')!;
    const refused = await warmUpFind(user, match, uma, async () => ({
      kind: 'refused',
      notice: { text: 'Connect LinkedIn to let Orbit run warm-ups.', tone: 'neutral', action: 'connect' },
    }));
    expect(refused).toEqual({ kind: 'failed', text: 'Connect LinkedIn to let Orbit run warm-ups.' });
  });

  it('through someone the student knows: the person is added and the friend is asked for the intro', async () => {
    const dana = await knows(user.id, 'p_dana', 'Dana Whitfield', 'Acme');
    const r = await findPeopleAt(user, match, NOW);
    if (!r.ok) throw new Error(r.reason);
    const tom = r.people.find((f) => f.name === 'Tom Bay')!;
    const out = await askIntroToFind(user, match, tom, { id: dana.id, name: dana.displayName });
    const added = (await db.people.where('userId').equals(user.id).toArray()).find(
      (p) => p.linkedinMemberId === 'T1',
    );
    expect(added?.displayName).toBe('Tom Bay');
    const ask = await db.suggestions.where('personId').equals('p_dana').first();
    expect(ask).toMatchObject({ kind: 'intro_request', dedupeKey: `intro:p_dana:${added!.id}` });
    expect(['draft', 'failed']).toContain(out.kind);
    if (out.kind === 'draft') expect(out.draft.personId).toBe('p_dana');
  });

  it('someone the student knows who left the company can make the intro', async () => {
    const kenji = await knows(user.id, 'p_kenji', 'Kenji Mori', 'Acme');
    await knows(user.id, 'p_stranger', 'Sam Poe', 'Initech');
    await db.people.update('p_stranger', {
      tieScore: 0,
      strength: 0,
      interactionCount: 0,
      connectorReason: undefined,
      connectorStrength: undefined,
    });
    const left = { kind: 'employment', isCurrent: false, nameRaw: 'Bask Health', endDate: '2025-06-01' };
    await db.affiliations.bulkPut([
      { id: 'af1', userId: user.id, personId: kenji.id, ...left },
      { id: 'af2', userId: user.id, personId: 'p_stranger', ...left },
    ] as never[]);
    expect(await formerAt(user.id, 'Bask Health')).toEqual({
      id: 'p_kenji',
      name: 'Kenji Mori',
      former: true,
    });
    expect(await formerAt(user.id, 'Nowhere Labs')).toBeUndefined();
  });
});
