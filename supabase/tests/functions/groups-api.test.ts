import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  hasActiveFriend,
  refreshFriendShares,
  sharingFriends,
} from '../../functions/_shared/friends/shares.ts';
import { defaultHandlers } from '../../functions/orbit-worker/worker.ts';
import { addPerson, api, fakeNet, jsonRes, signedInUser, UNIPILE } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

/**
 * School groups over the API: what proves a student is at the school, what joining lets the members read (the same
 * projection a friend reads, through the same guard), the route and the ask through a classmate, and how all of it
 * ends when one of them leaves.
 */

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

type Err = { error: { code: string; message: string } };
type Group = {
  slug: string;
  name: string;
  short: string;
  joined: boolean;
  verifiedBy?: string;
  members: number;
  people: number;
  connections: number;
  faces: { userId: string; name: string }[];
  proof: string;
  yours: boolean;
};
type Member = { userId: string; name: string; shares: number; isFriend: boolean };
type Found = {
  paths: {
    firstHopId: string;
    reasonText: string;
    p: number;
    hops: { p: number; via?: { kind: string; userId: string; name: string; group?: string } }[];
  }[];
};

let n = 0;
/** A signed-in student whose account address is at the school: the proof a join rests on first. */
async function student(firstName: string, domain = 'stanford.edu') {
  const u = await signedInUser(t, { firstName });
  const email = `${firstName.toLowerCase()}${++n}@${domain}`;
  await t.db.sql`update orbit.users set email = ${email} where id = ${u.userId}::uuid`;
  return { ...u, email };
}

async function visible(viewer: string, owner: string): Promise<boolean> {
  const [r] = await t.db.sql<{
    v: boolean;
  }>`select orbit.friend_visible(${viewer}::uuid, ${owner}::uuid) as v`;
  return r!.v;
}

const groupOf = (groups: Group[], slug: string) => groups.find((g) => g.slug === slug)!;

/** A LinkedIn account on Orbit, and the student's own profile as the fake Unipile answers it. */
async function withLinkedIn(userId: string, account: string, memberId: string) {
  await t.db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
    values (${userId}::uuid, 'linkedin', ${account}, 'active')`;
  const own = await t.db.sql`
    update orbit.people set linkedin_member_id = ${memberId} where user_id = ${userId}::uuid and is_self returning id`;
  if (!own.length)
    await t.db.sql`
      insert into orbit.people (user_id, display_name, name_norm, is_self, linkedin_member_id, sources)
      values (${userId}::uuid, 'Me', 'me', true, ${memberId}, ${['test']}::text[])`;
}

const profileCalls = (net: ReturnType<typeof fakeNet>, memberId: string) =>
  net.count((c) => c.url.startsWith(`${UNIPILE}/api/v1/users/${memberId}`));

/** Ana and Maya, both in the Stanford group and not friends; Ana knows Dan at Stripe. */
async function twoClassmates() {
  const call = api(t, fakeNet(), { env: {} });
  const maya = await student('Maya');
  const ana = await student('Ana');
  const dan = await addPerson(t, ana.userId, {
    name: 'Dan Lee',
    title: 'Staff Engineer',
    org: 'Stripe',
    linkedinUrl: `https://www.linkedin.com/in/dan-lee-${n}`,
    email: `dan${n}@stripe.com`,
    score: 85,
  });
  await t.db
    .sql`insert into orbit.tie_labels (user_id, person_id, closeness) values (${ana.userId}::uuid, ${dan}::uuid, 5)`;
  for (const u of [maya, ana]) {
    const r = await call<{ group: Group }>('/friends/groups/join', u.token, { slug: 'stanford' });
    expect(r.status).toBe(200);
    expect(r.body.group.joined).toBe(true);
  }
  await refreshFriendShares(t.db, ana.userId, new Date());
  await refreshFriendShares(t.db, maya.userId, new Date());
  return { call, maya, ana, dan };
}

