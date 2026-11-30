/**
 * People at X, found in the open role: the look the pane makes by itself (one LinkedIn search for the company, at most
 * once a week, kept in this browser), Search again (three searches: a recruiter, the role, the student's school), who
 * is picked and why, each way a look can fail, and the row actions (Write first message, Warm up, an intro through
 * someone the student knows) adding the person only then.
 */
import type { Job, Person, RoleMatch, User } from '@orbit/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { createLocalUser } from './account';

type Found = { id: string; memberId: string; name: string; headline?: string; mutualCount?: number };
const person = (memberId: string, name: string, headline: string, extra: Partial<Found> = {}): Found => ({
  id: `li:${memberId}`,
  memberId,
  name,
  headline,
  ...extra,
});

// LinkedIn as the pane's Find people asks it: what each search answers, and whether it is connected at all
const linkedin = vi.hoisted(() => ({
  lookups: [] as string[],
  ready: true,
  answer: undefined as undefined | ((q: string) => unknown),
}));
vi.mock('./linkedinSearch', async (orig) => {
  const real = await orig<typeof import('./linkedinSearch')>();
  return {
    ...real,
    linkedInLookupReady: async () => linkedin.ready,
    lookUpLinkedInPeople: async (_u: unknown, q: string) => {
      linkedin.lookups.push(q);
      return linkedin.answer!(q);
    },
  };
});

const {
  askIntroToFind,
  findPeopleAt,
  findReason,
  findStep,
  findsKey,
  forgetIntros,
  formerAt,
  keptFindsAt,
  warmUpFind,
  writeToFind,
} = await import('./rolesWayIn');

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

/** A recruiter, two engineers (one the student shares connections with), an alum, and one at another company. */
const BASK = (q: string) => {
  if (q.includes('recruiter'))
    return {
      ok: true,
      people: [
        person('R1', 'Rae Lin', 'Technical Recruiter at Bask Health'),
        person('X1', 'Max Ode', 'Recruiter at Google'),
      ],
    };
  if (q.includes('Michigan'))
    return { ok: true, people: [person('A1', 'Ana Ruiz', 'Product Manager at Bask Health')] };
  return {
    ok: true,
    people: [
      person('T1', 'Tom Bay', 'Software Engineer, Bask Health'),
      person('T2', 'Uma Rao', 'Software Engineer at Bask Health', { mutualCount: 2 }),
      person('T3', 'Vic Ito', 'Software Engineer at Bask Health'),
    ],
  };
};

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
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: now,
    updatedAt: now,
  } as Person;
  await db.people.put(p);
  return p;
}

