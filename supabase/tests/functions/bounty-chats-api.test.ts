/**
 * Intro bounties with claims (plan 52): any number of members help with one bounty, each in a private chat with the
 * one who asked. The routes of community.ts and bountyChats.ts from the outside, the lines each side pulls, the email
 * someone away gets, and what is left when a member leaves, is blocked, is reported or deletes their account.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../../functions/_shared/db.ts';
import { refreshFriendShares } from '../../functions/_shared/friends/shares.ts';
import { exportUser } from '../../functions/orbit-api/account.ts';
import { ALL_KEYS, addPerson, api, DAY, fakeNet, jsonRes, signedInUser } from '../helpers/agents.ts';
import { freshDb, makeUser, migrationFiles, migrationSql, type TestDb } from '../helpers/pglite.ts';
import { recording } from '../helpers/statements.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

type Err = { error: { code: string; message: string } };
type Claim = { id: string; helper: { userId: string }; status: string; note: string; unread: number };
type Bounty = {
  id: string;
  status: string;
  reward: number;
  urgency?: number;
  claimCount: number;
  offerCount: number;
  offered: boolean;
  offers: { member: { userId: string }; note: string }[];
  myClaim?: { id: string; status: string };
  claims?: Claim[];
  helper?: { userId: string };
  helpers?: { userId: string }[];
  canReopen?: boolean;
  extendsLeft?: number;
  hidden?: boolean;
  bio?: string;
  company?: string;
  groupSlug: string;
};
type One = Err & { bounty: Bounty; standing: { helped: number; elo: number } };
type Message = { id: string; kind: string; body: string; mine: boolean; clientId?: string; askId?: string };
type Chat = Err & {
  chat: { claimId: string; role: string; unread: number; otherName: string; lastText?: string };
  bounty: Bounty;
  messages: Message[];
  more: boolean;
  canWrite: boolean;
  why?: string;
  other: { member: { userId: string }; isFriend: boolean; requested: boolean; shares: number };
};
type Line = {
  claim_id: string;
  role: string;
  last_text: string | null;
  last_mine: boolean;
  unread: number;
  state: string;
  bounty_state: string;
  deleted_at: Date | null;
};
type Who = { userId: string; token: string };
type Call = ReturnType<typeof api>;

const G = '/friends/groups/bounty';
const slug = 'stanford';
let n = 0;

async function joined(call: Call, firstName: string): Promise<Who> {
  const u = await signedInUser(t, { firstName });
  await t.db.sql`update orbit.users set email = ${`${firstName.toLowerCase()}.c${++n}@stanford.edu`}
                  where id = ${u.userId}::uuid`;
  expect((await call('/friends/groups/join', u.token, { slug })).status).toBe(200);
  return u;
}

/** An asker with one open bounty, and as many members beside them as named. */
async function scene(names: string[], over: Parameters<typeof api>[2] = { env: {} }, net = fakeNet()) {
  const call = api(t, net, over);
  const asker = await joined(call, 'Dana');
  const others: Who[] = [];
  for (const x of names) others.push(await joined(call, x));
  const made = await call<One>(G, asker.token, { slug, ask: 'An intro to a PM at Stripe', reward: 20 });
  expect(made.status).toBe(200);
  const id = made.body.bounty.id;
  const on = <T = One>(what: string, who: Who, more: object = {}) =>
    call<T>(`${G}/${what}`, who.token, { slug, id, ...more });
  const claim = async (who: Who, note?: string) => {
    const r = await on('claim', who, note ? { note } : {});
    expect(r.status).toBe(200);
    return r.body.bounty.myClaim!.id;
  };
  const send = (who: Who, claimId: string, body: string, clientId: string = crypto.randomUUID()) =>
    call<Err & { message: Message }>('/friends/bounties/chat/send', who.token, { claimId, body, clientId });
  const open = (who: Who, claimId: string, more: object = {}) =>
    call<Chat>('/friends/bounties/chat', who.token, { claimId, ...more });
  const read = (who: Who, claimId: string) =>
    call<Err>('/friends/bounties/chat/read', who.token, { claimId });
  const list = async (who: Who) =>
    (await call<{ bounties: Bounty[] }>('/friends/groups/bounties', who.token, { slug })).body.bounties.find(
      (b) => b.id === id,
    );
  return { call, net, asker, others, id, on, claim, send, open, read, list };
}

async function line(who: Who, claimId: string): Promise<Line | undefined> {
  const [r] = await t.db.sql<Line>`
    select claim_id, role, last_text, last_mine, unread, state, bounty_state, deleted_at from orbit.bounty_chats
     where user_id = ${who.userId}::uuid and claim_id = ${claimId}::uuid`;
  return r;
}

