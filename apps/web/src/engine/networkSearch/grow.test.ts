import type { SchoolGroup } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { keepAnswer } from '../../lib/lastAnswer';
import type { Today } from '../orbiGoals';

const fake = vi.hoisted(() => ({
  account: true,
  listGroups: vi.fn(),
  readToday: vi.fn(),
  realToday: (() => {}) as (...args: never[]) => unknown,
}));
vi.mock('../friends', async (orig) => ({
  ...(await orig<typeof import('../friends')>()),
  friendsAvailable: () => fake.account,
  listGroups: fake.listGroups,
}));
vi.mock('../orbiGoals', async (orig) => {
  const real = await orig<typeof import('../orbiGoals')>();
  fake.realToday = real.readToday;
  return { ...real, readToday: fake.readToday };
});

import {
  GROW_ANY_MS,
  GROW_SAME_KIND_MS,
  type GrowAsk,
  type GrowFacts,
  type GrowGoal,
  type GrowGroup,
  growFacts,
  markGrowSaid,
  pickGrow,
  readGrowSaid,
  resetGrowForTests,
} from './grow';

// a Wednesday
const NOW = new Date('2026-11-18T12:00:00.000Z');
const ms = NOW.getTime();

const school: GrowGroup = {
  slug: 'northmoor',
  name: 'Northmoor University',
  short: 'Northmoor',
  people: 1234,
  members: 9,
  proof: 'email',
  yours: true,
  open: false,
};
const open: GrowGroup = {
  ...school,
  slug: 'kitefolk',
  name: 'Kite Builders',
  short: 'Kites',
  proof: 'open',
  open: true,
};
const left: GrowGoal = { state: 'left', name: 'Messages to new people', did: 1, of: 3, share: 1 / 3 };

const facts = (over: Partial<GrowFacts> = {}): GrowFacts => ({
  account: true,
  groupsKnown: true,
  goal: { state: 'unknown' },
  said: { at: {} },
  ...over,
});
const ask = (over: Partial<GrowAsk> = {}): GrowAsk => ({
  fit: 1,
  through: 0,
  enough: 5,
  now: NOW,
  conversationId: 'c1',
  ...over,
});
const kind = (f: Partial<GrowFacts>, a: Partial<GrowAsk> = {}) => pickGrow(facts(f), ask(a))?.kind;
const say = (f: Partial<GrowFacts>) => pickGrow(facts(f), ask())?.say;

describe('pickGrow: when', () => {
  const all = { group: school, sharing: 0, goal: left };

  it('says nothing when enough people were found, the ones through friends counted in', () => {
    expect(kind(all, { fit: 5 })).toBeUndefined();
    expect(kind(all, { fit: 2, through: 3 })).toBeUndefined();
    expect(kind(all, { fit: 2, through: 2 })).toBe('group');
  });

  it('says one thing in a conversation', () => {
    const said = { at: {}, conversationId: 'c1' };
    expect(kind({ ...all, said })).toBeUndefined();
    expect(kind({ ...all, said }, { conversationId: 'c2' })).toBe('group');
    // no conversation named on either side is not the same conversation
    expect(kind({ ...all, said: { at: {} } }, { conversationId: undefined })).toBe('group');
  });

  it('stays quiet for a few hours after any suggestion', () => {
    expect(kind({ ...all, said: { at: {}, lastAt: ms - GROW_ANY_MS + 1 } })).toBeUndefined();
    expect(kind({ ...all, said: { at: {}, lastAt: ms - GROW_ANY_MS } })).toBe('group');
  });

  it('moves on to the next one while a kind was said in the last days', () => {
    const lately = ms - GROW_SAME_KIND_MS + 1;
    expect(kind({ ...all, said: { at: { group: lately } } })).toBe('friends');
    expect(kind({ ...all, said: { at: { group: lately, friends: lately } } })).toBe('goals');
    expect(kind({ ...all, said: { at: { group: lately, friends: lately, goals: lately } } })).toBeUndefined();
    expect(kind({ ...all, said: { at: { group: ms - GROW_SAME_KIND_MS } } })).toBe('group');
  });
});

