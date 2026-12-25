/**
 * Bounties and their chats, the browser's side (plan 52): the unread count from the lines the pull brought, a move that
 * shows at once and is put back when it is refused, and a chat whose messages are kept, sent once and marked when they
 * did not go. Everything runs against the fake orbit-api, which keeps the server's rules.
 */
import { BOUNTY_CLAIMS_MAX, type Bounty, bountyOrder, neededWords, type User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nearDays } from '../components/friends/BountyForm';
import { db, wipeDatabase } from '../db/schema';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { seedBounty } from '../test/fakeBounties';
import { ME, member } from '../test/fakeCommunity';
import { actAs, type FakeOrbitApi, pullBountyChats, withSchoolGroup } from '../test/fakeOrbitApi';
import {
  bountyState,
  expected,
  listed,
  listsBehind,
  loadGroupBounties,
  loadMyBounties,
  postBounty,
  pressBounty,
  resetBountiesForTests,
} from './bounties';
import {
  bountyDraft,
  bountyLines,
  bountyThreads,
  catchUpBountyLines,
  earlierMessages,
  keepBountyDraft,
  readBountyChat,
  rememberChat,
  resetBountyChatsForTests,
  sendBountyMessage,
  threadIn,
  unreadBountyChats,
} from './bountyChats';
import { flushQueue, pullNow } from './serverSync';

const slug = 'stanford' as const;
const LEO = member('u_stanford_1', 'Leo Marchetti');
const DANA = member('u_stanford_2', 'Dana Whitfield');
let api: FakeOrbitApi;
let user: User;

beforeEach(async () => {
  await wipeDatabase();
  resetBountiesForTests();
  resetBountyChatsForTests();
  ({ api, user } = await signInToFakeApi());
  withSchoolGroup(api, slug, {
    joined: true,
    members: [{ name: LEO.name, shares: 5 }, { name: DANA.name }],
  });
});
afterEach(async () => {
  await flushQueue().catch(() => undefined);
  await leaveFakeApi();
});

const world = () => api.state.community;
const mine = (claims: Parameters<typeof seedBounty>[2] = []) =>
  seedBounty(world(), { slug, ask: 'A PM at Stripe', author: ME }, claims);
const theirs = (claims: Parameters<typeof seedBounty>[2] = []) =>
  seedBounty(world(), { slug, ask: 'A designer at Figma', author: LEO }, claims);
const shown = (id: string): Bounty => bountyState.get().byId[id]!;
const thread = (claimId: string) => {
  const t = threadIn(bountyThreads.get(), user, claimId);
  if (!t || !('messages' in t)) throw new Error('not open');
  return t;
};

describe('unread, from the lines in Dexie', () => {
  it('counts chats, not messages, and only this student’s; opening one clears it here and on the server', async () => {
    const b = mine([
      { helper: LEO, note: 'I can ask', unread: 3 },
      { helper: DANA, note: 'Me too', unread: 1 },
    ]);
    pullBountyChats(api);
    await pullNow(user.id);
    await db.bountyChats.put({ ...(await db.bountyChats.toCollection().first())!, id: 'x', userId: 'other' });
    expect(await unreadBountyChats(user.id)).toBe(2);
    await readBountyChat(b.claims[0]!.id);
    expect(await unreadBountyChats(user.id)).toBe(1);
    expect(b.claims[0]!.unread.asker).toBe(0);
  });

  it('a chat no list shows any more is not counted: nothing could clear it', async () => {
    const b = mine([{ helper: LEO, note: 'I can ask', unread: 1 }]);
    pullBountyChats(api);
    await pullNow(user.id);
    expect(await unreadBountyChats(user.id)).toBe(1);
    await loadMyBounties(user);
    await pressBounty(user, shown(b.id), { move: 'cancel', id: b.id });
    await pullNow(user.id);
    expect(await unreadBountyChats(user.id)).toBe(0);
  });

  it('a chat read while its first answer is on the way stays read', async () => {
    const b = mine([{ helper: LEO, note: 'I can ask', unread: 1 }]);
    pullBountyChats(api);
    await pullNow(user.id);
    await Promise.all([rememberChat(user, b.claims[0]!.id), readBountyChat(b.claims[0]!.id)]);
    expect(await unreadBountyChats(user.id)).toBe(0);
  });

  it('a mark that did not go leaves the chat unread', async () => {
    const b = mine([{ helper: LEO, note: 'I can ask', unread: 1 }]);
    pullBountyChats(api);
    await pullNow(user.id);
    world().refuseOnce = { route: '/read', status: 500, code: 'x', message: 'no' };
    await readBountyChat(b.claims[0]!.id);
    expect(await unreadBountyChats(user.id)).toBe(1);
  });

  it('a browser whose pull moved past the lines asks for them by name, once', async () => {
    mine([{ helper: LEO, note: 'I can ask', unread: 1 }]);
    pullBountyChats(api);
    await db.kv.put({ key: 'x', value: 1 });
    await catchUpBountyLines(user);
    expect((await bountyLines(user.id)).size).toBe(1);
    const calls = api.routes().filter((r) => r === '/sync/pull').length;
    await catchUpBountyLines(user);
    expect(api.routes().filter((r) => r === '/sync/pull')).toHaveLength(calls);
  });
});

