import type { User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { forgetReads, setOrbitApiBaseForTests } from '../integrations/orbitApi';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { ANA_USER_ID, type FakeOrbitApi, withFriend, withSchoolGroup } from '../test/fakeOrbitApi';
import { createLocalUser } from './account';
import {
  acceptFriend,
  askFriendForIntro,
  askNotSentWhy,
  askSaid,
  endFriendship,
  FRIENDS_EMPTY,
  FRIENDS_NEEDS_ACCOUNT,
  friendRouteOf,
  friendRoutes,
  friendShares,
  friendsAvailable,
  groupMembers,
  inviteFriend,
  inviteLink,
  joinGroup,
  leaveGroup,
  listAsks,
  listFriends,
  listGroups,
  markPrivate,
  markSharedPrivate,
  previewShares,
  requestFriend,
  resetFriendRoutesForTests,
  respondToAsk,
  sendAskOnLinkedIn,
  setShareMode,
  throughFriendsLine,
} from './friends';
import { cachedPath, clearPathCacheForTests, findPathsOnServer, recentPaths } from './paths';
import { flushQueue, pushOutbox } from './serverSync';

const DASH_OR_BANG = /[—–!]/;

describe('friends in local mode', () => {
  let user: User;
  beforeEach(async () => {
    await wipeDatabase();
    setOrbitApiBaseForTests(null);
    user = await createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex' });
  });
  afterEach(async () => {
    // nothing may still be on its way to Dexie when the next test wipes it
    await flushQueue().catch(() => undefined);
    setOrbitApiBaseForTests(undefined);
  });

  it('is an account feature: every call says so, and the words carry no dash or exclamation mark', async () => {
    expect(friendsAvailable(user)).toBe(false);
    const r = await listFriends(user);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe('needs_account');
      expect(r.message).toMatch(/needs an Orbit account/);
    }
    expect((await inviteFriend(user, 'noah@cornell.edu')).ok).toBe(false);
    expect(await friendRoutes(user, { company: 'Stripe' })).toEqual([]);
    expect(FRIENDS_EMPTY).toMatch(/^Friends show each other who they know\./);
    expect(FRIENDS_NEEDS_ACCOUNT).toMatch(/share people with a friend/);
    for (const s of [FRIENDS_EMPTY, FRIENDS_NEEDS_ACCOUNT]) expect(s).not.toMatch(/pool/i);
    for (const s of [FRIENDS_EMPTY, FRIENDS_NEEDS_ACCOUNT]) expect(s).not.toMatch(DASH_OR_BANG);
  });

  it('marking a person private is kept locally and queued for the server', async () => {
    await db.people.put({
      id: 'p1',
      userId: user.id,
      displayName: 'Lena Novak',
      firstName: 'Lena',
      lastName: 'Novak',
      nameNormalized: 'lena novak',
      emails: [],
      relationshipType: 'unknown',
      strength: 0.5,
      sources: ['manual'],
      isHuman: true,
      tags: [],
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    } as never);
    expect(await markPrivate('p1', true)).toBe(true);
    expect((await db.people.get('p1'))?.private).toBe(true);
    expect(await markPrivate('p1', false)).toBe(true);
    // kept as false, never removed: a flag that is only deleted is never sent, and the server keeps them hidden
    expect((await db.people.get('p1'))?.private).toBe(false);
    expect(await markPrivate('nobody', true)).toBe(false);
  });
});