describe('pickGrow: which', () => {
  it("puts the school's own group first, then friends, then an open group, then goals", () => {
    expect(kind({ group: school, sharing: 0, goal: left })).toBe('group');
    expect(kind({ group: open, sharing: 0, goal: left })).toBe('friends');
    expect(kind({ group: open, goal: left })).toBe('group');
    expect(kind({ goal: left })).toBe('goals');
    expect(kind({})).toBeUndefined();
  });

  it('puts goals before an open group once people share with them, never before their school', () => {
    expect(kind({ group: open, sharing: 2, goal: left })).toBe('goals');
    expect(kind({ group: open, sharing: 2, goal: { state: 'done' } })).toBe('group');
    expect(kind({ group: school, sharing: 2, goal: left })).toBe('group');
  });

  it('puts any group first when the ask names a school', () => {
    expect(kind({ group: open, sharing: 0, goal: left }, { school: true })).toBe('group');
    expect(kind({ group: open, sharing: 2, goal: left }, { school: true })).toBe('group');
    expect(kind({ sharing: 0, goal: left }, { school: true })).toBe('friends');
  });

  it('takes a group that is neither theirs nor open as the open kind, after friends', () => {
    const other = { ...school, yours: false };
    expect(kind({ group: other, sharing: 0 })).toBe('friends');
    expect(kind({ group: other })).toBe('group');
  });

  it('never takes unknown for zero', () => {
    expect(kind({})).toBeUndefined();
    expect(kind({ friends: 0 })).toBe('friends');
    expect(kind({ sharing: 0 })).toBe('friends');
    expect(kind({ friends: 2 })).toBeUndefined();
    // classmates share, so they are not alone
    expect(kind({ sharing: 3, friends: 0 })).toBeUndefined();
    expect(kind({ group: school, groupsKnown: false })).toBeUndefined();
  });

  it('offers only goals without an account', () => {
    expect(kind({ account: false, group: school, sharing: 0, goal: left })).toBe('goals');
    expect(kind({ account: false, group: school, sharing: 0 }, { school: true })).toBeUndefined();
  });

  it('brings up goals only when none is set or something is left', () => {
    const states = ['unknown', 'off', 'done', 'unset'] as const;
    expect(states.map((state) => kind({ goal: { state } }))).toEqual([
      undefined,
      undefined,
      undefined,
      'goals',
    ]);
    expect(kind({ goal: left })).toBe('goals');
  });
});

describe('pickGrow: the words', () => {
  const CASES: [string, Partial<GrowFacts>, string][] = [
    [
      'a school group they can walk into',
      { group: school },
      'The Northmoor group on Orbit would add about 1,200 people to your searches, and your school email already gets you in.',
    ],
    [
      'a school group with few people',
      { group: { ...school, people: 19 } },
      "The Northmoor group on Orbit would add its members' people to your searches, and your school email already gets you in.",
    ],
    [
      'a school group that needs the school email',
      { group: { ...school, proof: 'none' } },
      "Joining the Northmoor group on Orbit with your school email would add its members' people to your searches.",
    ],
    [
      'an open group',
      { group: open },
      "The Kite Builders group on Orbit is open to join, and its members' people would show up in your searches.",
    ],
    ['friends', { sharing: 0 }, 'Adding a friend or two on Orbit puts their people in your searches too.'],
    [
      'no goal yet',
      { goal: { state: 'unset' } },
      'Setting a small daily goal in Goals is the steady way to grow who you can reach.',
    ],
    [
      'a goal with numbers',
      { goal: left },
      "You are at 1 of 3 on today's goal, and finishing it is how lists like this get longer.",
    ],
    [
      'a goal without numbers',
      { goal: { state: 'left', share: 0.5 } },
      "Today's goal is still open, and finishing it is how lists like this get longer.",
    ],
  ];

  it.each(CASES)('%s', (_, f, words) => {
    expect(say(f)).toBe(words);
    expect(words).not.toMatch(/[—–!?]/);
    // one sentence
    expect(words.match(/\./g)).toHaveLength(1);
  });

  it('either sign of an open group is enough', () => {
    expect(say({ group: { ...open, open: false } })).toContain('is open to join');
    expect(say({ group: { ...open, proof: 'none' } })).toContain('is open to join');
  });

  it.each([
    [20, '20'],
    [99, '90'],
    [100, '100'],
    [149, '100'],
    [999, '950'],
    [1000, '1,000'],
    [12_399, '12,300'],
  ])('rounds %i people down to %s', (people, n) => {
    expect(say({ group: { ...school, people } })).toContain(`about ${n} people`);
  });

  it('leads to the page where it is done, with the facts', () => {
    const of = (f: Partial<GrowFacts>) => {
      const s = pickGrow(facts(f), ask())!;
      return [s.href, s.facts];
    };
    expect(of({ group: school })).toEqual(['/friends', { group: 'Northmoor', people: 1234, proof: 'email' }]);
    expect(of({ sharing: 0 })).toEqual(['/friends', { friends: 0 }]);
    expect(of({ goal: { state: 'unset' } })).toEqual(['/settings/goals', { goalSet: false }]);
    expect(of({ goal: left })).toEqual([
      '/settings/goals',
      { goalSet: true, name: 'Messages to new people', did: 1, of: 3 },
    ]);
  });
});