describe('a press on a bounty', () => {
  it('an offer stands at once, everywhere it is listed, and is put back with the reason when refused', async () => {
    const b = theirs();
    await Promise.all([loadGroupBounties(user, slug), loadMyBounties(user)]);
    world().refuseOnce = {
      route: '/claim',
      status: 409,
      code: 'full',
      message: 'Eight people are already helping.',
    };
    const pressed = pressBounty(user, shown(b.id), { move: 'claim', id: b.id, note: 'I know one' });
    expect(shown(b.id).myClaim?.status).toBe('active');
    expect(bountyState.get().helping).toEqual([b.id]);
    expect(await pressed).toBe('Eight people are already helping.');
    expect(shown(b.id).myClaim).toBeUndefined();
    expect(bountyState.get().helping).toEqual([]);
    expect(
      await pressBounty(user, shown(b.id), { move: 'claim', id: b.id, note: 'I know one' }),
    ).toBeUndefined();
    expect(b.claims[0]!.messages.map((m) => [m.kind, m.body])).toEqual([['note', 'I know one']]);
  });

  it('what a press shows is what the server then answers, for every move', async () => {
    const b = mine([
      { helper: LEO, note: 'a' },
      { helper: DANA, note: 'b' },
    ]);
    await Promise.all([loadGroupBounties(user, slug), loadMyBounties(user)]);
    const look = (x: Bounty) => ({
      status: x.status,
      count: x.claimCount,
      claims: x.claims?.map((c) => c.status),
      helpers: x.helpers?.map((h) => h.name),
      canReopen: !!x.canReopen,
      extendsLeft: x.extendsLeft,
      bio: x.bio,
      reward: x.reward,
      neededBy: x.neededBy,
    });
    for (const m of [
      { move: 'edit', id: b.id, change: { bio: 'Why', reward: 33 } },
      { move: 'extend', id: b.id },
      { move: 'pass', id: b.id, helperUserId: LEO.userId },
      { move: 'pass', id: b.id, helperUserId: LEO.userId, undo: true },
    ] as const) {
      const guess = look(expected(shown(b.id), m));
      expect(await pressBounty(user, shown(b.id), m)).toBeUndefined();
      expect(look(shown(b.id)), m.move).toEqual(guess);
    }
    expect(
      await pressBounty(user, shown(b.id), {
        move: 'resolve',
        id: b.id,
        helped: [DANA.userId],
        thanks: 'Ta',
      }),
    ).toBeUndefined();
    expect(look(shown(b.id))).toMatchObject({
      status: 'done',
      claims: ['closed', 'helped'],
      helpers: [DANA.name],
      canReopen: true,
    });
    expect(b.claims[1]!.messages.at(-1)).toMatchObject({ kind: 'thanks', body: 'Ta' });
    expect(b.claims[0]!.messages.at(-1)!.kind).toBe('note');
    expect(await pressBounty(user, shown(b.id), { move: 'reopen', id: b.id })).toBeUndefined();
    expect(look(shown(b.id))).toMatchObject({ status: 'open', claims: ['active', 'active'] });
  });

  it('withdraw and offer again keeps the one chat; a passed helper cannot come back alone', async () => {
    const b = theirs([{ helper: ME, note: 'I know one' }]);
    await loadMyBounties(user);
    const id = b.claims[0]!.id;
    await pressBounty(user, shown(b.id), { move: 'withdraw', id: b.id });
    expect(shown(b.id)).toMatchObject({ offered: false, myClaim: { id, status: 'withdrawn' } });
    await pressBounty(user, shown(b.id), { move: 'claim', id: b.id, note: 'Back again' });
    expect(shown(b.id).myClaim).toEqual({ id, status: 'active' });
    expect(b.claims).toHaveLength(1);
    actAs(api, LEO, '/friends/groups/bounty/pass', { slug, id: b.id, helperUserId: 'me' });
    expect(await pressBounty(user, shown(b.id), { move: 'claim', id: b.id })).toBe(
      'They went another way on this one.',
    );
  });

  it('a new one is on top of both lists', async () => {
    await Promise.all([loadGroupBounties(user, slug), loadMyBounties(user)]);
    expect(await postBounty(user, slug, { ask: 'Anyone at Ramp', reward: 5 })).toBeUndefined();
    const s = bountyState.get();
    expect(listed(s, s.asked)[0]!.ask).toBe('Anyone at Ramp');
    expect(s.groups[slug]).toEqual(s.asked);
  });

  it('knows when the pull says more than the lists: a new helper, not a new message', async () => {
    const b = mine([{ helper: LEO, note: 'a' }]);
    await loadMyBounties(user);
    const lines = async () => {
      await pullNow(user.id);
      return [...(await bountyLines(user.id)).values()];
    };
    actAs(api, LEO, '/friends/bounties/chat/send', { claimId: b.claims[0]!.id, body: 'hi', clientId: 'c1' });
    expect(listsBehind(bountyState.get(), await lines())).toBe(false);
    actAs(api, DANA, '/friends/groups/bounty/claim', { slug, id: b.id, note: 'b' });
    expect(listsBehind(bountyState.get(), await lines())).toBe(true);
    await loadMyBounties(user);
    expect(listsBehind(bountyState.get(), await lines())).toBe(false);
  });

  it('nine offers are one too many', () => {
    const b = theirs(
      Array.from({ length: BOUNTY_CLAIMS_MAX }, (_, i) => ({ helper: member(`h${i}`, `H ${i}`), note: 'x' })),
    );
    expect(() => actAs(api, DANA, '/friends/groups/bounty/claim', { slug, id: b.id })).toThrow(/full/);
  });
});

