import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importStage, networkState } from '../../functions/_shared/friends/network.ts';
import { refreshFriendShares } from '../../functions/_shared/friends/shares.ts';
import { sqlQueue } from '../../functions/_shared/queue.ts';
import { defaultHandlers } from '../../functions/orbit-worker/worker.ts';
import { addPerson, addTie, api, fakeNet, jsonRes, signedInUser } from '../helpers/agents.ts';
import { parseMime } from '../helpers/mime.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';
import { recording } from '../helpers/statements.ts';

/**
 * Friends over the API (plan 29 §A4, §A7): invite, accept, what each side sees, the friend layer in /paths/find, the
 * ask and the forward, revocation, and the shape of what crosses (never an address, never a score).
 */

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

type Err = { error: { code: string; message: string } };
type Friend = {
  friendshipId: string;
  userId: string;
  name: string;
  shares: number;
  atTargets: number;
  myMode: string;
  personId?: string;
  linkedinUrl?: string;
  network?: string;
};
type Share = Record<string, unknown> & { personId: string; displayName: string; closeness: number };
type Found = {
  paths: {
    id: string;
    nodes: string[];
    p: number;
    firstHopId: string;
    reasonText: string;
    names: Record<string, string>;
    hops: {
      fromId: string;
      toId: string;
      p: number;
      via?: { kind: string; userId: string; name: string };
      phrase?: string;
    }[];
  }[];
  sources: string[];
  fallback?: string;
};

const SHARE_KEYS = [
  'closeness',
  'company',
  'companyDomain',
  'displayName',
  'isAlumni',
  'linkedinSlug',
  'personId',
  'photoUrl',
  'school',
  'title',
];

async function visible(viewer: string, owner: string): Promise<boolean> {
  const [r] = await t.db.sql<{
    v: boolean;
  }>`select orbit.friend_visible(${viewer}::uuid, ${owner}::uuid) as v`;
  return r!.v;
}

/** Two signed-in students with a few people each, friends after the invite and the accept. */
async function twoFriends(mode: 'all' | 'companies' | 'none' = 'all') {
  const call = api(t, fakeNet(), { env: {} });
  const maya = await signedInUser(t, { firstName: 'Maya' });
  const ana = await signedInUser(t, { firstName: 'Ana' });
  // Ana knows Dan at Stripe (close, by her own label), Priya at Figma, and a private contact nobody should see
  const dan = await addPerson(t, ana.userId, {
    name: 'Dan Lee',
    title: 'Staff Engineer',
    org: 'Stripe',
    linkedinUrl: 'https://www.linkedin.com/in/dan-lee-stripe',
    email: 'dan@stripe.com',
    score: 85,
  });
  await t.db
    .sql`insert into orbit.tie_labels (user_id, person_id, closeness) values (${ana.userId}::uuid, ${dan}::uuid, 5)`;
  const priya = await addPerson(t, ana.userId, {
    name: 'Priya Raman',
    title: 'Product Manager',
    org: 'Figma',
    linkedinUrl: 'https://www.linkedin.com/in/priya-raman',
    score: 50,
  });
  const secret = await addPerson(t, ana.userId, {
    name: 'Secret Person',
    org: 'Stripe',
    email: 'secret@stripe.com',
  });
  await t.db.sql`update orbit.people set private = true where id = ${secret}::uuid`;
  // Maya knows Sam, who knows Dan on LinkedIn; Maya's Stripe target
  const sam = await addPerson(t, maya.userId, { name: 'Sam Ortiz', score: 40 });
  await call('/goals/upsert', maya.token, {
    goal: { kind: 'recruiting', title: 'PM internships', targets: { organizations: ['Stripe', 'Linear'] } },
  });
  const inv = await call<{ code: string; link: string; status: string; invite: { id: string } }>(
    '/friends/invite',
    maya.token,
    { email: ana.email },
  );
  expect(inv.status).toBe(200);
  expect(inv.body.status).toBe('requested');
  const acc = await call<{ friend: Friend }>('/friends/accept', ana.token, { code: inv.body.code, mode });
  expect(acc.status).toBe(200);
  return { call, maya, ana, dan, priya, secret, sam, friendshipId: acc.body.friend.friendshipId };
}