describe('Find people at X, where the role is open', () => {
  let user: User;
  beforeEach(async () => {
    linkedin.lookups.length = 0;
    linkedin.ready = true;
    linkedin.answer = BASK;
    await wipeDatabase();
    forgetIntros();
    user = await createLocalUser({
      fullName: 'Ravi Jain',
      email: 'ravi@umich.edu',
      school: 'University of Michigan',
    });
  });

  it('looks by itself with one search for the company; picks only people there, the warmest first, each with why', async () => {
    linkedin.answer = (q) => ({
      ok: true,
      people:
        q === 'Bask Health'
          ? [
              person('T1', 'Tom Bay', 'Software Engineer, Bask Health'),
              person('X1', 'Max Ode', 'Recruiter at Google'),
              person('R1', 'Rae Lin', 'Technical Recruiter at Bask Health'),
              person('T2', 'Uma Rao', 'Operations at Bask Health', { mutualCount: 2 }),
            ]
          : [],
    });
    const r = await findPeopleAt(user, match, NOW);
    expect(linkedin.lookups).toEqual(['Bask Health']);
    if (!r.ok) throw new Error(r.reason);
    expect(r.people.map((f) => [f.name, f.picked, findReason(f, user), findStep(f)])).toEqual([
      ['Uma Rao', 'there', '2 mutual connections', 'write'],
      ['Rae Lin', 'recruiter', 'Recruits there', 'warm'],
      ['Tom Bay', 'team', 'On the team', 'warm'],
    ]);
    // the one at another company is never picked, and looking adds nobody to People or the pipeline
    expect(r.people.some((f) => f.name === 'Max Ode')).toBe(false);
    expect(await db.people.where('userId').equals(user.id).count()).toBe(0);
    expect(await db.chats.count()).toBe(0);
    expect(await db.outbound.count()).toBe(0);
    expect(await db.targetCompanies.count()).toBe(0);
  });

  it('Search again looks for a recruiter, the role and alumni, and adds who it finds to who was there', async () => {
    await findPeopleAt(user, match, NOW);
    expect(linkedin.lookups).toEqual(['Bask Health']);
    const r = await findPeopleAt(user, match, NOW, { again: true });
    expect(linkedin.lookups).toEqual([
      'Bask Health',
      'Bask Health recruiter',
      'Bask Health Software Engineer Intern',
      'Bask Health University of Michigan',
    ]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.people.map((f) => [f.name, f.picked, findReason(f, user)])).toEqual([
      // the first look's people stay where they were
      ['Uma Rao', 'team', '2 mutual connections'],
      ['Tom Bay', 'team', 'On the team'],
      ['Vic Ito', 'team', 'On the team'],
      // then the new ones, the warmest first
      ['Ana Ruiz', 'alum', 'Also went to Michigan'],
      ['Rae Lin', 'recruiter', 'Recruits there'],
    ]);
    expect(await db.people.where('userId').equals(user.id).count()).toBe(0);
  });

  it('a result the recruiter search turned up whose headline does not say recruiter is not called one', async () => {
    linkedin.answer = (q) => ({
      ok: true,
      people: q.includes('recruiter') ? [person('E1', 'Eli Fox', 'Designer at Bask Health')] : [],
    });
    const r = await findPeopleAt(user, match, NOW, { again: true });
    if (!r.ok) throw new Error(r.reason);
    expect(r.people.map((f) => [f.name, f.picked, findReason(f, user)])).toEqual([
      // no label of their own: the row shows the headline alone
      ['Eli Fox', 'there', ''],
    ]);
  });

  it('is kept a week: the role opened again, or the page reloaded, asks LinkedIn nothing', async () => {
    expect(await keptFindsAt(user.id, 'Bask Health', NOW)).toBeUndefined();
    const first = await findPeopleAt(user, match, NOW);
    expect(linkedin.lookups).toHaveLength(1);
    // again in the same visit
    expect(await findPeopleAt(user, match, NOW)).toEqual(first);
    expect(await keptFindsAt(user.id, 'bask health', NOW)).toEqual(first);
    // after a reload (what this visit read is gone; the browser's copy is not), six days on
    forgetIntros();
    const later = new Date('2026-11-30T15:00:00Z');
    expect(await keptFindsAt(user.id, 'Bask Health', later)).toEqual(first);
    expect(await findPeopleAt(user, match, later)).toEqual(first);
    expect(linkedin.lookups).toHaveLength(1);
    // a week on, the copy is too old to show, and the next look searches once more
    forgetIntros();
    const week = new Date('2026-12-02T15:00:00Z');
    expect(await keptFindsAt(user.id, 'Bask Health', week)).toBeUndefined();
    await findPeopleAt(user, match, week);
    expect(linkedin.lookups).toHaveLength(2);
  });

  it('nobody there: says so, and does not look again for a week, even after a reload', async () => {
    linkedin.answer = () => ({ ok: true, people: [person('X1', 'Max Ode', 'Engineer at Google')] });
    expect(await findPeopleAt(user, match, NOW)).toEqual({ ok: true, people: [] });
    expect(await findPeopleAt(user, match, NOW)).toEqual({ ok: true, people: [] });
    forgetIntros();
    expect(await findPeopleAt(user, match, NOW)).toEqual({ ok: true, people: [] });
    expect(linkedin.lookups).toHaveLength(1);
  });

  it('LinkedIn not connected: says so without searching', async () => {
    linkedin.ready = false;
    expect(await findPeopleAt(user, match, NOW)).toEqual({ ok: false, reason: 'not_connected' });
    expect(await findPeopleAt(user, match, NOW, { again: true })).toEqual({
      ok: false,
      reason: 'not_connected',
    });
    expect(linkedin.lookups).toHaveLength(0);
  });

  it('the daily limit, or LinkedIn not answering: the reason, nothing kept, and the next look searches', async () => {
    linkedin.answer = () => ({ ok: false, reason: 'limit' });
    expect(await findPeopleAt(user, match, NOW)).toEqual({ ok: false, reason: 'limit' });
    linkedin.answer = () => {
      throw new Error('offline');
    };
    expect(await findPeopleAt(user, match, NOW)).toEqual({ ok: false, reason: 'unavailable' });
    expect(await keptFindsAt(user.id, 'Bask Health', NOW)).toBeUndefined();
    linkedin.answer = BASK;
    const r = await findPeopleAt(user, match, NOW);
    expect(r.ok && r.people.length).toBe(3);
  });

  it('this browser’s own LinkedIn spends one of the day’s searches, and stops at the daily limit', async () => {
    const { DAILY, readBudget, writeBudget } = await import('./enrichment/store');
    const day = (await readBudget(user.id, NOW)).day;
    await writeBudget(user.id, { day, used: { search: DAILY.search - 1 } });
    const r = await findPeopleAt(user, match, NOW);
    // one search was left: the look makes it, and the day's searches are now spent
    expect(linkedin.lookups).toEqual(['Bask Health']);
    expect(r.ok && r.people.length).toBe(3);
    expect((await readBudget(user.id, NOW)).used.search).toBe(DAILY.search);
    // what it found is forgotten (the day's count is not): the next look has no search left
    forgetIntros();
    await db.kv.delete(findsKey(user.id, 'Bask Health'));
    expect(await findPeopleAt(user, match, NOW)).toEqual({ ok: false, reason: 'limit' });
    expect(linkedin.lookups).toHaveLength(1);
  });

  it('Write first message adds the person and writes it; nothing is sent, and no target is made', async () => {
    const r = await findPeopleAt(user, match, NOW, { again: true });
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
    await db.people.update('p_stranger', { tieScore: 0, strength: 0, interactionCount: 0 });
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