describe('a chat', () => {
  it('shows a message at once, keeps a refused one with its reason, and sends that same one again', async () => {
    const b = mine([{ helper: LEO, note: 'I can ask' }]);
    const id = b.claims[0]!.id;
    await rememberChat(user, id);
    world().refuseOnce = {
      route: '/send',
      status: 500,
      code: 'internal',
      message: 'Something went wrong.',
    };
    const going = sendBountyMessage(user, id, ' Could you? ');
    expect(thread(id).messages.at(-1)).toMatchObject({ body: 'Could you?', mine: true, state: 'going' });
    expect(await going).toBe(false);
    const refused = thread(id).messages.at(-1)!;
    expect(refused).toMatchObject({ state: 'refused', final: false });
    expect(refused.reason).toContain('Something went wrong.');
    expect(await sendBountyMessage(user, id, refused.body, refused.clientId)).toBe(true);
    expect(await sendBountyMessage(user, id, refused.body, refused.clientId)).toBe(true);
    expect(b.claims[0]!.messages).toHaveLength(2);
    expect(thread(id).messages.map((m) => m.state)).toEqual([undefined, undefined]);
    expect((await bountyLines(user.id)).get(id)).toMatchObject({ lastText: 'Could you?', lastMine: true });
  });

  it('the day’s limit and a closed chat are said as they are, and are not offered again', async () => {
    const b = mine([{ helper: LEO, note: 'I can ask' }]);
    const id = b.claims[0]!.id;
    await rememberChat(user, id);
    world().refuseOnce = {
      route: '/send',
      status: 429,
      code: 'rate_limited',
      message: 'At most 60 messages a day. Come back tomorrow.',
    };
    expect(await sendBountyMessage(user, id, 'One more')).toBe(false);
    expect(thread(id).messages.at(-1)).toMatchObject({
      state: 'refused',
      reason: 'At most 60 messages a day. Come back tomorrow.',
      final: true,
    });
    // too fast for a minute passes, so it can go again
    world().refuseOnce = { route: '/send', status: 429, code: 'rate_limited', message: 'too many requests' };
    await sendBountyMessage(user, id, 'And this');
    expect(thread(id).messages.at(-1)).toMatchObject({ state: 'refused', final: false });
    actAs(api, LEO, '/friends/groups/bounty/withdraw', { slug, id: b.id });
    await sendBountyMessage(user, id, 'Still there?');
    expect(thread(id).messages.at(-1)).toMatchObject({ body: 'Still there?', state: 'refused', final: true });
  });

  it('a day’s limit on offers is said on the card too', async () => {
    const b = theirs();
    await loadGroupBounties(user, slug);
    const message = 'At most 20 offers a day. Come back tomorrow.';
    world().refuseOnce = { route: '/claim', status: 429, code: 'rate_limited', message };
    expect(await pressBounty(user, shown(b.id), { move: 'claim', id: b.id })).toBe(message);
  });

  it('a message that came before the student’s own is still read after it', async () => {
    const b = mine([{ helper: LEO, note: 'I can ask' }]);
    const id = b.claims[0]!.id;
    await rememberChat(user, id);
    actAs(api, LEO, '/friends/bounties/chat/send', { claimId: id, body: 'One thing first', clientId: 'l1' });
    await sendBountyMessage(user, id, 'Go on');
    await rememberChat(user, id);
    expect(thread(id).messages.map((m) => m.body)).toEqual(['I can ask', 'One thing first', 'Go on']);
  });

  it('reads the ones before on request, and says why a chat is closed', async () => {
    const at = (i: number) => new Date(Date.UTC(2026, 9, 1, 0, i)).toISOString();
    const b = mine([
      {
        helper: LEO,
        note: 'm0',
        at: at(0),
        messages: Array.from({ length: 70 }, (_, i) => ({
          from: 'helper' as const,
          text: `m${i + 1}`,
          at: at(i + 1),
        })),
      },
    ]);
    const id = b.claims[0]!.id;
    await rememberChat(user, id);
    expect(thread(id)).toMatchObject({ more: true, canWrite: true });
    expect(thread(id).messages[0]!.body).toBe('m21');
    await earlierMessages(user, id);
    expect(thread(id).messages[0]!.body).toBe('m0');
    expect(thread(id).more).toBe(false);
    actAs(api, LEO, '/friends/groups/bounty/withdraw', { slug, id: b.id });
    expect(await sendBountyMessage(user, id, 'Still there?')).toBe(false);
    await rememberChat(user, id);
    expect(thread(id)).toMatchObject({ canWrite: false, why: 'withdrawn' });
  });

  it('nobody else’s chat opens', async () => {
    const b = theirs([{ helper: DANA, note: 'private' }]);
    await rememberChat(user, b.claims[0]!.id);
    expect(threadIn(bountyThreads.get(), user, b.claims[0]!.id)).toEqual({
      failed: 'That chat is not here.',
    });
  });

  it('keeps what was being written, for each chat', async () => {
    await keepBountyDraft(user, 'a', 'half a thought');
    expect(await bountyDraft(user, 'a')).toBe('half a thought');
    expect(await bountyDraft(user, 'b')).toBe('');
    await keepBountyDraft(user, 'a', ' ');
    expect(await bountyDraft(user, 'a')).toBe('');
  });
});