const dayFrom = (days: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(
    new Date(Date.now() + days * DAY),
  );

describe('claims', () => {
  it('several members help with one bounty, each in a chat of their own that nobody else reads', async () => {
    const s = await scene(['Maya', 'Leo', 'Ona']);
    const [maya, leo, ona] = s.others as [Who, Who, Who];
    const a = await s.claim(maya, 'My roommate leads Payments');
    const b = await s.claim(leo, 'Happy to forward');
    expect(a).not.toBe(b);
    const mine = (await s.list(s.asker))!;
    expect(mine).toMatchObject({
      status: 'open',
      claimCount: 2,
      offerCount: 2,
      extendsLeft: 2,
      groupSlug: slug,
    });
    expect(mine.claims!.map((c) => [c.helper.userId, c.note, c.unread]).sort()).toEqual(
      [
        [maya.userId, 'My roommate leads Payments', 1],
        [leo.userId, 'Happy to forward', 1],
      ].sort(),
    );
    // a third member: how many, and no name, note or word of it
    const seen = (await s.list(ona))!;
    expect(seen).toMatchObject({ claimCount: 2, offerCount: 2, offered: false, offers: [] });
    expect(seen.claims).toBeUndefined();
    expect(seen.myClaim).toBeUndefined();
    const raw = JSON.stringify(seen);
    for (const secret of [maya.userId, leo.userId, 'Maya', 'Leo', 'roommate', 'forward', a, b])
      expect(raw).not.toContain(secret);
    // one helper reads neither the other's name nor their chat
    expect(JSON.stringify(await s.list(maya))).not.toContain(leo.userId);
    for (const [who, claimId] of [
      [ona, a],
      [leo, a],
      [maya, b],
    ] as const) {
      expect((await s.open(who, claimId)).status).toBe(404);
      expect((await s.send(who, claimId, 'hi')).status).toBe(404);
      expect((await s.read(who, claimId)).status).toBe(404);
      expect((await s.on('report', who, { claimId })).status).toBe(404);
    }
    const chat = (await s.open(s.asker, a)).body;
    expect(chat.messages.map((m) => [m.kind, m.body, m.mine])).toEqual([
      ['note', 'My roommate leads Payments', false],
    ]);
    expect(chat).toMatchObject({ canWrite: true, more: false, other: { isFriend: false, requested: false } });
    expect(chat.other.member.userId).toBe(maya.userId);
    expect(chat.chat).toMatchObject({ claimId: a, role: 'asker', otherName: 'Maya Rivera' });
    expect(chat.chat).not.toHaveProperty('company');
  });

  it('refuses their own, a ninth helper, one passed on, and an eleventh in a day', async () => {
    const s = await scene(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7', 'H8', 'H9']);
    const own = await s.on('claim', s.asker);
    expect([own.status, own.body.error.code]).toEqual([409, 'own_bounty']);
    for (const h of s.others.slice(0, 8)) await s.claim(h);
    const ninth = await s.on('claim', s.others[8]!);
    expect([ninth.status, ninth.body.error.code]).toEqual([409, 'full']);
    const h1 = s.others[0]!;
    expect((await s.on('pass', h1, { helperUserId: h1.userId })).status).toBe(403);
    await s.on('pass', s.asker, { helperUserId: h1.userId });
    const back = await s.on('claim', h1);
    expect([back.status, back.body.error.code]).toEqual([409, 'passed']);
    // the place they left is taken, so there is no undo until someone steps back
    await s.claim(s.others[8]!);
    const undo = await s.on('pass', s.asker, { helperUserId: h1.userId, undo: true });
    expect([undo.status, undo.body.error.code]).toEqual([409, 'full']);
    await s.on('withdraw', s.others[8]!);
    expect((await s.on('pass', s.asker, { helperUserId: h1.userId, undo: true })).status).toBe(200);
    expect((await s.list(h1))!.myClaim!.status).toBe('active');
    // the day's offers, wherever they were made
    const h2 = s.others[1]!;
    for (let i = 0; i < 9; i++) {
      const [x] = await t.db.sql<{ id: string }>`
        insert into orbit.group_bounties (group_slug, user_id, ask, reward, expires_at)
        values (${slug}, ${s.others[2]!.userId}::uuid, 'x', 5, now() + interval '9 days') returning id`;
      expect((await s.call(`${G}/claim`, h2.token, { slug, id: x!.id })).status).toBe(200);
    }
    const [last] = await t.db.sql<{ id: string }>`
      insert into orbit.group_bounties (group_slug, user_id, ask, reward, expires_at)
      values (${slug}, ${s.others[2]!.userId}::uuid, 'x', 5, now() + interval '9 days') returning id`;
    const eleventh = await s.call<Err>(`${G}/claim`, h2.token, { slug, id: last!.id });
    expect([eleventh.status, eleventh.body.error.code]).toEqual([429, 'rate_limited']);
  });

  it('stepping back and coming back is the same chat; the same words are one message', async () => {
    const s = await scene(['Maya']);
    const maya = s.others[0]!;
    const c = await s.claim(maya, 'I know two people');
    await s.claim(maya, 'I know two people');
    expect((await s.on('withdraw', maya)).body.bounty).toMatchObject({
      claimCount: 0,
      offered: false,
      myClaim: { id: c, status: 'withdrawn' },
    });
    expect((await s.on('withdraw', maya)).status).toBe(200);
    expect(await line(s.asker, c)).toMatchObject({
      last_text: 'Maya stepped back',
      state: 'withdrawn',
      unread: 2,
    });
    const shut = await s.send(s.asker, c, 'still there?');
    expect([shut.status, shut.body.error.code]).toEqual([409, 'closed']);
    expect((await s.open(s.asker, c)).body).toMatchObject({ canWrite: false, why: 'withdrawn' });
    expect(await s.claim(maya, 'Back again')).toBe(c);
    expect((await s.open(maya, c)).body.messages.map((m) => m.body)).toEqual([
      'I know two people',
      'Back again',
    ]);
    expect((await s.send(s.asker, c, 'Good to hear')).status).toBe(200);
  });

  it('found with none, one or several: those thanked are named, thanks lands only with them, once', async () => {
    const s = await scene(['Maya', 'Leo', 'Ona']);
    const [maya, leo, ona] = s.others as [Who, Who, Who];
    const a = await s.claim(maya, 'one');
    const b = await s.claim(leo, 'two');
    const c = await s.claim(ona, 'three');
    expect((await s.on('resolve', maya, { helped: [] })).status).toBe(403);
    const stranger = await s.on('resolve', s.asker, { helped: [maya.userId, s.asker.userId] });
    expect([stranger.status, stranger.body.error.code]).toEqual([409, 'no_offer']);
    const done = await s.on('resolve', s.asker, {
      helped: [maya.userId, leo.userId],
      thanks: 'You made my week',
    });
    expect(done.body.bounty).toMatchObject({ status: 'done', canReopen: true });
    // pressed twice, it is done once
    expect((await s.on('resolve', s.asker, { helped: [], thanks: 'again' })).status).toBe(200);
    const seen = (await s.list(ona))!;
    expect(seen.helpers!.map((h) => h.userId).sort()).toEqual([maya.userId, leo.userId].sort());
    expect(seen.myClaim!.status).toBe('closed');
    const words = async (who: Who, id: string) =>
      (await s.open(who, id)).body.messages.map((m) => [m.kind, m.body]);
    expect(await words(maya, a)).toEqual([
      ['note', 'one'],
      ['thanks', 'You made my week'],
    ]);
    expect(await words(leo, b)).toHaveLength(2);
    expect(await words(ona, c)).toEqual([['note', 'three']]);
    expect(await line(maya, a)).toMatchObject({
      last_text: 'Dana found it and thanked you',
      unread: 1,
      state: 'helped',
      bounty_state: 'done',
    });
    expect(await line(ona, c)).toMatchObject({
      last_text: 'Dana found what they needed',
      unread: 1,
      state: 'closed',
    });
    expect((await s.open(ona, c)).body).toMatchObject({ canWrite: false, why: 'resolved' });
    // a chat that helped stays open to write in
    expect((await s.send(maya, a, 'Any time')).status).toBe(200);
    const none = await scene(['Maya']);
    const d = await none.claim(none.others[0]!);
    expect((await none.on('resolve', none.asker, { helped: [] })).body.bounty).toMatchObject({
      status: 'done',
      helpers: [],
    });
    expect((await line(none.others[0]!, d))!.state).toBe('closed');
  });

  it('help counts once for each asker a month, whatever the reward, and never writes to the ledger', async () => {
    const s = await scene(['Maya', 'Zoe']);
    const [maya, zoe] = s.others as [Who, Who];
    const help = async (asker: Who, reward: number) => {
      const made = await s.call<One>(G, asker.token, { slug, ask: 'Another', reward });
      const at = { slug, id: made.body.bounty.id };
      await s.call(`${G}/claim`, maya.token, at);
      expect((await s.call(`${G}/resolve`, asker.token, { ...at, helped: [maya.userId] })).status).toBe(200);
      return at.id;
    };
    const standing = async () =>
      (await s.call<{ standing: One['standing'] }>('/friends/groups', maya.token, {})).body.standing;
    const first = await help(s.asker, 50);
    await help(s.asker, 50);
    expect(await standing()).toMatchObject({ helped: 1, elo: 1000 });
    await help(zoe, 1);
    expect((await standing()).helped).toBe(2);
    await t.db.sql`update orbit.group_bounty_claims set helped_at = now() - interval '40 days'
                    where bounty_id = ${first}::uuid`;
    expect((await standing()).helped).toBe(3);
    const events = await t.db.sql`select 1 from orbit.reputation_events
      where user_id in (${maya.userId}::uuid, ${zoe.userId}::uuid, ${s.asker.userId}::uuid)`;
    expect(events).toHaveLength(0);
  });

  it('opens again inside the window with the people who were helping, and not after it or over the cap', async () => {
    const s = await scene(['Maya', 'Leo', 'Ona']);
    const [maya, leo, ona] = s.others as [Who, Who, Who];
    const a = await s.claim(maya);
    await s.claim(leo);
    const stepped = await s.claim(ona);
    await s.on('withdraw', ona);
    await s.on('resolve', s.asker, { helped: [maya.userId] });
    expect(await line(ona, stepped)).toMatchObject({ state: 'withdrawn', bounty_state: 'done' });
    expect((await s.on('reopen', maya)).status).toBe(403);
    const again = await s.on('reopen', s.asker);
    expect(again.body.bounty).toMatchObject({ status: 'open', claimCount: 2 });
    expect(await line(maya, a)).toMatchObject({ state: 'active', last_text: 'Dana opened this again' });
    expect((await s.list(ona))!.myClaim!.status).toBe('withdrawn');
    // the line of the one who stepped back followed the bounty, there and back
    expect(await line(ona, stepped)).toMatchObject({ last_text: 'You stepped back', bounty_state: 'open' });
    const standing = await s.call<{ standing: { helped: number } }>('/friends/groups', maya.token, {});
    expect(standing.body.standing.helped).toBe(0);
    await s.on('resolve', s.asker, { helped: [] });
    for (let i = 0; i < 3; i++) await s.call(G, s.asker.token, { slug, ask: `more ${i}`, reward: 5 });
    const over = await s.on('reopen', s.asker);
    expect([over.status, over.body.error.code]).toEqual([409, 'too_many']);
    await t.db
      .sql`update orbit.group_bounties set status = 'cancelled' where user_id = ${s.asker.userId}::uuid and status = 'open'`;
    await t.db
      .sql`update orbit.group_bounties set done_at = now() - interval '8 days' where id = ${s.id}::uuid`;
    const late = await s.on('reopen', s.asker);
    expect([late.status, late.body.error.code]).toEqual([409, 'too_late']);
    // one that ran out: fourteen days
    await t.db.sql`update orbit.group_bounties set status = 'expired', done_at = null,
                    expires_at = now() - interval '13 days' where id = ${s.id}::uuid`;
    expect((await s.on('reopen', s.asker)).status).toBe(200);
  });

  it('is kept open twice', async () => {
    const s = await scene(['Maya']);
    expect((await s.on('extend', s.others[0]!)).status).toBe(403);
    expect((await s.on('extend', s.asker)).body.bounty.extendsLeft).toBe(1);
    expect((await s.on('extend', s.asker)).body.bounty.extendsLeft).toBe(0);
    const third = await s.on('extend', s.asker);
    expect([third.status, third.body.error.code]).toEqual([409, 'no_more']);
  });

  it('is as urgent as its asker says: checked, listed by it, and changed on its own', async () => {
    const s = await scene(['Maya']);
    const maya = s.others[0]!;
    const ask = (more: object) => s.call<One>(G, s.asker.token, { slug, ask: 'Soon', reward: 5, ...more });
    for (const urgency of [0, 6, 2.5, '3', null, 'soon'])
      expect((await ask({ urgency })).status, String(urgency)).toBe(400);
    const low = (await ask({ urgency: 1 })).body.bounty;
    // a browser from before urgency sends a day, which is no longer read
    const older = (await ask({ neededBy: dayFrom(0) })).body.bounty;
    expect([low.urgency, older.urgency]).toEqual([1, 3]);
    const order = async () =>
      (await s.call<{ bounties: Bounty[] }>('/friends/groups/bounties', maya.token, { slug })).body.bounties
        .map((b) => b.id)
        .filter((x) => [s.id, low.id, older.id].includes(x));
    expect((await order()).at(-1)).toBe(low.id);
    const edit = (id: string, more: object) => s.call<One>(`${G}/edit`, s.asker.token, { slug, id, ...more });
    expect((await edit(low.id, { urgency: 5 })).body.bounty).toMatchObject({ urgency: 5, reward: 5 });
    expect((await order())[0]).toBe(low.id);
    expect((await edit(low.id, { reward: 50 })).body.bounty).toMatchObject({ urgency: 5, reward: 50 });
    expect((await edit(low.id, { urgency: 9 })).status).toBe(400);
  });

  it('the asker edits anything until someone offers, then all but the ask and the company', async () => {
    const s = await scene(['Maya']);
    expect((await s.on('edit', s.others[0]!, { bio: 'x' })).status).toBe(403);
    const first = await s.on('edit', s.asker, {
      ask: 'An intro to a PM at Figma',
      company: 'Figma',
      reward: 30,
    });
    expect(first.body.bounty).toMatchObject({ company: 'Figma', reward: 30 });
    await s.claim(s.others[0]!);
    await s.on('withdraw', s.others[0]!);
    for (const locked of [{ ask: 'Other words' }, { company: 'Stripe' }]) {
      const r = await s.on('edit', s.asker, locked);
      expect([r.status, r.body.error.code]).toEqual([409, 'has_claims']);
    }
    const ok = await s.on('edit', s.asker, { ask: 'An intro to a PM at Figma', bio: 'Junior', reward: 12 });
    expect(ok.body.bounty).toMatchObject({ bio: 'Junior', reward: 12, company: 'Figma' });
    expect((await s.on('edit', s.asker, { bio: '' })).body.bounty.bio).toBeUndefined();
    expect((await s.on('edit', s.asker, { reward: 51 })).status).toBe(400);
  });

  it('what the student asked for and is helping with, across groups, open and lately ended', async () => {
    const s = await scene(['Maya']);
    const maya = s.others[0]!;
    await s.claim(maya);
    const mine = async (who: Who) =>
      (await s.call<{ asked: Bounty[]; helping: Bounty[] }>('/friends/bounties/mine', who.token)).body;
    expect((await mine(s.asker)).asked.map((b) => b.id)).toEqual([s.id]);
    expect((await mine(maya)).helping.map((b) => b.id)).toEqual([s.id]);
    // one that ran out reads as over at once, before any row is closed
    await t.db
      .sql`update orbit.group_bounties set expires_at = now() - interval '2 days' where id = ${s.id}::uuid`;
    expect((await mine(s.asker)).asked[0]).toMatchObject({ id: s.id, status: 'expired', canReopen: true });
    expect((await mine(maya)).helping[0]!.myClaim!.status).toBe('closed');
    await t.db.sql`select orbit.expire_group_bounties()`;
    expect((await mine(s.asker)).asked[0]).toMatchObject({ id: s.id, status: 'expired', canReopen: true });
    await t.db
      .sql`update orbit.group_bounties set closed_at = now() - interval '31 days' where id = ${s.id}::uuid`;
    expect((await mine(s.asker)).asked).toEqual([]);
  });

  it('reading writes nothing: a bounty that ran out is over for everyone at once, and the nightly sweep closes its rows', async () => {
    const s = await scene(['Maya', 'Leo']);
    const [maya, leo] = s.others as [Who, Who];
    const c = await s.claim(maya, 'I know someone');
    await s.read(s.asker, c);
    await t.db
      .sql`update orbit.group_bounties set expires_at = now() - interval '1 hour' where id = ${s.id}::uuid`;
    const seen = recording(t);
    const read = api(seen.t, fakeNet(), { env: {} });
    const reads: [string, Who, unknown][] = [
      ['/friends/groups/bounties', leo, { slug }],
      ['/friends/bounties/mine', s.asker, {}],
      ['/friends/bounties/mine', maya, {}],
      ['/friends/bounties/chat', s.asker, { claimId: c }],
      ['/friends/bounties/chat', maya, { claimId: c }],
    ];
    const answers: unknown[] = [];
    for (const [path, who, body] of reads) {
      seen.texts.length = 0;
      const r = await read<unknown>(path, who.token, body);
      expect([path, r.status]).toEqual([path, 200]);
      expect(seen.texts.length).toBeGreaterThan(0);
      expect([path, seen.written()]).toEqual([path, []]);
      answers.push(r.body);
    }
    const [group, asked, helping, askerChat, helperChat] = answers as [
      { bounties: Bounty[] },
      { asked: Bounty[] },
      { helping: Bounty[] },
      Chat,
      Chat,
    ];
    expect(group.bounties.find((b) => b.id === s.id)).toBeUndefined();
    expect(asked.asked[0]).toMatchObject({ id: s.id, status: 'expired', claimCount: 0, canReopen: true });
    expect(asked.asked[0]!.claims).toMatchObject([{ id: c, status: 'closed' }]);
    expect(helping.helping[0]).toMatchObject({
      id: s.id,
      status: 'expired',
      myClaim: { id: c, status: 'closed' },
    });
    for (const chat of [askerChat, helperChat]) {
      expect(chat).toMatchObject({ canWrite: false, why: 'expired', bounty: { status: 'expired' } });
      expect(chat.chat).toMatchObject({ bountyState: 'expired', state: 'closed' });
    }
    // nothing was closed by looking
    const rows = async () => {
      const [b] = await t.db.sql<{ status: string; closed: boolean }>`
        select status, closed_at = expires_at as closed from orbit.group_bounties where id = ${s.id}::uuid`;
      const [k] = await t.db.sql<{ status: string; closed_reason: string | null }>`
        select status, closed_reason from orbit.group_bounty_claims where id = ${c}::uuid`;
      return { bounty: b!.status, closedAt: b!.closed, claim: k!.status, reason: k!.closed_reason };
    };
    expect(await rows()).toEqual({ bounty: 'open', closedAt: null, claim: 'active', reason: null });
    expect(await line(maya, c)).toMatchObject({ state: 'active', bounty_state: 'open', unread: 0 });
    // the sweep closes the bounty, the claim and both lines, with nothing new to read
    await t.db.sql`select orbit.expire_group_bounties()`;
    expect(await rows()).toEqual({ bounty: 'expired', closedAt: true, claim: 'closed', reason: 'expired' });
    for (const who of [s.asker, maya])
      expect(await line(who, c)).toMatchObject({
        state: 'closed',
        bounty_state: 'expired',
        last_text: 'This bounty ran out',
        last_mine: false,
        unread: 0,
      });
    // run again, it changes nothing
    const before = await t.db.sql<{ at: Date }>`
      select updated_at as at from orbit.bounty_chats where claim_id = ${c}::uuid order by user_id`;
    await t.db.sql`select orbit.expire_group_bounties()`;
    const after = await t.db.sql<{ at: Date }>`
      select updated_at as at from orbit.bounty_chats where claim_id = ${c}::uuid order by user_id`;
    expect(after.map((r) => new Date(r.at).getTime())).toEqual(before.map((r) => new Date(r.at).getTime()));
    expect((await s.open(maya, c)).body).toMatchObject({ canWrite: false, why: 'expired' });
    // and the asker can still open it again, with the one who was helping
    expect((await s.on('reopen', s.asker)).body.bounty).toMatchObject({ status: 'open', claimCount: 1 });
    expect((await s.send(maya, c, 'Still here')).status).toBe(200);
  });

  it('a move on a bounty that ran out closes it on the way: a message is refused, and opening it again brings the helper back', async () => {
    const s = await scene(['Maya']);
    const maya = s.others[0]!;
    const c = await s.claim(maya, 'I know someone');
    await t.db
      .sql`update orbit.group_bounties set expires_at = now() - interval '1 hour' where id = ${s.id}::uuid`;
    const shut = await s.send(maya, c, 'Are you there?');
    expect([shut.status, shut.body.error.code]).toEqual([409, 'closed']);
    expect(await line(maya, c)).toMatchObject({ state: 'closed', bounty_state: 'expired' });
    const again = await s.on('claim', maya);
    expect([again.status, again.body.error.code]).toEqual([409, 'not_open']);
    expect((await s.on('reopen', s.asker)).body.bounty).toMatchObject({ status: 'open', claimCount: 1 });
    expect((await s.open(maya, c)).body.canWrite).toBe(true);
  });
});

describe('the chat', () => {
  it('keeps a burst in order, stores one clientId once, and pages both ways', async () => {
    const s = await scene(['Maya']);
    const maya = s.others[0]!;
    const c = await s.claim(maya);
    const same = crypto.randomUUID();
    const one = await s.send(s.asker, c, 'Who do you know there?', same);
    const two = await s.send(s.asker, c, 'Who do you know there?', same);
    expect(two.body.message).toEqual(one.body.message);
    expect(one.body.message).toMatchObject({ mine: true, kind: 'text', clientId: same });
    const now = new Date();
    const still = api(t, fakeNet(), { env: {}, now: () => now });
    const sent: string[] = [];
    for (let i = 0; i < 55; i++) {
      const r = await still<{ message: Message }>('/friends/bounties/chat/send', maya.token, {
        claimId: c,
        body: `m${i}`,
        clientId: crypto.randomUUID(),
      });
      expect(r.status).toBe(200);
      sent.push(r.body.message.id);
    }
    const newest = (await s.open(s.asker, c)).body;
    expect(newest.messages.map((m) => m.id)).toEqual(sent.slice(5));
    expect(newest.more).toBe(true);
    expect(newest.messages[0]).not.toHaveProperty('clientId');
    const older = (await s.open(s.asker, c, { before: sent[5] })).body;
    expect(older.messages.map((m) => m.body)).toEqual([
      'Who do you know there?',
      'm0',
      'm1',
      'm2',
      'm3',
      'm4',
    ]);
    expect(older.more).toBe(false);
    const after = (await s.open(s.asker, c, { after: sent[52] })).body;
    expect(after.messages.map((m) => m.id)).toEqual(sent.slice(53));
    expect(after.more).toBe(false);
    expect((await s.open(s.asker, c, { after: crypto.randomUUID() })).status).toBe(400);
    expect((await s.open(s.asker, c, { after: sent[1], before: sent[2] })).status).toBe(400);
    const [count] = await t.db.sql<{ messages: number }>`
      select messages from orbit.group_bounty_claims where id = ${c}::uuid`;
    expect(count!.messages).toBe(56);
  });

  it('refuses empty, too long and more than 60 a day, and says why a closed chat is closed', async () => {
    const s = await scene(['Maya']);
    const maya = s.others[0]!;
    const c = await s.claim(maya);
    expect((await s.send(maya, c, '   ')).status).toBe(400);
    expect((await s.send(maya, c, 'x'.repeat(1001))).status).toBe(400);
    expect((await s.send(maya, c, 'x'.repeat(1000))).status).toBe(200);
    expect((await s.send(maya, c, 'hi', 'not-a-uuid')).status).toBe(400);
    await t.db.sql`insert into orbit.group_bounty_messages (claim_id, user_id, body)
      select ${c}::uuid, ${maya.userId}::uuid, 'm' from generate_series(1, 59)`;
    const over = await s.send(maya, c, 'one more');
    expect([over.status, over.body.error.code]).toEqual([429, 'rate_limited']);
    const kept = crypto.randomUUID();
    const before = await s.send(s.asker, c, 'Thank you', kept);
    await s.on('cancel', s.asker);
    const shut = await s.send(s.asker, c, 'hello');
    expect(shut.body.error).toEqual({
      code: 'closed',
      message: 'This bounty was cancelled, so the chat is closed.',
    });
    // its answer was lost and the chat closed since: the stored one comes back
    expect((await s.send(s.asker, c, 'Thank you', kept)).body.message.id).toBe(before.body.message.id);
  });

  it('each side has a line; a message moves the one written to, reading clears it, and an older pull sees it', async () => {
    const s = await scene(['Maya']);
    const maya = s.others[0]!;
    const c = await s.claim(maya, 'I can ask');
    expect(await line(s.asker, c)).toMatchObject({
      role: 'asker',
      last_text: 'I can ask',
      last_mine: false,
      unread: 1,
    });
    expect(await line(maya, c)).toMatchObject({
      role: 'helper',
      last_text: 'I can ask',
      last_mine: true,
      unread: 0,
    });
    await s.send(maya, c, 'Tomorrow?');
    expect((await line(s.asker, c))!.unread).toBe(2);
    expect((await s.read(s.asker, c)).body).toEqual({ ok: true });
    expect((await line(s.asker, c))!.unread).toBe(0);
    const marks = async (who: Who) =>
      (
        await t.db.sql<{ m: string }>`
          select to_jsonb(m)::text as m from orbit.user_marks m where user_id = ${who.userId}::uuid order by 1`
      ).map((r) => r.m);
    const quiet = await marks(s.asker);
    await s.read(s.asker, c);
    expect(await marks(s.asker)).toEqual(quiet);
    await s.send(maya, c, 'Or Friday');
    expect(await marks(s.asker)).not.toEqual(quiet);
    const pulled = await s.call<{ changes: { bounty_chats: Record<string, unknown>[] } }>(
      '/sync/pull',
      s.asker.token,
      {
        tables: ['bounty_chats'],
      },
    );
    expect(pulled.body.changes.bounty_chats).toHaveLength(1);
    expect(pulled.body.changes.bounty_chats[0]).toMatchObject({
      claimId: c,
      lastText: 'Or Friday',
      unread: 1,
      otherName: 'Maya Rivera',
      state: 'active',
      bountyState: 'open',
    });
    expect(pulled.body.changes.bounty_chats[0]).not.toHaveProperty('deletedAt');
  });
});

describe('leaving, blocking, reporting and deleting', () => {
  it('a helper who leaves steps back; an asker who leaves closes them all', async () => {
    const s = await scene(['Maya', 'Leo']);
    const [maya, leo] = s.others as [Who, Who];
    const a = await s.claim(maya);
    const b = await s.claim(leo);
    await s.read(s.asker, a);
    await s.call('/friends/groups/leave', maya.token, { slug });
    expect(await line(s.asker, a)).toMatchObject({
      state: 'withdrawn',
      last_text: 'Maya left the group',
      unread: 0,
    });
    expect((await s.list(s.asker))!.claimCount).toBe(1);
    await s.call('/friends/groups/leave', s.asker.token, { slug });
    expect(await line(leo, b)).toMatchObject({
      state: 'closed',
      last_text: 'Dana left the group',
      bounty_state: 'cancelled',
    });
    expect((await s.open(leo, b)).body).toMatchObject({ canWrite: false, why: 'left' });
  });

  it('a block closes the chat and hides each from the other; only the one who blocked undoes it', async () => {
    const s = await scene(['Maya', 'Leo']);
    const [maya, leo] = s.others as [Who, Who];
    const c = await s.claim(maya, 'hello');
    const block = (who: Who, at: Who, un = '') =>
      s.call<Err>(`/friends/${un}block`, who.token, { userId: at.userId });
    expect((await block(maya, maya)).status).toBe(400);
    expect((await s.call('/friends/block', maya.token, { userId: crypto.randomUUID() })).status).toBe(404);
    expect((await block(maya, s.asker)).body).toEqual({ ok: true });
    expect((await block(maya, s.asker)).status).toBe(200);
    expect((await s.open(s.asker, c)).body).toMatchObject({ canWrite: false, why: 'blocked' });
    expect((await s.send(s.asker, c, 'why?')).body.error.code).toBe('closed');
    expect(await s.list(maya)).toBeUndefined();
    expect((await s.list(leo))!.id).toBe(s.id);
    const again = await s.on('claim', maya);
    expect([again.status, again.body.error.code]).toEqual([403, 'not_open']);
    expect((await block(s.asker, maya, 'un')).status).toBe(404);
    expect((await block(maya, s.asker, 'un')).status).toBe(200);
    // the bounty is theirs to see again, and the chat the block closed stays closed
    expect((await s.list(maya))!.id).toBe(s.id);
    const later = await s.on('claim', maya);
    expect([later.status, later.body.error.code]).toEqual([409, 'not_open']);
    const friends = await t.db.sql<{ status: string }>`
      select status from orbit.friendships where a = least(${maya.userId}::uuid, ${s.asker.userId}::uuid)
         and b = greatest(${maya.userId}::uuid, ${s.asker.userId}::uuid)`;
    expect(friends).toEqual([{ status: 'ended' }]);
  });

  it('three reports hide a bounty from all but its asker; one in a chat closes it and reaches the owner', async () => {
    const s = await scene(['R1', 'R2', 'R3', 'Maya']);
    const maya = s.others[3]!;
    const c = await s.claim(maya, 'hi');
    expect((await s.on('report', s.asker)).body.error.code).toBe('own_bounty');
    await s.on('report', s.others[0]!);
    await s.on('report', s.others[0]!);
    await s.on('report', s.others[1]!);
    expect(await s.list(maya)).toBeDefined();
    await s.on('report', s.others[2]!, { reason: 'spam' });
    expect(await s.list(s.others[0]!)).toBeUndefined();
    expect((await s.list(s.asker))!.hidden).toBe(true);
    expect((await s.on('claim', s.others[0]!)).body.error.code).toBe('not_open');
    expect((await s.on('report', maya, { claimId: c, reason: 'rude' })).status).toBe(200);
    expect((await s.open(s.asker, c)).body).toMatchObject({ canWrite: false, why: 'reported' });
    expect((await s.on('claim', maya)).body.error.code).toBe('not_open');
    const log = await t.db.sql<{ details: object }>`
      select details from orbit.audit_log where action = 'bounty.report' and target_id = ${c}`;
    expect(log).toEqual([{ details: { bountyId: s.id, reportedUserId: s.asker.userId, reason: 'rude' } }]);
  });

  it.each(['asker', 'helper'] as const)(
    'deleting the %s takes the chat, and the other hears it as a deletion',
    async (side) => {
      const s = await scene(['Maya']);
      const maya = s.others[0]!;
      const c = await s.claim(maya, 'words of mine');
      await s.send(s.asker, c, 'words of theirs');
      const [gone, stays] = side === 'asker' ? [s.asker, maya] : [maya, s.asker];
      await t.db.sql`select orbit.delete_user(${gone.userId}::uuid)`;
      expect(await t.db.sql`select 1 from orbit.group_bounty_claims where id = ${c}::uuid`).toHaveLength(0);
      expect(
        await t.db.sql`select 1 from orbit.group_bounty_messages where claim_id = ${c}::uuid`,
      ).toHaveLength(0);
      const [left] = await t.db.sql<Record<string, unknown>>`
      select * from orbit.bounty_chats where user_id = ${stays.userId}::uuid and claim_id = ${c}::uuid`;
      expect(left).toMatchObject({ other_user_id: null, other_name: '', last_text: null });
      const pull = await s.call<{ deleted: { bounty_chats: string[] } }>('/sync/pull', stays.token, {
        tables: ['bounty_chats'],
        since: { bounty_chats: new Date(Date.now() - DAY).toISOString() },
      });
      expect(pull.body.deleted.bounty_chats).toEqual([left!.id]);
    },
  );

  it('an export has both sides of a claim and never the other person’s words', async () => {
    const s = await scene(['Maya']);
    const maya = s.others[0]!;
    const c = await s.claim(maya, 'note from the helper');
    await s.send(s.asker, c, 'reply from the asker');
    const asker = await exportUser(t.db, s.asker.userId);
    const helper = await exportUser(t.db, maya.userId);
    expect(asker.group_bounty_claims).toMatchObject([{ id: c, note: null }]);
    expect(helper.group_bounty_claims).toMatchObject([{ id: c, note: 'note from the helper' }]);
    expect(asker.group_bounty_messages!.map((m) => m.body)).toEqual(['reply from the asker']);
    expect(JSON.stringify(asker)).not.toContain('note from the helper');
    expect(JSON.stringify(helper)).not.toContain('reply from the asker');
    expect(JSON.stringify(helper.bounty_chats)).not.toContain('Dana');
  });
});

describe('what a closed chat and a day’s limits hold back', () => {
  const block = (s: { call: Call }, who: Who, at: Who, un = '') =>
    s.call<Err>(`/friends/${un}block`, who.token, { userId: at.userId });
  const thanks = async (claimId: string) =>
    (
      await t.db.sql<{ body: string }>`
        select body from orbit.group_bounty_messages where claim_id = ${claimId}::uuid and kind = 'thanks'`
    ).map((m) => m.body);

  it.each(['block', 'report', 'leave'] as const)(
    'thanks never get past a %s, however often it is opened and found again; the credit stays',
    async (how) => {
      const net = fakeNet((c) =>
        c.url.startsWith('https://api.resend.com/') ? jsonRes(200, { id: 'm' }) : undefined,
      );
      const s = await scene(['Maya'], { env: { ...ALL_KEYS, resendKey: 'resend-placeholder' } }, net);
      const maya = s.others[0]!;
      const c = await s.claim(maya, 'hi');
      await s.on('resolve', s.asker, { helped: [maya.userId] });
      if (how === 'block') await block(s, maya, s.asker);
      if (how === 'report') await s.on('report', maya, { claimId: c });
      if (how === 'leave') await s.call('/friends/groups/leave', maya.token, { slug });
      await s.read(maya, c);
      await t.db.sql`update orbit.sessions set created_at = now() - interval '5 hours',
                      last_used_at = now() - interval '5 hours' where user_id = ${maya.userId}::uuid`;
      for (let i = 0; i < 3; i++) {
        expect((await s.on('reopen', s.asker)).status).toBe(200);
        const found = await s.on('resolve', s.asker, { helped: [maya.userId], thanks: `unwanted ${i}` });
        expect(found.status).toBe(200);
      }
      expect(await thanks(c)).toEqual([]);
      expect(await line(maya, c)).toMatchObject({ unread: 0, state: 'helped', bounty_state: 'done' });
      expect(net.calls.filter((x) => x.url.startsWith('https://api.resend.com/'))).toHaveLength(0);
      const why = { block: 'blocked', report: 'reported', leave: 'former_member' }[how];
      for (const who of [maya, s.asker])
        expect((await s.open(who, c)).body).toMatchObject({ canWrite: false, why });
      if (how !== 'block') return;
      // undone, the chat it closed stays closed, through another reopen too
      await block(s, maya, s.asker, 'un');
      await s.on('reopen', s.asker);
      expect((await s.open(maya, c)).body).toMatchObject({ canWrite: false, why: 'blocked' });
      expect((await s.send(s.asker, c, 'hello')).body.error.code).toBe('closed');
    },
  );

  it('thanks count toward the day’s messages', async () => {
    const s = await scene(['Maya', 'Leo']);
    const [maya, leo] = s.others as [Who, Who];
    const a = await s.claim(maya);
    const b = await s.claim(leo);
    await t.db.sql`insert into orbit.group_bounty_messages (claim_id, user_id, body)
      select ${a}::uuid, ${s.asker.userId}::uuid, 'm' from generate_series(1, 59)`;
    const helped = [maya.userId, leo.userId];
    const over = await s.on('resolve', s.asker, { helped, thanks: 'Thank you both' });
    expect([over.status, over.body.error.code]).toEqual([429, 'rate_limited']);
    expect((await s.list(s.asker))!.status).toBe('open');
    expect([...(await thanks(a)), ...(await thanks(b))]).toEqual([]);
    // found without words is never held up
    expect((await s.on('resolve', s.asker, { helped })).status).toBe(200);
  });

  it.each(['report', 'block'] as const)(
    'a helper whose chat ended in a %s cannot write into it by offering',
    async (how) => {
      const s = await scene(['Maya']);
      const maya = s.others[0]!;
      const c = await s.claim(maya, 'hi');
      await s.on('resolve', s.asker, { helped: [maya.userId] });
      if (how === 'report') await s.on('report', s.asker, { claimId: c });
      else {
        await block(s, s.asker, maya);
        await block(s, s.asker, maya, 'un');
      }
      await s.on('reopen', s.asker);
      const before = await line(s.asker, c);
      for (const what of ['claim', 'offer']) {
        const r = await s.on(what, maya, { note: 'still writing to you' });
        expect([r.status, r.body.error?.code]).toEqual([409, 'not_open']);
      }
      expect((await s.open(s.asker, c)).body.messages.map((m) => m.body)).toEqual(['hi']);
      expect(await line(s.asker, c)).toEqual(before);
    },
  );

  it('two blocks stand apart: one undone leaves the other', async () => {
    const s = await scene(['Maya']);
    const maya = s.others[0]!;
    const hidden = async () => (await s.list(maya)) === undefined;
    await block(s, maya, s.asker);
    await block(s, s.asker, maya);
    expect((await block(s, maya, s.asker, 'un')).status).toBe(200);
    expect(await hidden()).toBe(true);
    expect((await s.on('claim', maya)).status).toBe(403);
    expect((await block(s, maya, s.asker, 'un')).status).toBe(404);
    expect((await block(s, s.asker, maya, 'un')).status).toBe(200);
    expect(await hidden()).toBe(false);
    // and the other way round, the first to block last to undo
    await block(s, maya, s.asker);
    await block(s, s.asker, maya);
    await block(s, s.asker, maya, 'un');
    expect(await hidden()).toBe(true);
    await block(s, maya, s.asker, 'un');
    expect(await hidden()).toBe(false);
  });

  it('coming back counts as an offer, and without new words tells the asker nothing', async () => {
    const s = await scene(['Maya']);
    const maya = s.others[0]!;
    const c = await s.claim(maya, 'I know someone');
    await s.on('withdraw', maya);
    await s.read(s.asker, c);
    await s.claim(maya, 'I know someone');
    expect(await line(s.asker, c)).toMatchObject({
      unread: 0,
      state: 'active',
      last_text: 'Maya offered to help',
    });
    await s.on('withdraw', maya);
    await s.read(s.asker, c);
    await s.claim(maya);
    expect((await line(s.asker, c))!.unread).toBe(0);
    expect((await s.open(maya, c)).body.messages).toHaveLength(1);
    // new words are news
    await s.on('withdraw', maya);
    await s.read(s.asker, c);
    await s.claim(maya, 'Two people, in fact');
    expect((await line(s.asker, c))!.unread).toBe(1);
    // four offers so far, of the day's ten
    for (let i = 0; i < 6; i++) {
      await s.on('withdraw', maya);
      await s.claim(maya);
    }
    await s.on('withdraw', maya);
    const over = await s.on('claim', maya);
    expect([over.status, over.body.error.code]).toEqual([429, 'rate_limited']);
    expect((await s.list(maya))!.myClaim!.status).toBe('withdrawn');
  });

  it('holds the writer’s own row before it counts their day, so two at once cannot both pass', async () => {
    // the test database has one connection and cannot race; what makes the count safe is the order of these reads
    const said: string[] = [];
    const heard = (db: Db): Db => ({
      sql: (strings, ...values) => {
        said.push(strings.join('?'));
        return db.sql(strings, ...values);
      },
      query: (words, params) => {
        said.push(words);
        return db.query(words, params);
      },
      begin: (fn) => db.begin((tx) => fn(heard(tx))),
    });
    const s = await scene(['Maya'], { env: {}, db: heard(t.db) });
    const maya = s.others[0]!;
    const at = (re: RegExp) => said.findIndex((x) => re.test(x));
    const lock = /from orbit\.users where id = .* for (no key )?update/s;
    const order = (count: RegExp) => {
      expect(at(lock)).toBeGreaterThan(-1);
      expect(at(count)).toBeGreaterThan(at(lock));
      said.length = 0;
    };
    said.length = 0;
    const c = await s.claim(maya, 'hi');
    order(/count\(\*\)[\s\S]*from orbit\.group_bounty_claims\s+where user_id/);
    await s.send(maya, c, 'hello');
    order(/count\(\*\)[\s\S]*from orbit\.group_bounty_messages\s+where user_id/);
    await s.on('resolve', s.asker, { helped: [maya.userId], thanks: 'Thank you' });
    order(/count\(\*\)[\s\S]*from orbit\.group_bounty_messages\s+where user_id/);
  });
});

describe('the email someone away gets', () => {
  const mail = () => {
    const net = fakeNet((c) =>
      c.url.startsWith('https://api.resend.com/') ? jsonRes(200, { id: 'm' }) : undefined,
    );
    const sent = () =>
      net.calls
        .filter((c) => c.url.startsWith('https://api.resend.com/'))
        .map((c) => c.body as { to: string | string[]; subject: string; text: string; html: string });
    return { net, sent };
  };
  const env = { ...ALL_KEYS, resendKey: 'resend-placeholder' };
  const away = (who: Who, hours = 5) => t.db.sql`
    update orbit.sessions set created_at = now() - ${`${hours} hours`}::interval,
           last_used_at = now() - ${`${hours} hours`}::interval where user_id = ${who.userId}::uuid`;

  it('goes once for each unread stretch, names who and never what, and not while they are here', async () => {
    const { net, sent } = mail();
    const s = await scene(['Maya'], { env }, net);
    const maya = s.others[0]!;
    const c = await s.claim(maya, 'a secret note');
    expect(sent()).toHaveLength(0);
    await away(s.asker);
    await s.send(maya, c, 'a secret message');
    await s.send(maya, c, 'and another');
    expect(sent()).toHaveLength(1);
    const m = sent()[0]!;
    expect(m.subject).toBe('Maya wrote to you');
    expect(m.text).toContain(`/friends?chat=${c}`);
    expect(m.text + m.html).not.toContain('secret');
    expect(m.subject + m.text).not.toMatch(/[\u2014!]/);
    await s.read(s.asker, c);
    await s.send(maya, c, 'once more');
    expect(sent()).toHaveLength(2);
    // thanked, while away
    await away(maya);
    await s.on('resolve', s.asker, { helped: [maya.userId] });
    expect(sent()[2]!.subject).toBe('Dana says thanks');
  });

  it('is off by the setting and by a pause, and is at most three a day', async () => {
    const { net, sent } = mail();
    const s = await scene(['M1', 'M2', 'M3', 'M4'], { env }, net);
    await away(s.asker);
    const [m1, ...rest] = s.others as [Who, Who, Who, Who];
    const set = (bountyEmails: unknown) => s.call('/settings/profile', s.asker.token, { bountyEmails });
    expect((await set('no')).status).toBe(400);
    expect((await set(false)).status).toBe(200);
    const c = await s.claim(m1);
    expect(sent()).toHaveLength(0);
    expect((await set(true)).status).toBe(200);
    const pause = (v: string | null) => t.db.sql`
      update orbit.users set settings = settings || jsonb_build_object('quiet_until', ${v}::text)
       where id = ${s.asker.userId}::uuid`;
    await pause(new Date(Date.now() + DAY).toISOString());
    await s.send(m1, c, 'hi');
    expect(sent()).toHaveLength(0);
    await pause(null);
    await s.send(m1, c, 'hi again');
    for (const m of rest) await s.claim(m);
    expect(sent().map((x) => x.subject)).toEqual([
      'M1 wrote to you',
      'M2 can help you with your bounty',
      'M3 can help you with your bounty',
    ]);
  });

  it('the switch for the email about inviting friends is kept beside it, and only off is written down', async () => {
    const { net } = mail();
    const s = await scene([], { env }, net);
    const set = (friendsEmails: unknown) => s.call('/settings/profile', s.asker.token, { friendsEmails });
    const kept = async () =>
      (
        await t.db.sql<{ v: unknown }>`
          select settings->'friends_emails' as v from orbit.users where id = ${s.asker.userId}::uuid`
      )[0]!.v;
    expect((await set('no')).status).toBe(400);
    expect((await set(false)).status).toBe(200);
    expect(await kept()).toBe(false);
    expect((await set(true)).status).toBe(200);
    expect(await kept()).toBeNull();
  });

  it('the choice of which emails is kept beside it, all is not written down, and none stops these too', async () => {
    const { net, sent } = mail();
    const s = await scene(['Maya'], { env }, net);
    const set = (emails: unknown) => s.call('/settings/profile', s.asker.token, { emails });
    const kept = async () =>
      (
        await t.db.sql<{ v: unknown }>`
          select settings->'emails' as v from orbit.users where id = ${s.asker.userId}::uuid`
      )[0]!.v;
    expect((await set('some')).status).toBe(400);
    expect((await set('people')).status).toBe(200);
    expect(await kept()).toBe('people');
    expect((await set('all')).status).toBe(200);
    expect(await kept()).toBeNull();
    await set('none');
    await away(s.asker);
    await s.claim(s.others[0]!);
    expect(sent()).toHaveLength(0);
  });

  it('one that did not go does not use up the stretch', async () => {
    const { net, sent } = mail();
    const s = await scene(['Maya'], { env }, net);
    await away(s.asker);
    let down = true;
    net.use((c) => (down && c.url.startsWith('https://api.resend.com/') ? jsonRes(500, {}) : undefined));
    const c = await s.claim(s.others[0]!);
    down = false;
    const before = sent().length;
    await s.send(s.others[0]!, c, 'hello');
    expect(sent()).toHaveLength(before + 1);
  });
});

describe('an intro ask between the two', () => {
  async function withDan() {
    const s = await scene(['Maya', 'Leo']);
    const maya = s.others[0]!;
    const dan = await addPerson(t, maya.userId, {
      name: 'Sam Okafor',
      title: 'PM',
      org: 'Stripe',
      linkedinUrl: `https://www.linkedin.com/in/sam-okafor-${++n}`,
      email: `sam${n}@stripe.com`,
      score: 85,
    });
    await t.db.sql`insert into orbit.tie_labels (user_id, person_id, closeness)
                   values (${maya.userId}::uuid, ${dan}::uuid, 5)`;
    await refreshFriendShares(t.db, maya.userId, new Date());
    const c = await s.claim(maya, 'I know Sam');
    const asked = await s.call<{ ask: { id: string } }>('/friends/asks', s.asker.token, {
      friendUserId: maya.userId,
      targetPersonId: dan,
      note: 'Fifteen minutes, please.',
    });
    expect(asked.status).toBe(200);
    return { s, maya, c, askId: asked.body.ask.id };
  }

  it('leaves a line that leads to it; the forward counts as help and the bounty stays open', async () => {
    const { s, maya, c, askId } = await withDan();
    const chat = (await s.open(maya, c)).body;
    expect(chat.messages[1]).toMatchObject({
      kind: 'system',
      body: 'Dana asked for an intro to Sam Okafor',
      askId,
      mine: false,
      userId: null,
    });
    expect((await line(maya, c))!.unread).toBe(1);
    expect((await s.open(s.asker, c)).body.other.shares).toBe(1);
    await s.call(`/friends/asks/${askId}/respond`, maya.token, { action: 'forward' });
    expect((await s.list(s.asker))!).toMatchObject({ status: 'open', claims: [{ status: 'helped' }] });
    expect(await line(s.asker, c)).toMatchObject({ last_text: 'Maya forwarded your note', unread: 2 });
    // and the older browser can still choose them and finish
    expect((await s.on('pick', s.asker, { helperUserId: maya.userId })).body.bounty.status).toBe('claimed');
    expect((await s.on('done', s.asker)).body.bounty).toMatchObject({
      status: 'done',
      helper: { userId: maya.userId },
    });
  });

  it('closes the bounty when they were chosen, and the others hear it', async () => {
    const { s, maya, askId } = await withDan();
    const other = await s.claim(s.others[1]!);
    await s.on('pick', s.asker, { helperUserId: maya.userId });
    await s.call(`/friends/asks/${askId}/respond`, maya.token, { action: 'forward' });
    expect((await s.list(s.asker))!).toMatchObject({ status: 'done', helpers: [{ userId: maya.userId }] });
    expect((await line(s.others[1]!, other))!.state).toBe('closed');
  });
});

describe('what stood before claims', () => {
  it('a row the older server wrote while both ran is carried over with the next move in its group', async () => {
    const s = await scene(['Maya', 'Leo']);
    const [maya, leo] = s.others as [Who, Who];
    await t.db.sql`insert into orbit.group_bounty_offers (bounty_id, user_id, note) values
      (${s.id}::uuid, ${maya.userId}::uuid, 'old words'), (${s.id}::uuid, ${leo.userId}::uuid, '')`;
    await t.db.sql`update orbit.group_bounties set status = 'claimed', helper_user_id = ${maya.userId}::uuid,
                    claimed_at = now() where id = ${s.id}::uuid`;
    // reading carries nothing over: a read writes nothing
    await s.list(s.asker);
    const [untouched] = await t.db.sql<{ status: string; claims: number }>`
      select status, (select count(*) from orbit.group_bounty_claims c where c.bounty_id = b.id)::int as claims
        from orbit.group_bounties b where b.id = ${s.id}::uuid`;
    expect(untouched).toEqual({ status: 'claimed', claims: 0 });
    // any move in the group does
    expect((await s.on('edit', s.asker, { reward: 25 })).status).toBe(200);
    const mine = (await s.list(s.asker))!;
    expect(mine).toMatchObject({ status: 'claimed', claimCount: 2, helper: { userId: maya.userId } });
    expect(mine.claims!.every((c) => c.unread === 0)).toBe(true);
    const [stored] = await t.db.sql<{ status: string }>`
      select status from orbit.group_bounties where id = ${s.id}::uuid`;
    expect(stored!.status).toBe('open');
    const a = mine.claims!.find((c) => c.helper.userId === maya.userId)!.id;
    expect((await s.open(maya, a)).body.messages.map((m) => m.body)).toEqual(['old words']);
    // one who steps back is not brought back by their old offer
    await s.on('withdraw', leo);
    expect((await s.list(s.asker))!.claimCount).toBe(1);
    expect((await s.on('done', s.asker)).body.bounty.status).toBe('done');
  });

  it('the urgency migration keeps the level an open bounty shows, and never undoes one that was set', async () => {
    const file = '20270131_orbit_bounty_urgency.sql';
    const old = await freshDb(migrationFiles().filter((f) => f < file));
    try {
      const me = await makeUser(old.db, { email: 'u@example.com' });
      const rows = [
        ['a', 48, 'open'],
        ['b', 20, 'open'],
        ['c', 1, 'open'],
        ['d', 50, 'cancelled'],
      ] as const;
      for (const [ask, reward, status] of rows)
        await old.db
          .sql`insert into orbit.group_bounties (group_slug, user_id, ask, reward, status, expires_at)
          values (${slug}, ${me}::uuid, ${ask}, ${reward}, ${status}, now() + interval '9 days')`;
      const levels = async () =>
        (await old.db.sql<{ urgency: number }>`select urgency from orbit.group_bounties order by ask`).map(
          (r) => r.urgency,
        );
      await old.pg.exec(migrationSql(file));
      expect(await levels()).toEqual([5, 2, 1, 3]);
      await old.db.sql`update orbit.group_bounties set urgency = 1 where ask = 'a'`;
      await old.pg.exec(migrationSql(file));
      expect(await levels()).toEqual([1, 2, 1, 3]);
    } finally {
      await old.pg.close();
    }
  }, 120_000);

  it('the migration makes each old offer a claim by where its bounty stood, twice over with the same result', async () => {
    const all = migrationFiles();
    const file = '20270129_orbit_bounty_claims.sql';
    const old = await freshDb(all.filter((f) => f < file));
    try {
      const asker = await makeUser(old.db);
      const picked = await makeUser(old.db);
      const other = await makeUser(old.db);
      for (const status of ['open', 'claimed', 'done', 'cancelled', 'expired']) {
        const helper = status === 'open' ? null : picked;
        const [b] = await old.db.sql<{ id: string }>`
          insert into orbit.group_bounties (group_slug, user_id, ask, reward, status, helper_user_id, claimed_at,
                                            done_at, expires_at)
          values ('stanford', ${asker}::uuid, ${status}, 10, ${status}, ${helper}::uuid,
                  ${helper ? new Date() : null}::timestamptz, ${status === 'done' ? new Date() : null}::timestamptz,
                  now() + interval '5 days') returning id`;
        await old.db.sql`insert into orbit.group_bounty_offers (bounty_id, user_id, note)
          values (${b!.id}::uuid, ${picked}::uuid, 'mine'), (${b!.id}::uuid, ${other}::uuid, '')`;
      }
      for (let i = 0; i < 2; i++) await old.pg.exec(migrationSql(file));
      const rows = await old.db.sql<{ ask: string; picked: boolean; status: string; why: string | null }>`
        select b.ask, c.user_id = ${picked}::uuid as picked, c.status, c.closed_reason as why
          from orbit.group_bounty_claims c join orbit.group_bounties b on b.id = c.bounty_id order by 1, 2 desc`;
      expect(rows.map((r) => [r.ask, r.picked, r.status, r.why])).toEqual([
        ['cancelled', true, 'closed', 'cancelled'],
        ['cancelled', false, 'closed', 'cancelled'],
        ['claimed', true, 'active', null],
        ['claimed', false, 'active', null],
        ['done', true, 'helped', null],
        ['done', false, 'closed', 'resolved'],
        ['expired', true, 'closed', 'expired'],
        ['expired', false, 'closed', 'expired'],
        ['open', true, 'active', null],
        ['open', false, 'active', null],
      ]);
      const [m] = await old.db.sql<{ n: number }>`select count(*)::int as n from orbit.group_bounty_messages`;
      expect(m!.n).toBe(5);
      const lines = await old.db.sql<{ unread: number }>`select unread from orbit.bounty_chats`;
      expect(lines).toHaveLength(8);
      expect(lines.every((l) => l.unread === 0)).toBe(true);
    } finally {
      await old.pg.close();
    }
  }, 120_000);
});