describe('school groups over orbit-api', () => {
  it('counts the different people a group knows: someone two members know is one, and the student’s own count too', async () => {
    const { call, maya, ana } = await twoClassmates();
    const seen = async (token: string) =>
      groupOf((await call<{ groups: Group[] }>('/friends/groups', token, {})).body.groups, 'stanford');
    const outsider = await signedInUser(t, { firstName: 'Ola' });
    const before = await seen(outsider.token);
    const shared = `https://www.linkedin.com/in/shared-${n}`;
    for (const [i, u] of [maya, ana].entries())
      await addPerson(t, u.userId, {
        name: 'Kim Both',
        title: 'Analyst',
        org: 'Figma',
        linkedinUrl: shared,
        score: 60 + i,
      });
    await addPerson(t, maya.userId, {
      name: 'Only Maya',
      title: 'Analyst',
      org: 'Figma',
      linkedinUrl: `https://www.linkedin.com/in/only-maya-${n}`,
      score: 60,
    });
    for (const u of [maya, ana]) await refreshFriendShares(t.db, u.userId, new Date());
    const after = await seen(outsider.token);
    expect(after.connections - before.connections).toBe(2);
    expect(after.people - before.people).toBe(3);
    // the same number whoever looks, a member included
    expect((await seen(maya.token)).connections).toBe(after.connections);
  });

  it('lists Berkeley and Stanford, the student’s own school first, and shows faces only there', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const member = await student('Tess');
    await call('/friends/groups/join', member.token, { slug: 'stanford' });
    // signedInUser puts Stanford in Settings; the address is not at a school
    const me = await signedInUser(t, { firstName: 'Noor' });
    const r = await call<{ groups: Group[] }>('/friends/groups', me.token, {});
    expect(r.status).toBe(200);
    expect(r.body.groups.map((g) => g.slug)).toEqual(['stanford', 'hustlers', 'berkeley']);
    const stanford = groupOf(r.body.groups, 'stanford');
    expect(stanford).toMatchObject({ name: 'Stanford', joined: false, yours: true, proof: 'none' });
    expect(stanford.members).toBeGreaterThanOrEqual(1);
    expect(stanford.faces.map((f) => f.userId)).toContain(member.userId);
    // another school's members are a number, never faces
    const outsider = await student('Bea', 'berkeley.edu');
    const theirs = await call<{ groups: Group[] }>('/friends/groups', outsider.token, {});
    expect(theirs.body.groups.map((g) => g.slug)).toEqual(['berkeley', 'stanford', 'hustlers']);
    await t.db.sql`update orbit.users set school = 'UC Berkeley' where id = ${outsider.userId}::uuid`;
    const again = await call<{ groups: Group[] }>('/friends/groups', outsider.token, {});
    const other = groupOf(again.body.groups, 'stanford');
    expect(other.yours).toBe(false);
    expect(other.faces).toEqual([]);
    expect(other.members).toBeGreaterThanOrEqual(1);
    expect(groupOf(again.body.groups, 'berkeley')).toMatchObject({ yours: true, proof: 'email' });
    // an unknown group is refused, not made
    const bad = await call<Err>('/friends/groups/join', me.token, { slug: 'mit' });
    expect(bad.status).toBe(400);
  });

  it('Hustlers University is open to anyone: no school address and no LinkedIn, Join is enough', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const plain = await signedInUser(t, { firstName: 'Omar' });
    const before = groupOf(
      (await call<{ groups: Group[] }>('/friends/groups', plain.token, {})).body.groups,
      'hustlers',
    );
    expect(before).toMatchObject({
      name: 'Hustlers University',
      open: true,
      proof: 'open',
      yours: true,
      joined: false,
    });
    // a school group still wants its proof
    expect((await call<Err>('/friends/groups/join', plain.token, { slug: 'berkeley' })).status).toBe(403);
    const joined = await call<{ group: Group }>('/friends/groups/join', plain.token, { slug: 'hustlers' });
    expect(joined.status).toBe(200);
    expect(joined.body.group).toMatchObject({ joined: true, verifiedBy: 'open' });
    const [row] = await t.db.sql<{ verified_by: string }>`
      select verified_by from orbit.group_members where group_slug = 'hustlers' and user_id = ${plain.userId}::uuid`;
    expect(row?.verified_by).toBe('open');
    // a second member sees the first one's face, as in any group they are in
    const other = await signedInUser(t, { firstName: 'Lina' });
    await call('/friends/groups/join', other.token, { slug: 'hustlers' });
    const seen = groupOf(
      (await call<{ groups: Group[] }>('/friends/groups', other.token, {})).body.groups,
      'hustlers',
    );
    expect(seen.faces.map((f) => f.userId)).toContain(plain.userId);
    // a group open to anyone never hands out a member's address, only their own to themselves
    const list = await call<{ members: Member[]; self?: Member }>('/friends/groups/members', other.token, {
      slug: 'hustlers',
    });
    expect(list.body.members.map((m) => m.userId)).toContain(plain.userId);
    expect(JSON.stringify(list.body.members)).not.toContain('@');
    expect((list.body.self as Member & { email?: string }).email).toContain('@');
    // no LinkedIn known: no link; a connected account's own member id opens their profile, for themselves and others
    const row1 = list.body.members.find((m) => m.userId === plain.userId) as Member & {
      linkedinUrl?: string;
    };
    expect(row1.linkedinUrl).toBeUndefined();
    for (const [u, id] of [
      [plain, 'ACoAAomar'],
      [other, 'ACoAAlina'],
    ] as const)
      await t.db
        .sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, status, sync_state)
        values (${u.userId}::uuid, 'linkedin', ${`acc-${id}`}, 'active',
                ${JSON.stringify({ linkedin: { selfMemberId: id } })}::text::jsonb)`;
    const linked = await call<{ members: Member[]; self?: Member }>('/friends/groups/members', other.token, {
      slug: 'hustlers',
    });
    expect(linked.body.members.find((m) => m.userId === plain.userId)).toMatchObject({
      linkedinUrl: 'https://www.linkedin.com/in/ACoAAomar',
    });
    expect(linked.body.self).toMatchObject({ linkedinUrl: 'https://www.linkedin.com/in/ACoAAlina' });
    expect((await call('/friends/groups/leave', plain.token, { slug: 'hustlers' })).status).toBe(200);
  });

  it('a school address on the account is proof; without one and without LinkedIn the join is refused in plain words', async () => {
    const net = fakeNet();
    const call = api(t, net);
    const plain = await signedInUser(t, { firstName: 'Omar' });
    const refused = await call<Err>('/friends/groups/join', plain.token, { slug: 'stanford' });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('needs_proof');
    expect(refused.body.error.message).toContain('stanford.edu');
    expect(refused.body.error.message).not.toMatch(/[—–!]/);
    // a connected Google account at the school counts, whatever the sign-in address is
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, email, status)
      values (${plain.userId}::uuid, 'google', 'omar@cs.stanford.edu', 'active')`;
    const joined = await call<{ group: Group }>('/friends/groups/join', plain.token, { slug: 'stanford' });
    expect(joined.status).toBe(200);
    expect(joined.body.group).toMatchObject({ joined: true, verifiedBy: 'email', proof: 'email' });
    // that address proves Stanford, not Berkeley
    const other = await call<Err>('/friends/groups/join', plain.token, { slug: 'berkeley' });
    expect(other.status).toBe(403);
    // a look-alike domain proves nothing
    const fake = await student('Faye', 'notstanford.edu');
    expect((await call<Err>('/friends/groups/join', fake.token, { slug: 'stanford' })).status).toBe(403);
    // joining twice is the same answer, one row
    const twice = await call<{ group: Group }>('/friends/groups/join', plain.token, { slug: 'stanford' });
    expect(twice.status).toBe(200);
    const rows = await t.db.sql`select 1 from orbit.group_members where user_id = ${plain.userId}::uuid`;
    expect(rows).toHaveLength(1);
    // no LinkedIn was asked for any of this
    expect(net.count((c) => c.url.startsWith(UNIPILE))).toBe(0);
    const [audit] = await t.db.sql<{ details: { by: string } }>`
      select details from orbit.audit_log where user_id = ${plain.userId}::uuid and action = 'groups.join'`;
    expect(audit!.details.by).toBe('email');
  });

  it('LinkedIn education is not proof: a school on LinkedIn alone does not get a student in', async () => {
    const net = fakeNet((c) =>
      c.url.startsWith(`${UNIPILE}/api/v1/users/li-yes`)
        ? jsonRes(200, {
            provider_id: 'li-yes',
            education: [{ school: 'Stanford University', degree: 'BS' }],
          })
        : undefined,
    );
    const call = api(t, net);
    const u = await signedInUser(t, { firstName: 'Lena' });
    await withLinkedIn(u.userId, 'acc-yes', 'li-yes');
    const before = await call<{ groups: Group[] }>('/friends/groups', u.token, {});
    expect(groupOf(before.body.groups, 'stanford').proof).toBe('none');
    const r = await call<Err>('/friends/groups/join', u.token, { slug: 'stanford' });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('needs_proof');
    expect(r.body.error.message).toContain('Google');
    const rows = await t.db.sql`select 1 from orbit.group_members where user_id = ${u.userId}::uuid`;
    expect(rows).toHaveLength(0);
    // LinkedIn is never read for this, on the list or on the join
    expect(net.count((c) => c.url.startsWith(UNIPILE))).toBe(0);
    // no group card ever offers a LinkedIn proof
    for (const g of before.body.groups) expect(['email', 'none', 'open']).toContain(g.proof);
  });

  it('the group list carries the student’s standing: 1000 to start, no reach, nothing helped', async () => {
    const call = api(
      t,
      fakeNet(() => undefined),
    );
    const u = await signedInUser(t, { firstName: 'Sol' });
    const r = await call<{ standing: { elo: number; level: string; reach: number; helped: number } }>(
      '/friends/groups',
      u.token,
      {},
    );
    expect(r.status).toBe(200);
    expect(r.body.standing).toEqual({ elo: 1000, level: 'Member', reach: 0, helped: 0 });
  });

  it('members read each other’s people the way friends do, and nobody outside the group does', async () => {
    const { call, maya, ana, dan } = await twoClassmates();
    const outsider = await student('Otto', 'berkeley.edu');
    await call('/friends/groups/join', outsider.token, { slug: 'berkeley' });
    expect(await visible(maya.userId, ana.userId)).toBe(true);
    expect(await visible(ana.userId, maya.userId)).toBe(true);
    expect(await visible(outsider.userId, ana.userId)).toBe(false);
    expect(await visible(ana.userId, outsider.userId)).toBe(false);
    expect(await visible(ana.userId, ana.userId)).toBe(false);
    const mine = await sharingFriends(t.db, maya.userId);
    const viaGroup = mine.find((f) => f.userId === ana.userId)!;
    expect(viaGroup).toMatchObject({
      friendshipId: null,
      mode: 'all',
      group: { slug: 'stanford', short: 'Stanford' },
    });
    expect((await sharingFriends(t.db, outsider.userId)).map((f) => f.userId)).not.toContain(ana.userId);
    // the same rows a friend reads, with the same fields: never an address
    const shares = await call<{ shares: Record<string, unknown>[]; total: number }>(
      '/friends/shares',
      maya.token,
      { friendUserId: ana.userId },
    );
    expect(shares.status).toBe(200);
    expect(shares.body.shares.map((s) => s.personId)).toEqual([dan]);
    expect(JSON.stringify(shares.body)).not.toMatch(/stripe\.com"|@/);
    const no = await call<Err>('/friends/shares', outsider.token, { friendUserId: ana.userId });
    expect(no.status).toBe(403);
    // a classmate is not a friend: the friends list stays as it was
    const friends = await call<{ friends: unknown[] }>('/friends', maya.token, {});
    expect(friends.body.friends).toEqual([]);
    // the group says how many people it opens up, not counting the student's own
    const list = await call<{ groups: Group[] }>('/friends/groups', maya.token, {});
    const stanford = groupOf(list.body.groups, 'stanford');
    expect(stanford.joined).toBe(true);
    expect(stanford.people).toBeGreaterThanOrEqual(1);
    expect(stanford.faces.map((f) => f.userId)).toContain(ana.userId);
    expect(stanford.faces.map((f) => f.userId)).not.toContain(maya.userId);
  });

  it('the member list is for members', async () => {
    const { call, maya, ana } = await twoClassmates();
    const outsider = await student('Olga', 'berkeley.edu');
    const no = await call<Err>('/friends/groups/members', outsider.token, { slug: 'stanford' });
    expect(no.status).toBe(403);
    expect(no.body.error.code).toBe('not_a_member');
    const r = await call<{ members: Member[]; total: number }>('/friends/groups/members', maya.token, {
      slug: 'stanford',
    });
    expect(r.status).toBe(200);
    const row = r.body.members.find((m) => m.userId === ana.userId)!;
    expect(row).toMatchObject({ name: 'Ana Rivera', shares: 1, isFriend: false });
    // a row carries how big their network is and, in a school's group, the address that reaches them
    expect(typeof (row as Member & { network?: number }).network).toBe('number');
    expect((row as Member & { email?: string }).email).toMatch(/@stanford\.edu$/);
    expect(r.body.members.map((m) => m.userId)).not.toContain(maya.userId);
    // the student's own row comes apart from the others, first on the page
    expect((r.body as { self?: Member }).self?.userId).toBe(maya.userId);
    expect(r.body.total).toBe(r.body.members.length);
    // whoever shares the most comes first
    expect(r.body.members.map((m) => m.shares)).toEqual(
      [...r.body.members.map((m) => m.shares)].sort((a, b) => b - a),
    );
  });

  it('/paths/find offers the classmate’s route, named for the group and ranked under a friend’s', async () => {
    const { call, maya, ana, dan } = await twoClassmates();
    const [share] = await t.db.sql<{ linkedin_slug: string }>`
      select linkedin_slug from orbit.friend_shares where owner_user_id = ${ana.userId}::uuid and person_id = ${dan}::uuid`;
    const myDan = await addPerson(t, maya.userId, {
      name: 'Dan Lee',
      org: 'Stripe',
      linkedinUrl: `https://www.linkedin.com/in/${share!.linkedin_slug}`,
    });
    const r = await call<Found>('/paths/find', maya.token, { target: { personId: myDan } });
    expect(r.status).toBe(200);
    const viaAna = r.body.paths.find((p) => p.firstHopId === `friend:${ana.userId}`)!;
    expect(viaAna).toBeDefined();
    expect(viaAna.reasonText).toBe('Ana (Stanford) is close to Dan at Stripe.');
    expect(viaAna.hops[0]!.via).toEqual({
      kind: 'friend',
      userId: ana.userId,
      name: 'Ana Rivera',
      group: 'Stanford',
    });
    // a classmate the student may never have met is a weaker first hop than a friend
    expect(viaAna.hops[0]!.p).toBeCloseTo(0.6);
    const routes = await call<{ routes: { via: { userId: string; group?: string } }[] }>(
      '/friends/routes',
      maya.token,
      { target: { personId: myDan } },
    );
    expect(routes.status).toBe(200);
    expect(JSON.stringify(routes.body)).toContain(ana.userId);
  });

  it('a friend who is also a classmate stays a friend in every sentence, and shares everyone as a member', async () => {
    const { call, maya, ana, dan } = await twoClassmates();
    const inv = await call<{ code: string }>('/friends/invite', maya.token, { email: ana.email });
    expect(inv.status).toBe(200);
    // Ana accepts but shares nothing as a friend: the group she joined still shares everyone with its members
    const acc = await call('/friends/accept', ana.token, { code: inv.body.code, mode: 'none' });
    expect(acc.status).toBe(200);
    const f = (await sharingFriends(t.db, maya.userId)).find((x) => x.userId === ana.userId)!;
    expect(f.friendshipId).toBeTruthy();
    expect(f.mode).toBe('all');
    expect(f.group?.slug).toBe('stanford');
    const friends = await call<{ friends: { userId: string; shares: number; network?: string }[] }>(
      '/friends',
      maya.token,
      {},
    );
    expect(friends.body.friends).toHaveLength(1);
    expect(friends.body.friends[0]!.shares).toBe(1);
    const [share] = await t.db.sql<{ linkedin_slug: string }>`
      select linkedin_slug from orbit.friend_shares where owner_user_id = ${ana.userId}::uuid and person_id = ${dan}::uuid`;
    const myDan = await addPerson(t, maya.userId, {
      name: 'Dan Lee',
      linkedinUrl: `https://www.linkedin.com/in/${share!.linkedin_slug}`,
    });
    const r = await call<Found>('/paths/find', maya.token, { target: { personId: myDan } });
    const viaAna = r.body.paths.find((p) => p.firstHopId === `friend:${ana.userId}`)!;
    expect(viaAna.reasonText).toBe('Ana (friend) is close to Dan at Stripe.');
    expect(viaAna.hops[0]!.via).toEqual({ kind: 'friend', userId: ana.userId, name: 'Ana Rivera' });
    expect(viaAna.hops[0]!.p).toBeCloseTo(0.9);
    // an ask of her runs through the friendship
    const asked = await call<{ ask: { friendshipId: string; group?: string } }>('/friends/asks', maya.token, {
      friendUserId: ana.userId,
      targetPersonId: dan,
      note: 'Would love fifteen minutes on payments infra.',
    });
    expect(asked.status).toBe(200);
    expect(asked.body.ask.friendshipId).toBeTruthy();
    expect(asked.body.ask.group).toBeUndefined();
  });

  it('an intro asked of a classmate names the group, is rationed, and the forward works as a friend’s does', async () => {
    const { call, maya, ana, dan } = await twoClassmates();
    const more: string[] = [];
    for (const name of ['Eve Park', 'Finn Cole', 'Gus Hale'])
      more.push(
        await addPerson(t, ana.userId, {
          name,
          org: 'Figma',
          score: 60,
          linkedinUrl: `https://www.linkedin.com/in/${name.toLowerCase().replace(' ', '-')}-${n}`,
        }),
      );
    await refreshFriendShares(t.db, ana.userId, new Date());
    const asked = await call<{
      ask: { id: string; friendshipId: string; group?: string; status: string; targetName: string };
    }>('/friends/asks', maya.token, {
      friendUserId: ana.userId,
      targetPersonId: dan,
      note: 'Junior at Stanford on payments infra; fifteen minutes on how the team decides what to automate.',
    });
    expect(asked.status).toBe(200);
    expect(asked.body.ask).toMatchObject({
      friendshipId: '',
      group: 'Stanford',
      status: 'asked',
      targetName: 'Dan Lee',
    });
    const [row] = await t.db.sql<{ friendship_id: string | null; group_slug: string | null }>`
      select friendship_id, group_slug from orbit.friend_intro_asks where id = ${asked.body.ask.id}::uuid`;
    expect(row).toEqual({ friendship_id: null, group_slug: 'stanford' });
    // Ana sees who asks and through what
    const lists = await call<{ received: { id: string; askerName: string; group?: string }[] }>(
      '/friends/asks',
      ana.token,
      {},
    );
    expect(lists.body.received[0]).toMatchObject({ askerName: 'Maya Rivera', group: 'Stanford' });
    // three asks of one classmate a day, then a plain no
    for (const id of more.slice(0, 2))
      expect(
        (
          await call('/friends/asks', maya.token, {
            friendUserId: ana.userId,
            targetPersonId: id,
            note: 'hi',
          })
        ).status,
      ).toBe(200);
    const over = await call<Err>('/friends/asks', maya.token, {
      friendUserId: ana.userId,
      targetPersonId: more[2],
      note: 'hi',
    });
    expect(over.status).toBe(429);
    expect(over.body.error.message).toContain('3 times today');
    // the forward is a draft to Ana's own contact with Maya in cc, never sent on its own
    const fwd = await call<{
      ask: { status: string };
      draft: { kind: string; status: string; body: string };
    }>(`/friends/asks/${asked.body.ask.id}/respond`, ana.token, { action: 'forward' });
    expect(fwd.status).toBe(200);
    expect(fwd.body.ask.status).toBe('forwarded');
    expect(fwd.body.draft).toMatchObject({ kind: 'forward_intro', status: 'draft' });
    expect(fwd.body.draft.body).toMatch(
      /I'd like to introduce you to Maya Rivera\b.*, who asked me for an intro/,
    );
  });

  it('leaving ends it both ways at once, ends the asks still waiting through the group, and can be undone', async () => {
    const { call, maya, ana, dan } = await twoClassmates();
    const asked = await call<{ ask: { id: string } }>('/friends/asks', maya.token, {
      friendUserId: ana.userId,
      targetPersonId: dan,
      note: 'hi',
    });
    expect(asked.status).toBe(200);
    const left = await call<{ group: Group }>('/friends/groups/leave', ana.token, { slug: 'stanford' });
    expect(left.status).toBe(200);
    expect(left.body.group.joined).toBe(false);
    expect(await visible(maya.userId, ana.userId)).toBe(false);
    expect(await visible(ana.userId, maya.userId)).toBe(false);
    expect((await sharingFriends(t.db, maya.userId)).map((f) => f.userId)).not.toContain(ana.userId);
    expect((await call<Err>('/friends/shares', maya.token, { friendUserId: ana.userId })).status).toBe(403);
    const [a] = await t.db.sql<{ status: string }>`
      select status from orbit.friend_intro_asks where id = ${asked.body.ask.id}::uuid`;
    expect(a!.status).toBe('expired');
    expect(
      (await call<Err>('/friends/groups/members', ana.token, { slug: 'stanford' })).body.error.code,
    ).toBe('not_a_member');
    // leaving twice, or a group never joined, is a quiet no-op
    expect((await call('/friends/groups/leave', ana.token, { slug: 'stanford' })).status).toBe(200);
    expect((await call('/friends/groups/leave', ana.token, { slug: 'berkeley' })).status).toBe(200);
    const audits = await t.db.sql`
      select 1 from orbit.audit_log where user_id = ${ana.userId}::uuid and action = 'groups.leave'`;
    expect(audits).toHaveLength(1);
    // back in: the proof is checked again and the members see each other again
    const back = await call<{ group: Group }>('/friends/groups/join', ana.token, { slug: 'stanford' });
    expect(back.body.group.joined).toBe(true);
    expect(await visible(maya.userId, ana.userId)).toBe(true);
  });

  it('two students with a block between them never read each other through a group', async () => {
    const { call, maya, ana } = await twoClassmates();
    const [lo, hi] = maya.userId < ana.userId ? [maya.userId, ana.userId] : [ana.userId, maya.userId];
    await t.db.sql`insert into orbit.friendships (a, b, status, requested_by)
      values (${lo}::uuid, ${hi}::uuid, 'blocked', ${ana.userId}::uuid)`;
    expect(await visible(maya.userId, ana.userId)).toBe(false);
    expect(await visible(ana.userId, maya.userId)).toBe(false);
    expect((await sharingFriends(t.db, maya.userId)).map((f) => f.userId)).not.toContain(ana.userId);
    const r = await call<{ members: Member[] }>('/friends/groups/members', maya.token, { slug: 'stanford' });
    expect(r.body.members.map((m) => m.userId)).not.toContain(ana.userId);
    const list = await call<{ groups: Group[] }>('/friends/groups', maya.token, {});
    expect(groupOf(list.body.groups, 'stanford').faces.map((f) => f.userId)).not.toContain(ana.userId);
  });

  it('a member with no friends still has their people kept up to date, and a deleted account leaves the group', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const solo = await student('Sol');
    const person = await addPerson(t, solo.userId, {
      name: 'Kim Vale',
      org: 'Linear',
      score: 70,
      linkedinUrl: 'https://www.linkedin.com/in/kim-vale-linear',
    });
    expect(await hasActiveFriend(t.db, solo.userId)).toBe(false);
    await t.db.sql`delete from pgmq.q_orbit_score where message ->> 'userId' = ${solo.userId}`;
    await call('/friends/groups/join', solo.token, { slug: 'stanford' });
    expect(await hasActiveFriend(t.db, solo.userId)).toBe(true);
    // the join queued the build of what the members will read
    const queued = await t.db.sql<{ k: string }>`
      select message ->> 'dedupeKey' as k from pgmq.q_orbit_score
       where message ->> 'kind' = 'friend_shares_refresh' and message ->> 'userId' = ${solo.userId}`;
    expect(queued).toHaveLength(1);
    expect(queued[0]!.k).toContain('group:stanford');
    await defaultHandlers({}).friend_shares_refresh!(
      {
        queue: 'orbit_score',
        msgId: 1,
        readCt: 1,
        kind: 'friend_shares_refresh',
        userId: solo.userId,
        payload: {},
      },
      { db: t.db, queue: null as never, now: () => new Date() },
    );
    const built = await t.db.sql<{ person_id: string }>`
      select person_id from orbit.friend_shares where owner_user_id = ${solo.userId}::uuid`;
    expect(built.map((r) => r.person_id)).toEqual([person]);
    // nightly: someone they know changed, so the member is queued like a student with a friend
    await t.db.sql`delete from pgmq.q_orbit_score where message ->> 'userId' = ${solo.userId}`;
    await t.db.sql`update orbit.people set title = 'Designer', updated_at = now() + interval '1 minute'
                    where id = ${person}::uuid`;
    await t.db.sql`select orbit.enqueue_friend_refresh()`;
    const nightly = await t.db.sql`
      select 1 from pgmq.q_orbit_score
       where message ->> 'kind' = 'friend_shares_refresh' and message ->> 'userId' = ${solo.userId}`;
    expect(nightly).toHaveLength(1);
    // the account goes: so does the membership
    await t.db.sql`select orbit.delete_user(${solo.userId}::uuid)`;
    const rows = await t.db.sql`select 1 from orbit.group_members where user_id = ${solo.userId}::uuid`;
    expect(rows).toHaveLength(0);
  });
});