describe('the needed-by day', () => {
  it('turns at midnight, not a day after', () => {
    const late = new Date(2026, 9, 6, 23, 59);
    const next = new Date(2026, 9, 7, 0, 1);
    expect(neededWords('2026-10-06', late)).toEqual({ label: 'today', soon: true, passed: false });
    expect(neededWords('2026-10-06', next)).toEqual({ label: 'was by Oct 6', soon: false, passed: true });
    expect(neededWords('2026-10-09', late)?.soon).toBe(false);
    expect(neededWords('2026-10-09', next)?.label).toBe('2 days left');
  });

  it('sorts open ones by the day, a passed day as none, done last', () => {
    const now = new Date(2026, 9, 6, 12);
    const row = (id: string, neededBy?: string, status = 'open', h = 1) => ({
      id,
      status,
      neededBy,
      createdAt: new Date(now.getTime() - h * 3_600_000).toISOString(),
    });
    const list = [
      row('done', undefined, 'done', 0),
      row('passed', '2026-10-01', 'open', 9),
      row('none'),
      row('far', '2026-10-20'),
      row('near', '2026-10-08'),
    ];
    expect(list.sort((a, b) => bountyOrder(a, b, now)).map((x) => x.id)).toEqual([
      'near',
      'far',
      'none',
      'passed',
      'done',
    ]);
  });

  it('This week is its Friday, and its Sunday once Friday is here', () => {
    expect(nearDays(new Date(2026, 9, 6, 12))).toEqual({ week: '2026-10-09', two: '2026-10-20' });
    expect(nearDays(new Date(2026, 9, 9, 12)).week).toBe('2026-10-11');
    expect(nearDays(new Date(2026, 9, 11, 12)).week).toBe('2026-10-16');
  });
});