describe('friends against the fake orbit-api', () => {
  let api: FakeOrbitApi;
  let user: User;
  beforeEach(async () => {
    await wipeDatabase();
    clearPathCacheForTests();
    resetFriendRoutesForTests();
    ({ api, user } = await signInToFakeApi());
    await db.people.bulkPut([
      {
        id: 'p_maya_chen',
        userId: user.id,
        displayName: 'Maya Chen',
        firstName: 'Maya',
        lastName: 'Chen',
        nameNormalized: 'maya chen',
        currentTitle: 'Software Engineer',
        currentOrganizationRaw: 'Stripe',
        emails: [],
        relationshipType: 'unknown',
        strength: 0.4,
        sources: ['manual'],
        isHuman: true,
        tags: [],
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
      {
        id: 'p_lena_novak',
        userId: user.id,
        displayName: 'Lena Novak',
        firstName: 'Lena',
        lastName: 'Novak',
        nameNormalized: 'lena novak',
        currentTitle: 'Engineering Manager',
        currentOrganizationRaw: 'Ramp',
        emails: [],
        relationshipType: 'unknown',
        strength: 0.6,
        sources: ['manual'],
        isHuman: true,
        tags: [],
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
    ] as never[]);
    withFriend(
      api,
      { id: user.id, firstName: 'Maya' },
      (await db.people.where('userId').equals(user.id).toArray()).map((p) => ({
        id: p.id,
        displayName: p.displayName,
        currentTitle: p.currentTitle,
        currentOrganizationRaw: p.currentOrganizationRaw,
      })),
    );
  });
  afterEach(async () => {
    // the people written above in account mode queued outbox writes: let them land before the next test wipes Dexie
    await flushQueue().catch(() => undefined);
    await leaveFakeApi();
  });

  it('lists Ana with her counts and keeps the list in Dexie for the tab', async () => {
    const r = await listFriends(user);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.friends).toHaveLength(1);
    const ana = r.value.friends[0]!;
    expect(ana.name).toBe('Ana Okafor');
    expect(ana.shares).toBe(120);
    expect(ana.atTargets).toBe(6);
    expect(ana.knowsAt.find((k) => k.company === 'Stripe')?.count).toBe(2);
    const rows = await db.friends.where('ownerId').equals(user.id).toArray();
    expect(rows.map((f) => f.userId)).toEqual([ANA_USER_ID]);
  });

  it("each friend carries where their network stands, and Dexie keeps it for the side column's line", async () => {
    const stands = async () => {
      // a later read: the same one asked twice within a few seconds is one request (callApi)
      forgetReads();
      const r = await listFriends(user);
      return r.ok ? r.value.friends[0]!.network : undefined;
    };
    expect(await stands()).toBe('ready');
    expect((await db.friends.get('fr_ana'))?.network).toBe('ready');
    const ana = api.state.friends[0]!;
    // an import of hers is still running: more people are on their way
    ana.syncing = true;
    expect(await stands()).toBe('syncing');
    ana.syncing = false;
    // she shares, and nobody is visible yet
    const people = ana.people;
    ana.people = [];
    expect(await stands()).toBe('empty');
    ana.people = people;
    // sharing turned off is all that is said, whatever else is going on
    ana.theirMode = 'none';
    ana.syncing = true;
    expect(await stands()).toBe('not_sharing');
    expect((await db.friends.get('fr_ana'))?.network).toBe('not_sharing');
  });

  it('a request sent waits under pending with their name and photo until they answer', async () => {
    const marcus = api.state.friendFinder.onOrbit.find((x) => x.userId === 'u_marcus')!;
    marcus.avatarUrl = 'https://example.com/marcus.jpg';
    expect((await requestFriend(user, 'u_marcus')).ok).toBe(true);
    expect((await inviteFriend(user, 'noah.patel@cornell.edu')).ok).toBe(true);
    const r = await listFriends(user);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.pending.map((p) => [p.direction, p.name, p.email])).toEqual([
      ['out', null, 'noah.patel@cornell.edu'],
      ['out', 'Marcus Wei', null],
    ]);
    const sent = r.value.pending.find((p) => p.name === 'Marcus Wei')!;
    expect(sent.avatarUrl).toBe('https://example.com/marcus.jpg');
    expect(sent.linkedinUrl).toBe('https://www.linkedin.com/in/marcus-wei');
    // never their address
    expect(JSON.stringify(r.value.pending)).not.toContain('marcus@cornell.edu');
  });

  it('the standing link stays the same until it is reset, and a reset makes a new one', async () => {
    const a = await inviteLink(user);
    const b = await inviteLink(user);
    expect(a.ok && b.ok && a.value.link === b.value.link).toBe(true);
    const fresh = await inviteLink(user, true);
    expect(fresh.ok && a.ok && fresh.value.link !== a.value.link).toBe(true);
    const after = await inviteLink(user);
    expect(after.ok && fresh.ok && after.value.link === fresh.value.link).toBe(true);
    expect(api.calls.filter((c) => c.route === '/friends/link').map((c) => c.body)).toEqual([
      {},
      {},
      { reset: true },
      {},
    ]);
  });

  it('invite, accept and end go through the server; what you share is kept in the settings row too', async () => {
    const inv = await inviteFriend(user, 'noah.patel@cornell.edu');
    expect(inv.ok).toBe(true);
    if (inv.ok) {
      expect(inv.value.link).toMatch(/\/friends\/join\//);
      expect(api.state.friendInvites).toHaveLength(1);
    }
    expect((await inviteFriend(user, 'not an address')).ok).toBe(false);
    // a request waiting on the student, accepted sharing everyone
    api.state.friendInvites.push({
      id: 'inv_noah',
      direction: 'in',
      email: null,
      name: 'Noah Patel',
      status: 'pending',
      createdAt: '2026-10-05T12:00:00.000Z',
    });
    const acc = await acceptFriend(user, { friendshipId: 'inv_noah' }, 'all');
    expect(acc.ok).toBe(true);
    if (acc.ok) expect(acc.value.name).toBe('Noah Patel');
    expect(await db.friends.where('ownerId').equals(user.id).count()).toBe(2);
    const off = await setShareMode(user, 'none');
    expect(off.ok).toBe(true);
    expect(api.state.friendShareMode).toBe('none');
    expect((await db.settings.get(user.id))?.friendShareMode).toBe('none');
    const pv = await previewShares(user);
    expect(pv.ok && pv.value.total).toBe(0);
    const only = await setShareMode(user, 'companies', { companyDomains: ['Stripe.com', 'ramp.com'] });
    expect(only.ok).toBe(true);
    expect(api.state.friendCompanyDomains).toEqual(['stripe.com', 'ramp.com']);
    const ended = await endFriendship(user, 'fr_ana');
    expect(ended.ok).toBe(true);
    expect(api.state.friends.map((f) => f.name)).toEqual(['Noah Patel']);
    expect(await db.friends.get('fr_ana')).toBeUndefined();
  });

  it('the asks: one to Ana for Dan goes to Ana and never to Dan; her ask of me forwards as a draft I approve', async () => {
    const before = await listAsks(user);
    expect(before.ok && before.value.received.map((a) => a.targetName)).toEqual(['Lena Novak']);
    const asked = await askFriendForIntro(
      user,
      ANA_USER_ID,
      'ana_p_1',
      'Junior at Cornell on payments infra, would love 15 minutes on how the team decides what to automate.',
    );
    expect(asked.ok).toBe(true);
    if (asked.ok) {
      expect(asked.value.targetName).toBe('Dan Lee');
      expect(asked.value.friendUserId).toBe(ANA_USER_ID);
      expect(asked.value.status).toBe('asked');
    }
    // nothing addressed to Dan exists anywhere
    expect([...api.state.drafts.values()].some((d) => /Dan/.test(d.body))).toBe(false);
    expect((await askFriendForIntro(user, ANA_USER_ID, 'ana_p_1', '   ')).ok).toBe(false);
    // Ana's ask of me: forward makes the draft with Ana in cc, approved like any draft
    const fwd = await respondToAsk(user, 'ask_ana_lena', 'forward');
    expect(fwd.ok).toBe(true);
    if (fwd.ok) {
      expect(fwd.value.ask.status).toBe('forwarded');
      expect(fwd.value.draft?.body).toContain("Cc'ing Ana");
      expect(fwd.value.draft?.body).toContain('Hi Lena,');
    }
    const after = await listAsks(user);
    expect(after.ok && after.value.asked.map((a) => a.status)).toEqual(['asked']);
    expect(after.ok && after.value.received[0]?.status).toBe('forwarded');
    expect(await db.friendAsks.where('ownerId').equals(user.id).count()).toBe(2);
    // answered once
    const again = await respondToAsk(user, 'ask_ana_lena', 'decline');
    expect(again.ok).toBe(false);
  });

  it('an ask says where it went: Orbit alone and why, or the friend on LinkedIn, once', async () => {
    const note = 'Junior at Cornell on payments infra, would love 15 minutes on how the team decides.';
    // not connected to Ana on LinkedIn: the ask stands in Orbit alone, and the answer says why
    const alone = await askFriendForIntro(user, ANA_USER_ID, 'ana_p_1', note, { linkedin: true });
    expect(alone.ok && alone.value.sent).toBeUndefined();
    expect(alone.notSent).toBe('not_a_connection');
    if (!alone.ok) throw new Error('the ask did not go');
    expect(askSaid(alone.value, alone.notSent)).toBe(
      'Asked Ana to introduce you to Dan Lee at Stripe, in Orbit only: you and Ana are not connected on LinkedIn. Ana sees it when they open Orbit. It waits on Ana; nothing was sent to Dan.',
    );
    for (const why of [
      'linkedin_not_connected',
      'not_a_connection',
      'do_not_contact',
      'linkedin_failed',
      'linkedin_unconfirmed',
    ] as const)
      expect(askNotSentWhy(why, 'Ana')).not.toMatch(/[—–!]/);
    // connected since: Send on LinkedIn beside the row sends it, once, and the row kept here says so
    api.state.linkedinFriends.push(ANA_USER_ID);
    const sent = await sendAskOnLinkedIn(user, alone.value.id);
    expect(sent.ok && sent.value.sent?.channel).toBe('linkedin');
    expect(sent.notSent).toBeUndefined();
    await sendAskOnLinkedIn(user, alone.value.id);
    expect(api.state.linkedinAsks).toHaveLength(1);
    expect((await db.friendAsks.get(alone.value.id))?.sent?.channel).toBe('linkedin');
    if (sent.ok)
      expect(askSaid(sent.value)).toBe(
        'Asked Ana on LinkedIn to introduce you to Dan Lee at Stripe. It waits on Ana; nothing was sent to Dan.',
      );
    // an ask made without the press saying LinkedIn sends nothing there
    const quiet = await askFriendForIntro(user, ANA_USER_ID, 'ana_p_2', note);
    expect(quiet.ok && quiet.value.sent).toBeUndefined();
    expect(quiet.notSent).toBeUndefined();
    expect(api.state.linkedinAsks).toHaveLength(1);
  });

  it('a friend forwarded is said only once their forward left, not when they drafted it', async () => {
    const asked = await askFriendForIntro(user, ANA_USER_ID, 'ana_p_1', 'Fifteen minutes on payments infra.');
    if (!asked.ok) throw new Error('the ask did not go');
    await listAsks(user);
    const told = () => db.notifications.filter((n) => /forwarded your note/.test(n.title)).count();
    const row = api.state.friendAsks.find((a) => a.id === asked.value.id)!;
    // Ana pressed Forward: a draft on her side, nothing sent
    Object.assign(row, { status: 'forwarded', forwardedDraftId: 'd_fwd', forwardSent: false });
    await listAsks(user);
    expect(await told()).toBe(0);
    // it left
    row.forwardSent = true;
    await listAsks(user);
    expect(await told()).toBe(1);
    await listAsks(user);
    expect(await told()).toBe(1);
  });

  it('routes through friends come from the server paths, marked via, and read as the friend knowing them', async () => {
    const stripe = await friendRoutes(user, { company: 'Stripe' });
    expect(stripe.map((r) => r.target.name).sort()).toEqual(['Dan Lee', 'Maya Chen']);
    const dan = stripe.find((r) => r.target.name === 'Dan Lee')!;
    expect(dan.friend).toEqual({ userId: ANA_USER_ID, name: 'Ana Okafor', first: 'Ana' });
    expect(dan.closeness).toBe(3);
    expect(dan.phrase).toBe('is close to Dan');
    expect(dan.target.sharedPersonId).toBe('ana_p_1');
    expect(dan.p).toBeGreaterThan(0.7);
    // Maya Chen is the student's own person too: the route joins to their row
    const maya = stripe.find((r) => r.target.name === 'Maya Chen')!;
    expect(maya.target.personId).toBe('p_maya_chen');
    expect(throughFriendsLine(stripe)).toBe('Through friends: 2 people');
    expect(await friendRoutes(user, { company: 'Linear' })).toEqual([]);
    const toMaya = await friendRoutes(user, { personId: 'p_maya_chen' });
    expect(toMaya).toHaveLength(1);
    expect(toMaya[0]!.phrase).toBe('knows Maya well');
    // a path with no friend hop is not a friend route
    expect(
      friendRouteOf({
        id: 'x',
        nodes: ['user', 'p1', 'p2'],
        hops: [],
        p: 0.3,
        band: 'medium',
        firstHopId: 'p1',
        otherWays: 0,
        reasonText: '',
        names: {},
      }),
    ).toBeUndefined();
  });

  it('routes through friends ask for the friends alone, never the whole route search', async () => {
    await friendRoutes(user, { company: 'Stripe' });
    await friendRoutes(user, { personId: 'p_maya_chen' });
    const routes = api.calls.map((c) => c.route);
    expect(routes.filter((r) => r === '/friends/routes')).toHaveLength(2);
    // /paths/find looks up LinkedIn's mutuals and loads the student's graph: opening a person on the Map paid for
    // it a second time, only to read the friends' hops
    expect(routes).not.toContain('/paths/find');
    // a LinkedIn address is nobody the student has yet: nothing is asked
    expect(await friendRoutes(user, { linkedinUrl: 'https://www.linkedin.com/in/someone' })).toEqual([]);
    expect(api.calls.filter((c) => c.route === '/friends/routes')).toHaveLength(2);
  });

  it('an ask names the friend’s own row for the person, also for someone the student has themselves', async () => {
    const [toMaya] = await friendRoutes(user, { personId: 'p_maya_chen' });
    // the route stands on the student's own Maya; the ask to Ana is about Ana's Maya
    expect(toMaya!.target.personId).toBe('p_maya_chen');
    const anasMaya = api.state.friends[0]!.people.find((p) => p.displayName === 'Maya Chen')!;
    expect(toMaya!.target.sharedPersonId).toBe(anasMaya.personId);
    const asked = await askFriendForIntro(
      user,
      ANA_USER_ID,
      toMaya!.target.sharedPersonId!,
      'Could you introduce us?',
    );
    expect(asked.ok && asked.value.targetName).toBe('Maya Chen');
    // someone the student does not have leads to their public LinkedIn profile, when the friend shares one
    const stripe = await friendRoutes(user, { company: 'Stripe' });
    const dan = stripe.find((r) => r.target.name === 'Dan Lee')!;
    const anasDan = api.state.friends[0]!.people.find((p) => p.displayName === 'Dan Lee')!;
    if (anasDan.linkedinSlug)
      expect(dan.target.linkedinUrl).toBe(`https://www.linkedin.com/in/${anasDan.linkedinSlug}`);
    expect(stripe.find((r) => r.target.name === 'Maya Chen')!.target.linkedinUrl).toBeUndefined();
  });

  it('with nobody sharing, the server is asked once, then not again until the friends are read', async () => {
    api.state.friends[0]!.theirMode = 'none';
    const t0 = Date.parse('2026-10-14T12:00:00Z');
    expect(await friendRoutes(user, { company: 'Stripe' }, t0)).toEqual([]);
    expect(await friendRoutes(user, { company: 'Figma' }, t0 + 60_000)).toEqual([]);
    expect(await friendRoutes(user, { personId: 'p_maya_chen' }, t0 + 5 * 60_000)).toEqual([]);
    expect(api.calls.filter((c) => c.route === '/friends/routes')).toHaveLength(1);
    // ten minutes on it asks again
    await friendRoutes(user, { company: 'Stripe' }, t0 + 11 * 60_000);
    expect(api.calls.filter((c) => c.route === '/friends/routes')).toHaveLength(2);
    // she shares again, and the list is read: the very next open asks, and finds her people
    api.state.friends[0]!.theirMode = 'all';
    await listFriends(user);
    expect((await friendRoutes(user, { company: 'Stripe' }, t0 + 12 * 60_000)).length).toBe(2);
  });

  it('ending a friendship leaves nothing of theirs on the device: the row, and every route kept through them', async () => {
    await listFriends(user);
    const routes = await friendRoutes(user, { company: 'Stripe' });
    // the whole route search keeps its friend routes by id too
    const found = await findPathsOnServer(user, { company: 'Figma' });
    const viaAna = found.ok ? found.value.paths.filter((p) => p.firstHopId.startsWith('friend:')) : [];
    expect(viaAna.length).toBeGreaterThan(0);
    for (const id of [...routes.map((r) => r.pathId), ...viaAna.map((p) => p.id)])
      expect(cachedPath(id), id).toBeDefined();
    expect((await endFriendship(user, 'fr_ana')).ok).toBe(true);
    expect(await db.friends.where('ownerId').equals(user.id).count()).toBe(0);
    for (const id of [...routes.map((r) => r.pathId), ...viaAna.map((p) => p.id)])
      expect(cachedPath(id), id).toBeUndefined();
    expect(recentPaths().filter((p) => p.firstHopName === 'Ana Okafor')).toEqual([]);
    expect(await friendRoutes(user, { company: 'Stripe' })).toEqual([]);
  });

  it('a friend who ended it, or stopped sharing, takes the routes kept through them at the next read of the list', async () => {
    await listFriends(user);
    const routes = await friendRoutes(user, { company: 'Stripe' });
    expect(routes.length).toBe(2);
    // Ana stops sharing on her side: nothing told this device
    api.state.friends[0]!.theirMode = 'none';
    expect(cachedPath(routes[0]!.pathId)).toBeDefined();
    // the next reads come more than a few seconds later (within that, callApi answers with the last one)
    forgetReads();
    await listFriends(user);
    for (const r of routes) expect(cachedPath(r.pathId)).toBeUndefined();
    // and when she ends it, the friend row goes with the next read as well
    api.state.friends = [];
    forgetReads();
    await listFriends(user);
    expect(await db.friends.where('ownerId').equals(user.id).count()).toBe(0);
  });

  it('a friend’s people are searched on the server, the closest first, and one is read by id', async () => {
    const first = await friendShares(user, ANA_USER_ID);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.value.total).toBe(120);
    expect(first.value.shares).toHaveLength(50);
    // the people Ana is closest to come first: who she can really introduce
    const words = first.value.shares.map((s) => s.closeness);
    expect(words).toEqual([...words].sort((a, b) => b - a));
    expect(words[0]).toBe(3);
    // someone past the first page is found by name, by company or by title
    const wanted = new Set(api.state.targets.map((t) => t.toLowerCase()));
    const off = (c: string | null) => (c && wanted.has(c.toLowerCase()) ? 0 : 1);
    const all = api.state.friends[0]!.people.slice().sort(
      (a, b) =>
        b.closeness - a.closeness ||
        off(a.company) - off(b.company) ||
        a.displayName.localeCompare(b.displayName),
    );
    // among the people she is close to, the one at a company the student wants comes first
    expect(first.value.shares[0]!.displayName).toBe('Dan Lee');
    const late = all[all.length - 1]!;
    expect(first.value.shares.map((s) => s.personId)).not.toContain(late.personId);
    const byName = await friendShares(user, ANA_USER_ID, { q: late.displayName });
    expect(byName.ok && byName.value.shares.map((s) => s.personId)).toContain(late.personId);
    const byId = await friendShares(user, ANA_USER_ID, { personId: late.personId });
    expect(byId.ok && byId.value.shares.map((s) => s.personId)).toEqual([late.personId]);
    // a company may still be given as a plain string
    const stripe = await friendShares(user, ANA_USER_ID, 'Stripe');
    expect(stripe.ok && stripe.value.shares.map((s) => s.company)).toEqual(['Stripe', 'Stripe']);
    // the next page carries on where the first ended
    const next = await friendShares(user, ANA_USER_ID, { cursor: first.value.nextCursor! });
    expect(next.ok && next.value.shares[0]!.personId).toBe(all[50]!.personId);
  });

  it('hiding someone from friends reaches the server, and so does showing them again', async () => {
    type Change = { table: string; id: string; row?: { private?: boolean | null } };
    const sent = () =>
      api.calls
        .filter((c) => c.route === '/sync/push')
        .flatMap((c) => (c.body as { changes?: Change[] }).changes ?? [])
        .filter((c) => c.table === 'people' && c.row && 'private' in c.row)
        .map((c) => [c.id, c.row!.private]);
    // one person the server sent down (its own id), one made in this browser (an id of its own around the uuid)
    const pulled = '11111111-1111-4111-8111-111111111111';
    const made = '22222222-2222-4222-8222-222222222222';
    const base = await db.people.get('p_maya_chen');
    await db.people.bulkPut([
      { ...base!, id: pulled, displayName: 'Pia Pulled' },
      { ...base!, id: `p_${made}`, displayName: 'Mo Made' },
    ]);
    await flushQueue();
    await pushOutbox();
    const before = sent().length;
    // by the id the preview names them by
    expect(await markSharedPrivate(user, pulled, true)).toBe(true);
    expect(await markSharedPrivate(user, made, true)).toBe(true);
    await flushQueue();
    await pushOutbox();
    expect(sent().slice(before)).toEqual([
      [pulled, true],
      [made, true],
    ]);
    // shown again: the server is told false. A flag that was only removed here was never sent, and the person
    // stayed hidden from every friend for good
    expect(await markSharedPrivate(user, pulled, false)).toBe(true);
    await flushQueue();
    await pushOutbox();
    expect(sent().slice(before).at(-1)).toEqual([pulled, false]);
    expect((await db.people.get(`p_${made}`))?.private).toBe(true);
    expect(await markSharedPrivate(user, '33333333-3333-4333-8333-333333333333', true)).toBe(false);
  });

  it('the student’s own preview comes a page at a time, or as the count alone', async () => {
    const count = await previewShares(user, undefined, { limit: 0 });
    expect(count.ok).toBe(true);
    if (!count.ok) return;
    expect(count.value.shares).toEqual([]);
    expect(count.value.total).toBe(api.state.ownShares.length);
    expect(api.calls.at(-1)).toMatchObject({ route: '/friends/preview', body: { limit: 0 } });
    const page = await previewShares(user, 'fr_ana', { limit: 1 });
    expect(page.ok && page.value.shares).toHaveLength(Math.min(1, api.state.ownShares.length));
  });
});