describe('friends over orbit-api', () => {
  it('invite, accept, and each side sees the other once both share; none turns one direction off', async () => {
    const { call, maya, ana } = await twoFriends();
    expect(await visible(maya.userId, ana.userId)).toBe(true);
    expect(await visible(ana.userId, maya.userId)).toBe(true);
    // the projections are built by the refresh job the accept queued
    const handlers = defaultHandlers({});
    for (const u of [maya, ana])
      await handlers.friend_shares_refresh!(
        {
          queue: 'orbit_score',
          msgId: 1,
          readCt: 1,
          kind: 'friend_shares_refresh',
          userId: u.userId,
          payload: {},
        },
        { db: t.db, queue: null as never, now: () => new Date() },
      );
    const mine = await call<{ friends: Friend[]; pending: unknown[] }>('/friends', maya.token, {});
    expect(mine.status).toBe(200);
    expect(mine.body.friends).toHaveLength(1);
    const ana1 = mine.body.friends[0]!;
    expect(ana1.name).toBe('Ana Rivera');
    // Dan and Priya, never the private one
    expect(ana1.shares).toBe(2);
    expect(ana1.atTargets).toBe(1);
    expect(ana1.myMode).toBe('all');
    // Ana stops sharing: Maya sees nothing of hers, Ana still sees Maya's
    const off = await call<{ mode: string; shares: number }>('/friends/settings', ana.token, {
      friendshipId: ana1.friendshipId,
      mode: 'none',
    });
    expect(off.status).toBe(200);
    expect(off.body.shares).toBe(0);
    expect(await visible(maya.userId, ana.userId)).toBe(false);
    expect(await visible(ana.userId, maya.userId)).toBe(true);
    const after = await call<{ friends: Friend[] }>('/friends', maya.token, {});
    expect(after.body.friends[0]!.shares).toBe(0);
    const denied = await call<Err>('/friends/shares', maya.token, { friendUserId: ana.userId });
    expect(denied.status, JSON.stringify(denied.body)).toBe(403);
    // only at Stripe: Dan shows, Priya does not
    await call('/friends/settings', ana.token, {
      friendshipId: ana1.friendshipId,
      mode: 'companies',
      companyDomains: ['stripe.com'],
    });
    await t.db
      .sql`update orbit.organizations set domains = '{stripe.com}' where user_id = ${ana.userId}::uuid and name_norm = 'stripe'`;
    await refreshFriendShares(t.db, ana.userId, new Date());
    const some = await call<{ shares: Share[]; total: number }>('/friends/shares', maya.token, {
      friendUserId: ana.userId,
    });
    expect(some.status).toBe(200);
    expect(some.body.shares.map((s) => s.displayName)).toEqual(['Dan Lee']);
    // Ana's preview for Maya is that narrower share; her default preview is still everyone
    const forMaya = await call<{ shares: Share[]; mode: string; total: number }>(
      '/friends/preview',
      ana.token,
      {
        friendshipId: ana1.friendshipId,
      },
    );
    expect(forMaya.body.mode).toBe('companies');
    expect(forMaya.body.shares.map((s) => s.displayName)).toEqual(['Dan Lee']);
    const byDefault = await call<{ mode: string; total: number }>('/friends/preview', ana.token, {});
    expect(byDefault.body.mode).toBe('all');
    expect(byDefault.body.total).toBe(2);
    // a friendship that is not Ana's shows nothing
    const notHers = await call<Err>('/friends/preview', maya.token, {
      friendshipId: '00000000-0000-4000-8000-000000000009',
    });
    expect(notHers.status).toBe(403);
  });

  it("a friend's name opens the student's own record of them, else their LinkedIn", async () => {
    const { call, maya, ana } = await twoFriends();
    const before = await call<{ friends: Friend[] }>('/friends', maya.token, {});
    expect(before.body.friends[0]!.personId).toBeUndefined();
    const id = await addPerson(t, maya.userId, {
      name: 'Ana Rivera',
      email: ana.email,
      linkedinUrl: 'https://www.linkedin.com/in/ana-rivera',
    });
    const after = await call<{ friends: Friend[] }>('/friends', maya.token, {});
    expect(after.body.friends[0]).toMatchObject({
      personId: id,
      linkedinUrl: 'https://www.linkedin.com/in/ana-rivera',
    });
  });

  it('each friend says where their network stands: empty, ready, syncing, or not sharing', async () => {
    const { call, maya, ana, friendshipId } = await twoFriends();
    const anaFor = async (token: string) =>
      (await call<{ friends: Friend[] }>('/friends', token, {})).body.friends[0]!;
    // Ana shares everyone, no import is running, and her projection is not built yet: nobody to search
    expect((await anaFor(maya.token)).network).toBe('empty');
    await refreshFriendShares(t.db, ana.userId, new Date());
    const ready = await anaFor(maya.token);
    expect(ready.shares).toBe(2);
    expect(ready.network).toBe('ready');
    // her Gmail's first, recent pass is still walking: more people are on their way
    const gmail = (phase: string) =>
      t.db.sql`update orbit.integration_accounts
                  set sync_state = ${{ gmail: { backfill: { phase } } }}::jsonb
                where user_id = ${ana.userId}::uuid and provider = 'google'`;
    await gmail('recent');
    expect((await anaFor(maya.token)).network).toBe('syncing');
    // only the slow walk through years of old mail is left: her people can be searched, so she is ready
    await gmail('deep');
    expect((await anaFor(maya.token)).network).toBe('ready');
    await gmail('complete');
    expect((await anaFor(maya.token)).network).toBe('ready');
    // LinkedIn's first pass, mid-way; a finished pass, or an account that is no longer linked, is not syncing
    const linkedin = (state: Record<string, unknown>, status = 'active') =>
      t.db.sql`
        insert into orbit.integration_accounts (user_id, provider, external_account_id, status, sync_state)
        values (${ana.userId}::uuid, 'linkedin', 'li-ana', ${status}, ${{ linkedin: state }}::jsonb)
        on conflict (user_id, provider) where provider <> 'google' do update set status = excluded.status, sync_state = excluded.sync_state`;
    await linkedin({ stage: 'chats' });
    expect((await anaFor(maya.token)).network).toBe('syncing');
    await linkedin({ stage: 'chats' }, 'revoked');
    expect((await anaFor(maya.token)).network).toBe('ready');
    await linkedin({ stage: 'relations' });
    expect((await anaFor(maya.token)).network).toBe('syncing');
    // Ana's own import says nothing about Maya's network, as Ana sees it (Maya's projection is not built: empty)
    expect((await anaFor(ana.token)).network).toBe('empty');
    await linkedin({ stage: 'done', syncedAt: '2026-11-01T00:00:00.000Z' });
    expect((await anaFor(maya.token)).network).toBe('ready');
    // a later refresh walks known people again: a finished first pass stays ready
    await linkedin({ stage: 'relations', syncedAt: '2026-11-01T00:00:00.000Z' });
    expect((await anaFor(maya.token)).network).toBe('ready');
    // she turns sharing off: that is all Maya is told, even while an import runs
    await gmail('deep');
    await call('/friends/settings', ana.token, { friendshipId, mode: 'none' });
    const off = await anaFor(maya.token);
    expect(off.shares).toBe(0);
    expect(off.network).toBe('not_sharing');
    // the accept answers with the same line
    const bea = await signedInUser(t, { firstName: 'Bea' });
    const inv = await call<{ code: string }>('/friends/invite', maya.token, { email: bea.email });
    const acc = await call<{ friend: Friend }>('/friends/accept', bea.token, {
      code: inv.body.code,
      mode: 'all',
    });
    expect(acc.body.friend.network).toBe('empty');
  });

  it('a request sent waits under pending with their name and photo; an emailed invite with the address alone', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const a = await signedInUser(t, { firstName: 'Ade' });
    const b = await signedInUser(t, { firstName: 'Bea' });
    type Pending = {
      id: string;
      direction: string;
      name: string | null;
      email: string | null;
      avatarUrl?: string | null;
      personId?: string;
      linkedinUrl?: string;
      status: string;
    };
    const photo = 'https://lh3.googleusercontent.com/a/bea-photo';
    await t.db.sql`update orbit.users set avatar_url = ${photo} where id = ${b.userId}::uuid`;
    const req = await call<{ friendshipId: string }>('/friends/request', a.token, { userId: b.userId });
    expect(req.status).toBe(200);
    const stranger = await call<{ status: string }>('/friends/invite', a.token, {
      email: 'not.on.orbit@example.org',
    });
    expect(stranger.status).toBe(200);
    const sent = await call<{ pending: Pending[]; friends: Friend[] }>('/friends', a.token, {});
    expect(sent.body.friends).toEqual([]);
    expect(sent.body.pending).toHaveLength(2);
    const [toBea, toStranger] = sent.body.pending;
    expect(toBea).toMatchObject({
      id: req.body.friendshipId,
      direction: 'out',
      name: 'Bea Rivera',
      email: null,
      avatarUrl: photo,
      status: 'pending',
    });
    // no record of her and no LinkedIn known: the name leads nowhere yet
    expect(toBea!.personId).toBeUndefined();
    expect(toBea!.linkedinUrl).toBeUndefined();
    expect(toStranger).toMatchObject({
      direction: 'out',
      name: null,
      email: 'not.on.orbit@example.org',
      status: 'pending',
    });
    expect(toStranger!.avatarUrl).toBeUndefined();
    // once Bea is in Ade's people, her name opens that record
    const id = await addPerson(t, a.userId, {
      name: 'Bea Rivera',
      email: b.email,
      linkedinUrl: 'https://www.linkedin.com/in/bea-rivera',
    });
    const linked = await call<{ pending: Pending[] }>('/friends', a.token, {});
    expect(linked.body.pending[0]).toMatchObject({
      personId: id,
      linkedinUrl: 'https://www.linkedin.com/in/bea-rivera',
    });
    // Bea's side: the request waiting on her, with Ade's name (he has no photo) and never his address
    const got = await call<{ pending: Pending[] }>('/friends', b.token, {});
    expect(got.body.pending).toEqual([
      expect.objectContaining({ direction: 'in', name: 'Ade Rivera', email: null, avatarUrl: null }),
    ]);
    expect(JSON.stringify(got.body)).not.toContain(a.email);
    // accepted: nothing is left pending between the two
    await call('/friends/accept', b.token, { friendshipId: req.body.friendshipId, mode: 'all' });
    const after = await call<{ pending: Pending[]; friends: Friend[] }>('/friends', a.token, {});
    expect(after.body.pending.map((p) => p.email)).toEqual(['not.on.orbit@example.org']);
    expect(after.body.friends.map((f) => f.name)).toEqual(['Bea Rivera']);
  });

  it('a friend’s network reads closest first by the score behind the word, narrows by the word, and leaves the student out', async () => {
    const { call, maya, ana, dan, priya } = await twoFriends();
    const add = async (name: string, share: number, slug: string) => {
      const id = await addPerson(t, ana.userId, {
        name,
        org: 'Elsewhere',
        linkedinUrl: `https://www.linkedin.com/in/${slug}`,
        score: share,
      });
      await t.db
        .sql`update orbit.tie_scores set share_score = ${share}::smallint where person_id = ${id}::uuid`;
      return id;
    };
    // Zoe is closer than Dan, who works at Maya's target company: how close comes before where they work
    await add('Zoe Adler', 96, 'zoe-adler');
    await add('Amy Bell', 80, 'amy-bell');
    await t.db.sql`update orbit.tie_scores set share_score = 85 where person_id = ${dan}::uuid`;
    await t.db.sql`update orbit.tie_scores set share_score = 50 where person_id = ${priya}::uuid`;
    // Maya is among Ana's people too, under the LinkedIn profile Maya's own record names
    await add('Maya Rivera', 99, 'maya-herself');
    await t.db
      .sql`update orbit.people set linkedin_slug = 'Maya-Herself' where user_id = ${maya.userId}::uuid and is_self`;
    const own = await t.db.sql`select 1 from orbit.people where user_id = ${maya.userId}::uuid and is_self`;
    if (!own.length)
      await t.db.sql`insert into orbit.people (user_id, display_name, name_norm, is_self, linkedin_slug)
                     values (${maya.userId}::uuid, 'Maya Rivera', 'maya rivera', true, 'Maya-Herself')`;
    await refreshFriendShares(t.db, ana.userId, new Date());
    const read = async (extra: Record<string, unknown> = {}) => {
      const r = await call<{ shares: Share[]; total: number }>('/friends/shares', maya.token, {
        friendUserId: ana.userId,
        ...extra,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.total).toBe(r.body.shares.length);
      for (const s of r.body.shares) expect(Object.keys(s).sort()).toEqual(SHARE_KEYS);
      return r.body.shares.map((s) => s.displayName);
    };
    expect(await read()).toEqual(['Zoe Adler', 'Dan Lee', 'Amy Bell', 'Priya Raman']);
    expect(await read({ minCloseness: 3 })).toEqual(['Zoe Adler', 'Dan Lee', 'Amy Bell']);
    expect(await read({ minCloseness: 3, q: 'elsewhere' })).toEqual(['Zoe Adler', 'Amy Bell']);
    // anything else is no filter at all, never an error
    expect(await read({ minCloseness: 'x' })).toHaveLength(4);
  });

  it('several networks read as one: a friend and someone not on Orbit, one row a person, closest first, no score sent', async () => {
    const { call, maya, ana, dan, sam } = await twoFriends();
    await refreshFriendShares(t.db, ana.userId, new Date());
    // Maya's own Orbit: Sam introduced her to Lena, and is connected to Dan on LinkedIn
    const lena = await addPerson(t, maya.userId, { name: 'Lena Ode', org: 'Linear', score: 30 });
    const mayasDan = await addPerson(t, maya.userId, {
      name: 'Dan Lee',
      org: 'Stripe',
      linkedinUrl: 'https://www.linkedin.com/in/dan-lee-stripe',
    });
    const tie = async (a: string, b: string, kind: string, w: number, c: number) => {
      const [x, y] = a < b ? [a, b] : [b, a];
      await t.db.sql`
        insert into orbit.ties (user_id, a_person_id, b_person_id, kind, weight, confidence, evidence, first_seen_at,
                                last_seen_at)
        values (${maya.userId}::uuid, ${x}::uuid, ${y}::uuid, ${kind}, ${w}::real, ${c}::real, '{}'::jsonb, now(), now())`;
    };
    await tie(sam, lena, 'introduced_by', 0.85, 0.95);
    type Via = {
      friendUserId?: string;
      personId?: string;
      targetId: string;
      closeness: number;
      reason?: string;
    };
    type Got = { people: { displayName: string; closeness: number; via: Via[] }[]; total: number };
    const read = async (b: Record<string, unknown>) => {
      const r = await call<Got>('/friends/network', maya.token, b);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(JSON.stringify(r.body)).not.toMatch(/@|score|hash|member/i);
      expect(r.body.total).toBe(r.body.people.length);
      return r.body.people;
    };
    const both = { friendUserIds: [ana.userId], people: [{ personId: sam, mutualIds: [mayasDan] }] };
    const all = await read(both);
    // Dan is known by both and is one row: Ana's word for him first, and what Orbit goes by for Sam
    expect(all.map((p) => p.displayName).sort()).toEqual(['Dan Lee', 'Lena Ode', 'Priya Raman']);
    const d = all.find((p) => p.displayName === 'Dan Lee')!;
    expect(all[0]).toBe(d);
    expect(d.closeness).toBe(3);
    expect(d.via.map((v) => v.friendUserId ?? v.personId)).toEqual([ana.userId, sam]);
    expect(d.via.map((v) => v.targetId)).toEqual([dan, mayasDan]);
    expect(d.via[1]!.reason).toMatch(/LinkedIn/);
    // the words and the closeness are over the whole group
    expect((await read({ ...both, q: 'figma' })).map((p) => p.displayName)).toEqual(['Priya Raman']);
    expect((await read({ ...both, minCloseness: 3 })).map((p) => p.displayName)).not.toContain('Priya Raman');
    // Sam alone: only what Maya's own Orbit says of Sam
    expect((await read({ people: [{ personId: sam }] })).map((p) => p.displayName)).toEqual(['Lena Ode']);
    // the picked are never results of each other's networks
    const withDan = await read({ friendUserIds: [ana.userId], people: [{ personId: mayasDan }] });
    expect(withDan.map((p) => p.displayName)).toEqual(['Priya Raman']);
  });

  it('a group search refuses a stranger, someone else’s person, no one and too many', async () => {
    const { call, maya, ana, dan } = await twoFriends();
    const stranger = await signedInUser(t, { firstName: 'Zed' });
    const status = (b: Record<string, unknown>) =>
      call<Err>('/friends/network', maya.token, b).then((r) => r.status);
    expect(await status({ friendUserIds: [ana.userId, stranger.userId] })).toBe(403);
    // Dan here is Ana's record, not Maya's
    expect(await status({ people: [{ personId: dan }] })).toBe(404);
    expect(await status({})).toBe(400);
    expect(await status({ friendUserIds: Array.from({ length: 9 }, () => crypto.randomUUID()) })).toBe(400);
  });

  it('a stranger cannot read a projection (403), and nothing Google-derived crosses in what a friend reads', async () => {
    const { call, ana, maya } = await twoFriends();
    await refreshFriendShares(t.db, ana.userId, new Date());
    const stranger = await signedInUser(t, { firstName: 'Zed' });
    const r = await call<Err>('/friends/shares', stranger.token, { friendUserId: ana.userId });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('forbidden');
    const ask = await call<Err>('/friends/asks', stranger.token, {
      friendUserId: ana.userId,
      targetPersonId: '00000000-0000-4000-8000-000000000001',
      note: 'please',
    });
    expect(ask.status).toBe(403);
    const ok = await call<{ shares: Share[] }>('/friends/shares', maya.token, { friendUserId: ana.userId });
    expect(ok.status).toBe(200);
    expect(ok.body.shares.length).toBeGreaterThan(0);
    for (const s of ok.body.shares) {
      expect(Object.keys(s).sort()).toEqual(SHARE_KEYS);
      expect(JSON.stringify(s)).not.toMatch(/@|score|email|phone|note/i);
      expect([1, 2, 3]).toContain(s.closeness);
    }
    // Dan: Ana's label says close, so a friend sees "close"; Priya's score of 50 was built from mail, so "knows"
    const dan = ok.body.shares.find((s) => s.displayName === 'Dan Lee')!;
    expect(dan.closeness).toBe(3);
    expect(dan.linkedinSlug).toBe('dan-lee-stripe');
    // the student's own preview is the same rows, row for row
    const preview = await call<{ shares: Share[]; mode: string }>('/friends/preview', ana.token, {});
    expect(preview.body.mode).toBe('all');
    expect(preview.body.shares.map((s) => s.personId).sort()).toEqual(
      ok.body.shares.map((s) => s.personId).sort(),
    );
    expect(preview.body.shares.map((s) => s.displayName)).not.toContain('Secret Person');
    // the student's own view carries each score; what a friend is sent never does
    type Scored = Share & { score?: number };
    const own = preview.body.shares as Scored[];
    for (const s of own) expect(typeof s.score).toBe('number');
    for (const s of ok.body.shares as Scored[]) expect(s).not.toHaveProperty('score');
    expect(own.map((s) => s.score)).toEqual(own.map((s) => s.score!).sort((x, y) => y - x));
    // a closeness range narrows it, both ends included, with a search too; `total` counts who is in it
    const top = own[0]!;
    const inRange = (b: Record<string, unknown>) =>
      call<{ shares: Scored[]; total: number }>('/friends/preview', ana.token, b).then((r) => r.body);
    const exact = await inRange({ minScore: top.score, maxScore: top.score });
    expect(exact.shares.map((s) => s.personId)).toContain(top.personId);
    expect(exact.shares.every((s) => s.score === top.score)).toBe(true);
    expect(exact.total).toBe(exact.shares.length);
    expect((await inRange({ minScore: top.score! + 1 })).total).toBe(0);
    expect((await inRange({ maxScore: top.score! - 1 })).shares.map((s) => s.personId)).not.toContain(
      top.personId,
    );
    expect(
      (await inRange({ q: 'dan', minScore: 0, maxScore: 100 })).shares.map((s) => s.displayName),
    ).toEqual(['Dan Lee']);
    expect((await inRange({ minScore: 'x', maxScore: 900 })).total).toBe(own.length);
  });

  it("/paths/find ranks the friend route with the student's own and marks its hops `via`", async () => {
    const { call, maya, ana, dan, sam } = await twoFriends();
    await refreshFriendShares(t.db, ana.userId, new Date());
    // Maya has her own Dan (same LinkedIn slug) and Sam is a LinkedIn mutual of his
    const myDan = await addPerson(t, maya.userId, {
      name: 'Dan Lee',
      title: 'Staff Engineer',
      org: 'Stripe',
      linkedinUrl: 'https://www.linkedin.com/in/dan-lee-stripe',
    });
    await addTie(t, maya.userId, sam, myDan, 'linkedin_mutual', 0.3, 0.95);
    const r = await call<Found>('/paths/find', maya.token, { target: { personId: myDan } });
    expect(r.status).toBe(200);
    expect(r.body.sources).toContain('friends');
    const viaAna = r.body.paths.find((p) => p.firstHopId === `friend:${ana.userId}`);
    expect(viaAna).toBeDefined();
    expect(viaAna!.nodes).toEqual(['user', `friend:${ana.userId}`, myDan]);
    expect(viaAna!.hops[0]!.p).toBeCloseTo(0.9);
    expect(viaAna!.hops[1]!.p).toBeCloseTo(0.85);
    expect(viaAna!.hops[0]!.via).toEqual({ kind: 'friend', userId: ana.userId, name: 'Ana Rivera' });
    expect(viaAna!.hops[1]!.via?.kind).toBe('friend');
    expect(viaAna!.hops[1]!.phrase).toBe('is close to Dan');
    expect(viaAna!.reasonText).toBe('Ana (friend) is close to Dan at Stripe.');
    expect(viaAna!.names[`friend:${ana.userId}`]).toBe('Ana Rivera');
    // a close friend's close contact outranks a weak LinkedIn-mutual route
    const viaSam = r.body.paths.find((p) => p.firstHopId === sam);
    expect(viaSam).toBeDefined();
    expect(viaAna!.p).toBeGreaterThan(viaSam!.p);
    expect(r.body.paths[0]!.firstHopId).toBe(`friend:${ana.userId}`);
    // the friend's hop never carries anything of Ana's own history with Dan
    expect(JSON.stringify(viaAna)).not.toMatch(/email|meeting|score/i);
    // a company lookup lists the friend's person Maya does not have as a way in
    const c = await call<Found>('/paths/find', maya.token, { target: { company: 'Figma' } });
    expect(c.status).toBe(200);
    const priyaPath = c.body.paths.find((p) => p.nodes[2]?.startsWith('friend_person:'));
    expect(priyaPath).toBeDefined();
    expect(priyaPath!.names[priyaPath!.nodes[2]!]).toBe('Priya Raman');
    // Priya's 50 was built from mail, which never crosses: to a friend she is someone Ana knows
    expect(priyaPath!.reasonText).toBe('Ana (friend) knows Priya at Figma.');
    void dan;
  });

  it('reading the friends and the asks writes nothing, and what ran out reads as ended before the nightly sweep', async () => {
    const { call, maya, ana, dan } = await twoFriends();
    await refreshFriendShares(t.db, ana.userId, new Date());
    const asked = await call<{ ask: { id: string } }>('/friends/asks', maya.token, {
      friendUserId: ana.userId,
      targetPersonId: dan,
      note: 'Fifteen minutes on how the payments team decides what to automate.',
    });
    expect(asked.status).toBe(200);
    const askId = asked.body.ask.id;
    // the ask has waited 15 days, and an invite Maya sent ran out yesterday: nothing has swept either
    await t.db
      .sql`update orbit.friend_intro_asks set created_at = now() - interval '15 days' where id = ${askId}::uuid`;
    await t.db.sql`
      insert into orbit.friend_invites (from_user_id, to_email, code, status, created_at, expires_at)
      values (${maya.userId}::uuid, 'ran.out@example.org', 'coderanout0000000000001', 'pending',
              now() - interval '15 days', now() - interval '1 day')`;
    const seen = recording(t);
    const read = api(seen.t, fakeNet(), { env: {} });
    seen.texts.length = 0;
    const friends = await read<{ pending: { email: string | null }[] }>('/friends', maya.token, {});
    expect(friends.status).toBe(200);
    expect(friends.body.pending.map((p) => p.email)).not.toContain('ran.out@example.org');
    const mine = await read<{ asked: { id: string; status: string; answeredAt: string | null }[] }>(
      '/friends/asks',
      maya.token,
      {},
    );
    const theirs = await read<{ received: { id: string; status: string }[] }>('/friends/asks', ana.token, {});
    expect(mine.body.asked.find((a) => a.id === askId)).toMatchObject({ status: 'expired' });
    expect(mine.body.asked.find((a) => a.id === askId)!.answeredAt).not.toBeNull();
    expect(theirs.body.received.find((a) => a.id === askId)).toMatchObject({ status: 'expired' });
    // three reads, and not one statement that writes or sweeps
    expect(seen.texts.length).toBeGreaterThan(0);
    expect(seen.written()).toEqual([]);
    const stored = async () =>
      (
        await t.db.sql<{
          status: string;
        }>`select status from orbit.friend_intro_asks where id = ${askId}::uuid`
      )[0]!.status;
    expect(await stored()).toBe('asked');
    // it can no longer be answered, and it no longer blocks asking again
    const late = await call<Err>(`/friends/asks/${askId}/respond`, ana.token, { action: 'forward' });
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('already_answered');
    const again = await call<{ ask: { id: string; status: string } }>('/friends/asks', maya.token, {
      friendUserId: ana.userId,
      targetPersonId: dan,
      note: 'Asking again, two weeks on.',
    });
    expect(again.status).toBe(200);
    expect(again.body.ask.status).toBe('asked');
    // the nightly sweep closes the rows themselves
    const [n] = await t.db.sql<{ n: number }>`select orbit.expire_friend_asks() as n`;
    expect(n!.n).toBe(2);
    expect(await stored()).toBe('expired');
  });

  it('an ask goes to the friend on LinkedIn too when the two are connected there, once, and says where it went', async () => {
    const { call, maya, ana, dan, priya } = await twoFriends();
    await refreshFriendShares(t.db, ana.userId, new Date());
    type Asked = {
      ask: { id: string; status: string; sent?: { channel: string; at: string } };
      notSent?: string;
    };
    const note = 'Junior at Stanford on payments infra; 15 minutes on how the team decides what to automate.';
    // Maya's LinkedIn is not connected to Orbit: the ask stands in Orbit alone, and the answer says why
    const alone = await call<Asked>('/friends/asks', maya.token, {
      friendUserId: ana.userId,
      targetPersonId: priya,
      note,
      linkedin: true,
    });
    expect(alone.status).toBe(200);
    expect(alone.body.ask.status).toBe('asked');
    expect(alone.body.ask.sent).toBeUndefined();
    expect(alone.body.notSent).toBe('linkedin_not_connected');
    // connected, but Ana is not among Maya's connections: still Orbit alone, and never a connection request
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
      values (${maya.userId}::uuid, 'linkedin', 'acc-maya-ask', 'active')`;
    await t.db
      .sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, status, sync_state)
      values (${ana.userId}::uuid, 'linkedin', 'acc-ana-ask', 'active', ${{ linkedin: { selfMemberId: 'ACoAna' } }}::jsonb)`;
    const net = fakeNet((c) =>
      c.url.endsWith('/api/v1/chats') && c.method === 'POST'
        ? jsonRes(201, { chat_id: 'chat-ana', message_id: 'msg-ask-1' })
        : undefined,
    );
    const live = api(t, net, {
      env: { unipileKey: 'unipile-placeholder', unipileBase: 'https://unipile.test' },
    });
    const stranger = await live<Asked>(`/friends/asks/${alone.body.ask.id}/send`, maya.token, {});
    expect(stranger.status).toBe(200);
    expect(stranger.body.notSent).toBe('not_a_connection');
    expect(net.calls).toHaveLength(0);
    const shares = await live<{ linkedin?: boolean }>('/friends/shares', maya.token, {
      friendUserId: ana.userId,
    });
    expect(shares.body.linkedin).toBe(false);
    // Ana is Maya's connection, found by Ana's own LinkedIn: the press that asks sends it
    const myAna = await addPerson(t, maya.userId, { name: 'Ana Rivera', memberId: 'ACoAna' });
    await t.db.sql`update orbit.people set linkedin_connected_on = now() where id = ${myAna}::uuid`;
    expect(
      (await live<{ linkedin?: boolean }>('/friends/shares', maya.token, { friendUserId: ana.userId })).body
        .linkedin,
    ).toBe(true);
    // a search inside the card does not ask again
    expect(
      (
        await live<{ linkedin?: boolean }>('/friends/shares', maya.token, {
          friendUserId: ana.userId,
          q: 'dan',
        })
      ).body.linkedin,
    ).toBeUndefined();
    const asked = await live<Asked>('/friends/asks', maya.token, {
      friendUserId: ana.userId,
      targetPersonId: dan,
      note,
      linkedin: true,
    });
    expect(asked.status).toBe(200);
    expect(asked.body.notSent).toBeUndefined();
    expect(asked.body.ask.sent?.channel).toBe('linkedin');
    const sent = net.calls.filter((c) => c.url.endsWith('/api/v1/chats'));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toMatchObject({ account_id: 'acc-maya-ask', attendees_ids: 'ACoAna' });
    const text = String((sent[0]!.body as { text: string }).text);
    // the student's own words are the whole message: no opening, no quotes, no link
    expect(text).toBe(note);
    // Dan's address is Ana's alone: it is not in what Maya sends
    expect(text).not.toContain('dan@stripe.com');
    // kept with Ana's history on Maya's side, so her answer has a thread
    const threads = await t.db.sql<{ external_id: string }>`
      select external_id from orbit.threads where user_id = ${maya.userId}::uuid and provider = 'linkedin'`;
    expect(threads.map((x) => x.external_id)).toEqual(['chat-ana']);
    // a second press sends nothing more
    const again = await live<Asked>(`/friends/asks/${asked.body.ask.id}/send`, maya.token, {});
    expect(again.status).toBe(200);
    expect(again.body.ask.sent?.channel).toBe('linkedin');
    expect(net.calls.filter((c) => c.url.endsWith('/api/v1/chats'))).toHaveLength(1);
    // the one that waited in Orbit alone goes on its own press, and both lists say where each went
    const later = await live<Asked>('/friends/asks/send', maya.token, { id: alone.body.ask.id });
    expect(later.body.ask.sent?.channel).toBe('linkedin');
    expect(net.calls.filter((c) => c.url.endsWith('/api/v1/chats'))).toHaveLength(2);
    const lists = await live<{ asked: { id: string; sent?: { channel: string } }[] }>(
      '/friends/asks',
      maya.token,
      {},
    );
    expect(lists.body.asked.map((a) => a.sent?.channel)).toEqual(['linkedin', 'linkedin']);
    // somebody else's ask is not there to send
    expect((await live<Err>(`/friends/asks/${asked.body.ask.id}/send`, ana.token, {})).status).toBe(404);
    // the same person asked for twice still waits on the first
    const quiet = await live<Asked>('/friends/asks', maya.token, {
      friendUserId: ana.userId,
      targetPersonId: (
        await t.db.sql<{ id: string }>`
          select id from orbit.people where user_id = ${ana.userId}::uuid and display_name = 'Dan Lee'`
      )[0]!.id,
      note,
    });
    expect(quiet.status).toBe(409);
  });

  it('LinkedIn refusing the ask leaves it in Orbit, says so, and a later press can still send it', async () => {
    const { maya, ana, dan } = await twoFriends();
    await refreshFriendShares(t.db, ana.userId, new Date());
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
      values (${maya.userId}::uuid, 'linkedin', 'acc-maya-ask2', 'active')`;
    await t.db
      .sql`update orbit.people set linkedin_member_id = 'ACoAna2' where user_id = ${ana.userId}::uuid and is_self`;
    const myAna = await addPerson(t, maya.userId, { name: 'Ana Rivera', memberId: 'ACoAna2' });
    await t.db.sql`update orbit.people set linkedin_connected_on = now() where id = ${myAna}::uuid`;
    let refuse: number | false = 422;
    const net = fakeNet((c) =>
      c.url.endsWith('/api/v1/chats')
        ? refuse
          ? jsonRes(refuse, {})
          : jsonRes(201, { chat_id: 'chat-ana2', message_id: 'msg-ask-2' })
        : undefined,
    );
    const live = api(t, net, {
      env: { unipileKey: 'unipile-placeholder', unipileBase: 'https://unipile.test' },
    });
    type Asked = { ask: { id: string; status: string; sent?: { channel: string } }; notSent?: string };
    const asked = await live<Asked>('/friends/asks', maya.token, {
      friendUserId: ana.userId,
      targetPersonId: dan,
      note: 'Fifteen minutes on payments infra.',
      linkedin: true,
    });
    expect(asked.status).toBe(200);
    expect(asked.body.ask.status).toBe('asked');
    expect(asked.body.ask.sent).toBeUndefined();
    expect(asked.body.notSent).toBe('linkedin_failed');
    // LinkedIn breaking off may have taken it: said as unconfirmed, never as a refusal
    refuse = 502;
    const unsure = await live<Asked>(`/friends/asks/${asked.body.ask.id}/send`, maya.token, {});
    expect(unsure.body.notSent).toBe('linkedin_unconfirmed');
    expect(unsure.body.ask.sent).toBeUndefined();
    refuse = false;
    const again = await live<Asked>(`/friends/asks/${asked.body.ask.id}/send`, maya.token, {});
    expect(again.body.ask.sent?.channel).toBe('linkedin');
    expect(again.body.notSent).toBeUndefined();
  });

  it("the ask goes to the friend, the forward is a draft to the friend's contact with the asker in cc, never auto", async () => {
    const { call, maya, ana, dan, friendshipId } = await twoFriends();
    await t.db
      .sql`update orbit.people set photo_url = 'https://media.licdn.com/dan.jpg' where id = ${dan}::uuid`;
    await refreshFriendShares(t.db, ana.userId, new Date());
    const asked = await call<{
      ask: {
        id: string;
        status: string;
        targetName: string;
        targetPhotoUrl: string | null;
        askerPersonId: string | null;
      };
    }>('/friends/asks', maya.token, {
      friendUserId: ana.userId,
      targetPersonId: dan,
      note: 'Junior at Stanford on payments infra; 15 minutes on how the team decides what to automate.',
    });
    expect(asked.status).toBe(200);
    expect(asked.body.ask.status).toBe('asked');
    expect(asked.body.ask.targetName).toBe('Dan Lee');
    expect(asked.body.ask.targetPhotoUrl).toBe('https://media.licdn.com/dan.jpg');
    // the same ask twice waits on the first
    const again = await call<Err>('/friends/asks', maya.token, {
      friendUserId: ana.userId,
      targetPersonId: dan,
      note: 'again',
    });
    expect(again.status).toBe(409);
    // a person the friend does not share: 404, and nothing about them
    const miss = await call<Err>('/friends/asks', maya.token, {
      friendUserId: ana.userId,
      targetPersonId: '00000000-0000-4000-8000-000000000002',
      note: 'who',
    });
    expect(miss.status).toBe(404);
    // Ana sees it under received
    const lists = await call<{
      asked: { id: string }[];
      received: { id: string; askerName: string; note: string }[];
    }>('/friends/asks', ana.token, {});
    expect(lists.body.received.map((a) => a.id)).toEqual([asked.body.ask.id]);
    expect(lists.body.received[0]!.askerName).toBe('Maya Rivera');
    // Maya cannot answer her own ask
    const notMine = await call<Err>('/friends/asks/respond', maya.token, {
      id: asked.body.ask.id,
      action: 'forward',
    });
    expect(notMine.status).toBe(404);
    const fwd = await call<{
      ask: { status: string; forwardedDraftId: string };
      draft: { id: string; kind: string; channel: string; status: string; body: string; subject: string };
    }>(`/friends/asks/${asked.body.ask.id}/respond`, ana.token, { action: 'forward' });
    expect(fwd.status).toBe(200);
    expect(fwd.body.ask.status).toBe('forwarded');
    expect(fwd.body.draft.kind).toBe('forward_intro');
    expect(fwd.body.draft.channel).toBe('gmail');
    expect(fwd.body.draft.status).toBe('draft');
    expect(fwd.body.draft.subject).toBe('Intro: Maya and Dan');
    expect(fwd.body.draft.body).toContain('Hi Dan,');
    expect(fwd.body.draft.body).toContain("Cc'ing Maya so you two can take it from here");
    expect(fwd.body.draft.body).toMatch(/I'd like to introduce you to Maya\b.*, who asked me for an intro/);
    // what Maya wrote was to Ana: Dan is never shown it
    expect(fwd.body.draft.body).not.toContain('payments infra');
    expect(fwd.body.draft.body).not.toMatch(/[—–!]/);
    const [row] = await t.db.sql<{
      via: { cc: string; friendAskId: string };
      user_id: string;
      person_id: string;
    }>`
      select via, user_id, person_id from orbit.drafts where id = ${fwd.body.draft.id}::uuid`;
    expect(row!.user_id).toBe(ana.userId);
    expect(row!.person_id).toBe(dan);
    expect(row!.via.cc).toBe(maya.email);
    expect(row!.via.friendAskId).toBe(asked.body.ask.id);
    // the asker's list says Ana said yes, and that her forward has not gone yet; Dan's address is nowhere in it
    const mine = await call<{ asked: Record<string, unknown>[] }>('/friends/asks', maya.token, {});
    expect(mine.body.asked[0]!.status).toBe('forwarded');
    expect(mine.body.asked[0]!.forwardSent).toBe(false);
    expect(fwd.body.ask).toMatchObject({ forwardSent: false });
    // once the draft is sent, it reads as forwarded
    await t.db
      .sql`update orbit.drafts set status = 'sent', sent_at = now() where id = ${fwd.body.draft.id}::uuid`;
    const after = await call<{ asked: Record<string, unknown>[] }>('/friends/asks', maya.token, {});
    expect(after.body.asked[0]!.forwardSent).toBe(true);
    await t.db
      .sql`update orbit.drafts set status = 'draft', sent_at = null where id = ${fwd.body.draft.id}::uuid`;
    expect(JSON.stringify(mine.body)).not.toContain('dan@stripe.com');
    // answered once: a second answer is refused
    const twice = await call<Err>(`/friends/asks/${asked.body.ask.id}/respond`, ana.token, {
      action: 'decline',
    });
    expect(twice.status).toBe(409);
    // ending the friendship ends visibility at once and expires what was still open
    const other = await call<{ ask: { id: string } }>('/friends/asks', maya.token, {
      friendUserId: ana.userId,
      targetPersonId: (
        await t.db.sql<{
          id: string;
        }>`select id from orbit.people where user_id = ${ana.userId}::uuid and display_name = 'Priya Raman'`
      )[0]!.id,
      note: 'and Priya too',
    });
    expect(other.status).toBe(200);
    const ended = await call('/friends/end', maya.token, { friendshipId });
    expect(ended.status).toBe(200);
    expect(await visible(maya.userId, ana.userId)).toBe(false);
    expect(await visible(ana.userId, maya.userId)).toBe(false);
    const [expired] = await t.db.sql<{
      status: string;
    }>`select status from orbit.friend_intro_asks where id = ${other.body.ask.id}::uuid`;
    expect(expired!.status).toBe('expired');
    const gone = await call<Found>('/paths/find', maya.token, { target: { company: 'Figma' } });
    expect(gone.body.sources).not.toContain('friends');
  });

  it('rate limits: twenty invites a day, ten asks a day per friend; a link invite needs no address', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const me = await signedInUser(t, { firstName: 'Lim' });
    const link = await call<{ code: string; link: string; status: string }>('/friends/invite', me.token, {});
    expect(link.status).toBe(200);
    expect(link.body.status).toBe('link');
    expect(link.body.code).toHaveLength(22);
    expect(link.body.link).toContain(`/friends/join/${link.body.code}`);
    for (let i = 1; i < 20; i++) expect((await call('/friends/invite', me.token, {})).status).toBe(200);
    const over = await call<Err>('/friends/invite', me.token, { email: 'one.more@example.com' });
    expect(over.status).toBe(429);
    expect(over.body.error.code).toBe('rate_limited');
    const bad = await call<Err>('/friends/invite', me.token, { email: 'not an address' });
    expect(bad.status).toBe(400);
  });

  it('declining removes the request so a later invite starts clean; a code sent to another address is refused', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const a = await signedInUser(t, { firstName: 'Ade' });
    const b = await signedInUser(t, { firstName: 'Bea' });
    const c = await signedInUser(t, { firstName: 'Cal' });
    const inv = await call<{ code: string; status: string }>('/friends/invite', a.token, { email: b.email });
    expect(inv.body.status).toBe('requested');
    const wrong = await call<Err>('/friends/accept', c.token, { code: inv.body.code, mode: 'all' });
    expect(wrong.status).toBe(403);
    const pending = await call<{ pending: { direction: string; name: string | null }[] }>(
      '/friends',
      b.token,
      {},
    );
    expect(pending.body.pending).toEqual([expect.objectContaining({ direction: 'in', name: 'Ade Rivera' })]);
    const dec = await call('/friends/decline', b.token, { code: inv.body.code });
    expect(dec.status).toBe(200);
    const [rows] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.friendships where a in (${a.userId}::uuid, ${b.userId}::uuid) and b in (${a.userId}::uuid, ${b.userId}::uuid)`;
    expect(rows!.n).toBe(0);
    const inv2 = await call<{ code: string; status: string }>('/friends/invite', a.token, { email: b.email });
    expect(inv2.status).toBe(200);
    expect(inv2.body.status).toBe('requested');
    const acc = await call<{ friend: Friend }>('/friends/accept', b.token, {
      code: inv2.body.code,
      mode: 'none',
    });
    expect(acc.status).toBe(200);
    expect(acc.body.friend.myMode).toBe('none');
    expect(await visible(a.userId, b.userId)).toBe(false);
    expect(await visible(b.userId, a.userId)).toBe(true);
  });

  it('a second change on the same day still refreshes the projection, and a full re-score refreshes it too', async () => {
    const { call, ana } = await twoFriends();
    const queued = async () => {
      const rows = await t.db.sql<{ k: string }>`
        select message ->> 'dedupeKey' as k from pgmq.q_orbit_score
         where message ->> 'kind' = 'friend_shares_refresh' and message ->> 'userId' = ${ana.userId}`;
      return rows.map((r) => r.k);
    };
    // the accept queued one; mark it run, the way the worker records it, and take it off the queue
    const first = await queued();
    expect(first.length).toBeGreaterThan(0);
    for (const k of first)
      await t.db.sql`
        insert into orbit.job_runs (queue, user_id, kind, dedupe_key, status, finished_at)
        values ('orbit_score', ${ana.userId}::uuid, 'friend_shares_refresh', ${k}, 'ok', now())`;
    await t.db.sql`delete from pgmq.q_orbit_score where message ->> 'kind' = 'friend_shares_refresh'`;
    // the same day, Ana narrows what she shares: a refresh is queued again, not dropped as already run
    const set = await call('/friends/settings', ana.token, {
      mode: 'companies',
      companyDomains: ['stripe.com'],
    });
    expect(set.status).toBe(200);
    expect((await queued()).length).toBe(1);
    await t.db.sql`delete from pgmq.q_orbit_score where message ->> 'kind' = 'friend_shares_refresh'`;
    // a full re-score (nightly, or after a backfill) queues one for a student with a friend
    const handlers = defaultHandlers({});
    const ctx = {
      db: t.db,
      queue: { ...sqlQueue(t.db), setVt: async () => undefined },
      now: () => new Date(),
    };
    await handlers['score.user']!(
      { queue: 'orbit_score', msgId: 1, readCt: 1, kind: 'score.user', userId: ana.userId, payload: {} },
      ctx,
    );
    // plan 35 B1: the run infers the ties once, one score.ties job per tie group, the last of which queues the pages
    for (let step = 0; ; step++) {
      const [tj] = await t.db.sql<{ msg_id: number; message: { payload: Record<string, unknown> } }>`
        select msg_id, message from pgmq.q_orbit_score
         where message ->> 'kind' = 'score.ties' and message ->> 'userId' = ${ana.userId}`;
      if (!tj) break;
      expect(step).toBeLessThan(10);
      await t.db.sql`delete from pgmq.q_orbit_score where msg_id = ${tj.msg_id}`;
      await handlers['score.ties']!(
        {
          queue: 'orbit_score',
          msgId: 100 + step,
          readCt: 1,
          kind: 'score.ties',
          userId: ana.userId,
          payload: tj.message.payload,
        },
        ctx,
      );
    }
    // the rebuild runs a page of people at a time; the last page is what queues the refresh, once every score is fresh
    const pages = await t.db.sql<{ message: { payload: Record<string, unknown> } }>`
      select message from pgmq.q_orbit_score
       where message ->> 'kind' = 'score.page' and message ->> 'userId' = ${ana.userId}`;
    expect(pages.length).toBeGreaterThan(0);
    expect(await queued()).toEqual([]);
    for (const [i, p] of pages.entries())
      await handlers['score.page']!(
        {
          queue: 'orbit_score',
          msgId: 10 + i,
          readCt: 1,
          kind: 'score.page',
          userId: ana.userId,
          payload: p.message.payload,
        },
        ctx,
      );
    expect((await queued()).map((k) => k.split(':')[3])).toEqual(['score']);
  });
});