describe('growFacts', () => {
  const user = {
    id: 'u_grow',
    email: 'wren@northmoor.test',
    school: 'Northmoor University',
    timezone: 'UTC',
  };
  const group = (g: GrowGroup, over: Partial<SchoolGroup> = {}): SchoolGroup =>
    ({ ...g, joined: false, connections: 0, faces: [], ...over }) as SchoolGroup;
  const read = (over: Partial<Parameters<typeof growFacts>[1]> = {}) =>
    growFacts(user, { now: NOW, ...over });
  const setGoal = (over: object = {}) =>
    localStorage.setItem(
      `orbit:goal:${user.id}`,
      JSON.stringify({
        reasons: ['work'],
        acts: [{ k: 'write', n: 3 }],
        days: [0, 1, 2, 3, 4],
        setAt: '2026-11-02T12:00:00.000Z',
        ...over,
      }),
    );

  beforeEach(async () => {
    await wipeDatabase();
    localStorage.clear();
    resetGrowForTests();
    fake.account = true;
    fake.listGroups.mockReset().mockResolvedValue({ ok: true, value: [group(open), group(school)] });
    fake.readToday.mockReset().mockImplementation(fake.realToday as never);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses the groups the Friends page kept, with no call', async () => {
    keepAnswer(`friends:${user.id}`, { pending: [], groups: [group(open), group(school)] });
    const f = await read();
    expect(f).toMatchObject({ account: true, groupsKnown: true });
    // their school's comes before the open one
    expect(f.group).toEqual(school);
    expect(fake.listGroups).not.toHaveBeenCalled();
  });

  it('asks the server when the page kept none, or the empty list of a failed read, and once in ten minutes', async () => {
    keepAnswer(`friends:${user.id}`, { pending: [], groups: [] });
    expect((await read()).group?.slug).toBe('northmoor');
    await read({ now: new Date(ms + 9 * 60_000) });
    expect(fake.listGroups).toHaveBeenCalledTimes(1);
    await read({ now: new Date(ms + 11 * 60_000) });
    expect(fake.listGroups).toHaveBeenCalledTimes(2);
  });

  it('picks an open group when their own is joined, never another school, and none when all are joined', async () => {
    const other = group({ ...school, slug: 'eastvale', yours: false });
    const keep = (groups: SchoolGroup[]) => keepAnswer(`friends:${user.id}`, { pending: [], groups });
    keep([other, group(school, { joined: true }), group(open)]);
    expect((await read()).group?.slug).toBe('kitefolk');
    keep([other]);
    expect(await read()).toMatchObject({ groupsKnown: true, group: undefined });
    keep([group(school, { joined: true }), group(open, { joined: true })]);
    expect(await read()).toMatchObject({ groupsKnown: true, group: undefined });
  });

  it('does not know the groups when the server fails, throws, is slow or the reply was stopped', async () => {
    fake.listGroups.mockResolvedValueOnce({ ok: false, reason: 'network', message: 'offline' });
    expect((await read()).groupsKnown).toBe(false);
    fake.listGroups.mockRejectedValueOnce(new Error('broken'));
    expect((await read()).groupsKnown).toBe(false);
    fake.listGroups.mockReturnValueOnce(new Promise(() => {}));
    expect((await read({ groupsWaitMs: 5 })).groupsKnown).toBe(false);
    const ctrl = new AbortController();
    fake.listGroups.mockImplementationOnce(() => {
      ctrl.abort();
      return new Promise(() => {});
    });
    expect((await read({ signal: ctrl.signal })).groupsKnown).toBe(false);
  });

  it('asks nothing without an account', async () => {
    fake.account = false;
    expect(await read()).toMatchObject({ account: false, groupsKnown: false, group: undefined });
    expect(fake.listGroups).not.toHaveBeenCalled();
  });

  it('takes no friends here as unknown until the server said nobody shares', async () => {
    expect((await read()).friends).toBeUndefined();
    expect((await read({ sharing: 4 })).friends).toBeUndefined();
    expect(await read({ sharing: 0 })).toMatchObject({ sharing: 0, friends: 0 });
    await db.friends.put({
      friendshipId: 'f1',
      ownerId: user.id,
      userId: 'u_ivo',
      name: 'Ivo Brantley',
    } as never);
    await db.friends.put({ friendshipId: 'f2', ownerId: 'u_other', userId: 'u_mira', name: 'Mira' } as never);
    expect((await read()).friends).toBe(1);
  });

  it('reads no goal for a new student, and the numbers left once there is one', async () => {
    expect((await read()).goal).toEqual({ state: 'unset' });
    // the questions were begun and not finished
    setGoal({ setAt: undefined });
    expect((await read()).goal).toEqual({ state: 'unset' });
    setGoal({ acts: [] });
    expect((await read()).goal).toEqual({ state: 'unset' });
    setGoal();
    expect((await read()).goal).toEqual({
      state: 'left',
      name: 'Messages to new people',
      did: 0,
      of: 3,
      share: 0,
    });
    // a Wednesday that is not one of their days
    setGoal({ days: [0, 1] });
    expect((await read()).goal).toEqual({ state: 'off' });
  });

  it('reads how the day stands', async () => {
    setGoal();
    const day = (over: Partial<Today>): Today => ({
      day: '2026-11-18',
      on: true,
      parts: [
        { habit: 'write', done: 1, name: 'Messages to new people', did: 3, of: 3 },
        { habit: 'followUp', done: 0.5, name: 'Follow ups sent', did: 1, of: 2 },
      ],
      share: 0.75,
      done: false,
      stopped: false,
      linkedInLeft: 5,
      ...over,
    });
    const goal = async (over: Partial<Today>) => {
      fake.readToday.mockResolvedValueOnce(day(over));
      return (await read()).goal;
    };
    // the first number not reached yet
    expect(await goal({})).toEqual({ state: 'left', name: 'Follow ups sent', did: 1, of: 2, share: 0.75 });
    expect(await goal({ done: true })).toEqual({ state: 'done' });
    expect(await goal({ stopped: true })).toEqual({ state: 'done' });
    expect(await goal({ on: false })).toEqual({ state: 'off' });
    expect(await goal({ ahead: true })).toEqual({ state: 'off' });
    expect(await goal({ parts: [], share: 0 })).toEqual({ state: 'off' });
    expect(await goal({ unsure: { name: 'Tess', k: 'customers' } })).toEqual({ state: 'unknown' });
    fake.readToday.mockRejectedValueOnce(new Error('broken'));
    expect((await read()).goal).toEqual({ state: 'unknown' });
  });

  it('does not know the goal when it is slow to read', async () => {
    setGoal();
    fake.readToday.mockReturnValueOnce(new Promise(() => {}));
    expect((await read()).goal).toEqual({ state: 'unknown' });
  });

  it('does not know the goal in a browser that keeps nothing', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect((await read()).goal).toEqual({ state: 'unknown' });
  });

  it('remembers what was said, each kind for itself', async () => {
    expect(await readGrowSaid(user.id)).toEqual({ at: {} });
    await markGrowSaid(user.id, 'group', NOW, 'c1');
    const later = new Date(ms + GROW_ANY_MS);
    await markGrowSaid(user.id, 'goals', later, 'c2');
    const said = {
      at: { group: ms, goals: later.getTime() },
      lastAt: later.getTime(),
      conversationId: 'c2',
    };
    expect(await readGrowSaid(user.id)).toEqual(said);
    expect((await read()).said).toEqual(said);
    expect(await readGrowSaid('u_other')).toEqual({ at: {} });
  });

  it('a store that cannot be read or written is no error', async () => {
    vi.spyOn(db.kv, 'get').mockRejectedValue(new Error('blocked'));
    vi.spyOn(db.kv, 'put').mockRejectedValue(new Error('full'));
    await expect(markGrowSaid(user.id, 'group', NOW)).resolves.toBeUndefined();
    expect((await read()).said).toEqual({ at: {} });
  });
});