describe('school groups against the fake orbit-api', () => {
  let api: FakeOrbitApi;
  let user: User;
  beforeEach(async () => {
    await wipeDatabase();
    clearPathCacheForTests();
    resetFriendRoutesForTests();
    ({ api, user } = await signInToFakeApi());
    withFriend(api, { id: user.id, firstName: 'Maya' });
    withSchoolGroup(api, 'berkeley', {
      members: [
        { name: 'Dev Shah', gradYear: 2027, shares: 6 },
        { name: 'Hana Kim', gradYear: 2028, shares: 0 },
      ],
      proof: 'email',
    });
  });
  afterEach(async () => {
    await flushQueue().catch(() => undefined);
    await leaveFakeApi();
  });
  /** A company Dev shares people at and Ana, the friend, does not. */
  const devOnly = () => {
    const dev = api.state.groups[0]!.members[0]!;
    dev.people.slice(0, 4).forEach((p) => {
      p.company = 'Anduril';
      p.companyDomain = 'anduril.com';
    });
    return 'Anduril';
  };

  it('lists the groups with who is in them; members are read only once joined', async () => {
    const list = await listGroups(user);
    expect(list.ok && list.value.map((g) => g.slug)).toEqual(['berkeley', 'stanford', 'hustlers']);
    const berkeley = list.ok ? list.value[0]! : undefined;
    expect(berkeley).toMatchObject({ joined: false, yours: true, members: 2, people: 6, proof: 'email' });
    const before = await groupMembers(user, 'berkeley');
    expect(before.ok).toBe(false);
    if (!before.ok) expect(before.message).toBe('Join UC Berkeley to see who is in it.');
    const joined = await joinGroup(user, 'berkeley');
    expect(joined.ok && joined.value).toMatchObject({ joined: true, members: 3, verifiedBy: 'email' });
    const members = await groupMembers(user, 'berkeley');
    expect(members.ok && members.value.members.map((m) => [m.name, m.shares])).toEqual([
      ['Dev Shah', 6],
      ['Hana Kim', 0],
    ]);
  });

  it('a join the school cannot be shown for says why, with the code the card reads', async () => {
    api.state.groups[0]!.refuse = {
      status: 403,
      code: 'not_listed',
      message: 'Your LinkedIn does not list it.',
    };
    const r = await joinGroup(user, 'berkeley');
    expect(r).toMatchObject({ ok: false, code: 'not_listed', message: 'Your LinkedIn does not list it.' });
    expect(api.state.groups[0]!.joined).toBe(false);
  });

  it('a classmate is a way in once joined, named by the group and ranked under a friend', async () => {
    const company = devOnly();
    expect(await friendRoutes(user, { company })).toEqual([]);
    // nobody shared anyone there a moment ago: joining asks the server again instead of waiting out the recheck
    await joinGroup(user, 'berkeley');
    const routes = await friendRoutes(user, { company });
    expect(routes.length).toBeGreaterThan(0);
    expect(routes[0]!.friend).toMatchObject({ name: 'Dev Shah', first: 'Dev', group: 'Berkeley' });
    expect(throughFriendsLine(routes)).toMatch(/^Through classmates: \d+ (person|people)$/);
    const viaAna = await friendRoutes(user, { company: 'Stripe' });
    expect(viaAna.every((r) => !r.friend.group)).toBe(true);
    expect(throughFriendsLine([...routes, ...viaAna])).toMatch(/^Through friends and classmates: /);
    // the same closeness reads lower through someone the student has not met
    const close = (rs: typeof routes) => rs.find((r) => r.closeness === 3)!;
    expect(close(routes).p).toBeLessThan(close(viaAna).p);
  });

  it('an ask to a classmate carries the group, and leaving expires it and drops the routes through them', async () => {
    await joinGroup(user, 'berkeley');
    const routes = await friendRoutes(user, { company: devOnly() });
    const viaAna = await friendRoutes(user, { company: 'Stripe' });
    const asked = await askFriendForIntro(
      user,
      routes[0]!.friend.userId,
      routes[0]!.target.sharedPersonId!,
      'Fifteen minutes on your team?',
    );
    expect(asked.ok && asked.value.group).toBe('Berkeley');
    expect(cachedPath(routes[0]!.pathId)).toBeDefined();
    const left = await leaveGroup(user, { slug: 'berkeley', short: 'Berkeley' });
    expect(left.ok && left.value.joined).toBe(false);
    for (const r of routes) expect(cachedPath(r.pathId), r.pathId).toBeUndefined();
    // a friend's routes stay
    for (const r of viaAna) expect(cachedPath(r.pathId), r.pathId).toBeDefined();
    const mine = await db.friendAsks.where('ownerId').equals(user.id).toArray();
    expect(mine.filter((a) => a.group === 'Berkeley').map((a) => a.status)).toEqual(['expired']);
    expect(await friendRoutes(user, { company: devOnly() })).toEqual([]);
  });

  it('reading the friends list keeps a classmate’s routes: they are not on it, and that is not an ending', async () => {
    await joinGroup(user, 'berkeley');
    const routes = await friendRoutes(user, { company: devOnly() });
    await listFriends(user);
    for (const r of routes) expect(cachedPath(r.pathId), r.pathId).toBeDefined();
  });
});

describe('what a first friend sees', () => {
  let api: FakeOrbitApi;
  let user: User;
  beforeEach(async () => {
    await wipeDatabase();
    clearPathCacheForTests();
    resetFriendRoutesForTests();
    ({ api, user } = await signInToFakeApi());
  });
  afterEach(async () => {
    await flushQueue().catch(() => undefined);
    await leaveFakeApi();
  });

  it('accepting shares the whole network by default', async () => {
    api.state.friendInvites.push({
      id: 'inv_noah',
      direction: 'in',
      email: null,
      name: 'Noah Patel',
      status: 'pending',
      createdAt: '2026-10-05T12:00:00.000Z',
    });
    const acc = await acceptFriend(user, { friendshipId: 'inv_noah' });
    expect(acc.ok && acc.value.myMode).toBe('all');
  });
});