describe('one invite an address, and the email really goes (or the student is told it did not)', () => {
  const GMAIL_SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
  const RESEND = 'https://api.resend.com/emails';
  type Invite = {
    code: string;
    link: string;
    status: string;
    already?: boolean;
    via?: string;
    notSent?: string;
    invite: { id: string; emailed?: boolean };
  };
  type Pending = { pending: { id: string; email: string | null; emailed?: boolean }[] };
  const gmailOk = (c: { url: string }) =>
    c.url === GMAIL_SEND ? jsonRes(200, { id: 'gm-1', threadId: 'gt-1' }) : undefined;
  const sends = (net: ReturnType<typeof fakeNet>, url: string) => net.calls.filter((c) => c.url === url);

  it('goes from the student’s own Gmail, with the link in it, and shows as emailed', async () => {
    const net = fakeNet(gmailOk);
    const call = api(t, net, { env: {} });
    const me = await signedInUser(t, { firstName: 'Gia' });
    const r = await call<Invite>('/friends/invite', me.token, { email: 'New.Friend@Example.org' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'sent', via: 'gmail', invite: { emailed: true } });
    expect(r.body.already).toBeUndefined();
    const [sent] = sends(net, GMAIL_SEND);
    const raw = (sent!.body as { raw: string }).raw;
    const text = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    expect(text).toMatch(/^To: new\.friend@example\.org$/m);
    expect(text).toMatch(new RegExp(`^From: .*<${me.email.replace(/[.+]/g, '\\$&')}>$`, 'm'));
    expect(text).toMatch(/^Subject: Gia wants to pool networks with you on Orbit$/m);
    // two alternatives, the plain note first and Orbit's layout second, each base64 inside the message: the link is
    // in both, and the plain one says what it always said
    const mime = parseMime(raw, true);
    expect(mime.type).toBe('multipart/alternative');
    expect(mime.parts.map((p) => p.type)).toEqual(['text/plain', 'text/html']);
    const [plain, html] = mime.parts;
    expect(plain!.text).toContain(`Open this link to sign in and accept: ${r.body.link}`);
    expect(plain!.text).toContain('Nothing else crosses: not your messages, notes or contact details.');
    expect(html!.text).toContain(`href="${r.body.link}"`);
    expect(html!.text).toContain('Gia wants to pool networks with you');
    expect(html!.text).toMatch(/^<!doctype html>/);
    const [row] = await t.db.sql<{ emailed_via: string | null; emailed_at: Date | null }>`
      select emailed_via, emailed_at from orbit.friend_invites where id = ${r.body.invite.id}::uuid`;
    expect(row).toMatchObject({ emailed_via: 'gmail' });
    expect(row!.emailed_at).not.toBeNull();
    const list = await call<Pending>('/friends', me.token, {});
    expect(list.body.pending).toEqual([
      expect.objectContaining({ id: r.body.invite.id, email: 'new.friend@example.org', emailed: true }),
    ]);
  });

  it('a second tap, or the same address again later, is the same invite: one line, one email, the same link', async () => {
    const net = fakeNet(gmailOk);
    const call = api(t, net, { env: {} });
    const me = await signedInUser(t, { firstName: 'Hal' });
    const first = await call<Invite>('/friends/invite', me.token, { email: 'twice@example.org' });
    const again = await call<Invite>('/friends/invite', me.token, { email: ' Twice@Example.org ' });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({
      status: 'sent',
      already: true,
      code: first.body.code,
      link: first.body.link,
    });
    expect(again.body.invite.id).toBe(first.body.invite.id);
    expect(sends(net, GMAIL_SEND)).toHaveLength(1);
    const [n] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.friend_invites where from_user_id = ${me.userId}::uuid`;
    expect(n!.n).toBe(1);
    expect((await call<Pending>('/friends', me.token, {})).body.pending).toHaveLength(1);
  });

  it('two requests at the same moment make one invite and send one email', async () => {
    const net = fakeNet(gmailOk);
    const call = api(t, net, { env: {} });
    const me = await signedInUser(t, { firstName: 'Ida' });
    const [a, b] = await Promise.all([
      call<Invite>('/friends/invite', me.token, { email: 'race@example.org' }),
      call<Invite>('/friends/invite', me.token, { email: 'race@example.org' }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.code).toBe(b.body.code);
    expect(sends(net, GMAIL_SEND)).toHaveLength(1);
    const [n] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.friend_invites where from_user_id = ${me.userId}::uuid`;
    expect(n!.n).toBe(1);
  });

  it('the database refuses a second waiting invite to an address, whatever the code above it does', async () => {
    const me = await signedInUser(t, { firstName: 'Jo' });
    const put = (code: string) => t.db.sql`
      insert into orbit.friend_invites (from_user_id, to_email, code, status, expires_at)
      values (${me.userId}::uuid, 'only.once@example.org', ${code}, 'pending', now() + interval '14 days')`;
    await put('code-one-000000000000a');
    await expect(put('code-two-000000000000b')).rejects.toThrow();
  });

  it('Gmail cannot send it: Orbit’s own address does, and says so', async () => {
    const net = fakeNet(
      (c) => (c.url === GMAIL_SEND ? jsonRes(403, { error: { message: 'insufficient scope' } }) : undefined),
      (c) => (c.url === RESEND ? jsonRes(200, { id: 're_1' }) : undefined),
    );
    const call = api(t, net, { env: { resendKey: 'test-key-placeholder' } });
    const me = await signedInUser(t, { firstName: 'Kit' });
    const r = await call<Invite>('/friends/invite', me.token, { email: 'fallback@example.org' });
    expect(r.body).toMatchObject({ status: 'sent', via: 'orbit', invite: { emailed: true } });
    expect(sends(net, RESEND)).toHaveLength(1);
    const mail = sends(net, RESEND)[0]!.body as { to: string[]; subject: string; text: string; html: string };
    expect(mail.to).toEqual(['fallback@example.org']);
    // both parts go to Resend too: the plain note and the layout, the same link in each
    expect(mail.subject).toBe('Kit wants to pool networks with you on Orbit');
    expect(mail.text).toContain(`Open this link to sign in and accept: ${r.body.link}`);
    expect(mail.html).toContain(`href="${r.body.link}"`);
  });

  it('nothing could send it: the invite is a link to pass on, says why, and the next tap tries the email again', async () => {
    const net = fakeNet((c) => (c.url === GMAIL_SEND ? jsonRes(500, {}) : undefined));
    const call = api(t, net, { env: {} });
    const me = await signedInUser(t, { firstName: 'Lou' });
    const r = await call<Invite>('/friends/invite', me.token, { email: 'unsent@example.org' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'link', notSent: 'failed', invite: { emailed: false } });
    expect(r.body.via).toBeUndefined();
    const list = await call<Pending>('/friends', me.token, {});
    expect(list.body.pending).toEqual([
      expect.objectContaining({ email: 'unsent@example.org', emailed: false }),
    ]);
    const [why] = await t.db.sql<{ details: { why: string } }>`
      select details from orbit.audit_log where action = 'friends.invite_not_sent' and target_id = ${r.body.invite.id}`;
    expect(why!.details.why).toBe('failed');
    // Gmail is back: the same invite, emailed this time, once
    const ok = fakeNet(gmailOk);
    const call2 = api(t, ok, { env: {} });
    const r2 = await call2<Invite>('/friends/invite', me.token, { email: 'unsent@example.org' });
    expect(r2.body).toMatchObject({ status: 'sent', via: 'gmail', already: true, code: r.body.code });
    const r3 = await call2<Invite>('/friends/invite', me.token, { email: 'unsent@example.org' });
    expect(r3.body).toMatchObject({ status: 'sent', already: true });
    expect(sends(ok, GMAIL_SEND)).toHaveLength(1);
  });

  it('an invite that ran out makes way for a new one to the same address', async () => {
    const net = fakeNet(gmailOk);
    const call = api(t, net, { env: {} });
    const me = await signedInUser(t, { firstName: 'Mo' });
    const first = await call<Invite>('/friends/invite', me.token, { email: 'later@example.org' });
    await t.db
      .sql`update orbit.friend_invites set expires_at = now() - interval '1 day' where id = ${first.body.invite.id}::uuid`;
    const second = await call<Invite>('/friends/invite', me.token, { email: 'later@example.org' });
    expect(second.status).toBe(200);
    expect(second.body.code).not.toBe(first.body.code);
    expect(second.body.already).toBeUndefined();
    expect(sends(net, GMAIL_SEND)).toHaveLength(2);
    const rows = await t.db.sql<{ status: string }>`
      select status from orbit.friend_invites where from_user_id = ${me.userId}::uuid order by created_at`;
    expect(rows.map((x) => x.status)).toEqual(['expired', 'pending']);
  });
});

describe("where a friend's import stands", () => {
  const google = (phase: string, status = 'active') => ({
    provider: 'google',
    status,
    sync_state: { gmail: { backfill: { phase } } },
  });
  it('only the slow walk through old mail is a tail, not a running import', () => {
    expect(importStage([google('recent')])).toBe('running');
    expect(importStage([google('deep')])).toBe('tail');
    expect(importStage([google('deep', 'revoked')])).toBe('none');
    expect(importStage([google('complete')])).toBe('none');
    // a LinkedIn first pass mid-way is running, whatever Gmail is doing
    expect(
      importStage([
        google('deep'),
        { provider: 'linkedin', status: 'active', sync_state: { linkedin: { stage: 'chats' } } },
      ]),
    ).toBe('running');
  });
  it('a tail with people to search is ready; with nobody yet it is still syncing', () => {
    expect(networkState('all', 312, 'tail')).toBe('ready');
    expect(networkState('all', 0, 'tail')).toBe('syncing');
    expect(networkState('all', 312, 'running')).toBe('syncing');
    expect(networkState('none', 312, 'running')).toBe('not_sharing');
    expect(networkState('all', 0, 'none')).toBe('empty');
  });
});
