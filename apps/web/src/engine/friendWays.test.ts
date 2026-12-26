/** Friends' routes among the rest: one ranked list, each person once, and a friend always a close tie. */
import type { Person } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import type { FriendRow } from '../db/schema';
import type { FriendRoute } from './friends';
import {
  friendNode,
  friendRouteOn,
  isStandIn,
  standInsFor,
  withFriendPaths,
  withFriendPeople,
} from './friendWays';
import { connectorsIn, reachGraphFrom, type WarmReachPath } from './graph';
import { strongestWaysIn } from './waysIn';

const friend = (over: Partial<FriendRow> = {}) =>
  ({ userId: 'u_ana', name: 'Ana Okafor', avatarUrl: 'https://x.test/a.jpg', ...over }) as FriendRow;
const route = (name: string, p: number, over: { personId?: string; group?: string } = {}): FriendRoute =>
  ({
    pathId: `p:${name}`,
    friend: {
      userId: 'u_ana',
      name: 'Ana Okafor',
      first: 'Ana',
      ...(over.group ? { group: over.group } : {}),
    },
    target: {
      nodeId: over.personId ?? `friend_person:${name}`,
      name,
      first: name.split(' ')[0]!,
      personId: over.personId,
      linkedinUrl: 'https://www.linkedin.com/in/x',
    },
    phrase: `knows ${name.split(' ')[0]}`,
    p,
    path: { hops: [{ p: 0.9 }, { p: 0.6 }] },
  }) as unknown as FriendRoute;
const way = (via: string, score: number, more: Partial<WarmReachPath> = {}): WarmReachPath => ({
  hops: [
    { fromId: 'user', toId: via, weight: 0.5, type: 'strength', text: '' },
    { fromId: via, toId: 't', weight: 0.5, type: 'linkedin_mutual', text: '' },
  ],
  score,
  band: 'possible',
  ...more,
});
const direct = (score: number): WarmReachPath => ({ ...way('t', score), hops: [way('t', score).hops[0]!] });
const person = (id: string, over: Partial<Person> = {}) =>
  ({
    id,
    displayName: id,
    firstName: id,
    lastName: '',
    emails: [],
    isHuman: true,
    strength: 0,
    interactionCount: 0,
    sources: [],
    ...over,
  }) as unknown as Person;

describe('routes to one person', () => {
  it("puts a friend's route where its number puts it, first when it is strongest", () => {
    const got = withFriendPaths([way('p_bo', 0.18), direct(0.12)], [route('Dan Lee', 0.32)], [friend()], 't');
    expect(got.map((p) => p.score)).toEqual([0.32, 0.18, 0.12]);
    expect(got[0]!.hops.map((h) => h.toId)).toEqual(['friend:u_ana', 't']);
    expect(friendRouteOn(got[0])?.friend.first).toBe('Ana');
    expect(friendRouteOn(got[1])).toBeUndefined();
  });
  it('the same friend is one route: their own word, not the guess from LinkedIn', () => {
    const got = withFriendPaths([way('p_ana', 0.5)], [route('T', 0.4)], [friend({ personId: 'p_ana' })], 't');
    expect(got).toHaveLength(1);
    expect(friendRouteOn(got[0])).toBeDefined();
    expect(got[0]!.hops[0]!.toId).toBe('p_ana');
  });
  it('a tie the student writes to first still leads, and is never doubled', () => {
    const got = withFriendPaths(
      [direct(0.6), way('b', 0.3, { other: 'first' })],
      [route('T', 0.55)],
      [friend()],
      't',
    );
    expect(got.map((p) => [p.score, p.other])).toEqual([
      [0.6, undefined],
      [0.55, 'first'],
      [0.3, 'more'],
    ]);
  });
  it('no friend routes: the routes as they were, and the friend is no way to themselves', () => {
    const own = [way('a', 0.2)];
    expect(withFriendPaths(own, [], [friend()], 't')).toBe(own);
    expect(withFriendPaths(own, [route('T', 0.5)], [friend({ personId: 't' })], 't')).toBe(own);
  });
});

describe('a company', () => {
  it('ranks the people a friend knows there with the ways in, however many they share', () => {
    const routes = ['A A', 'B B', 'C C', 'D D', 'E E', 'F F'].map((n, i) => route(n, 0.6 - i / 100));
    const people = withFriendPeople([], routes, [friend()], new Map());
    const ways = strongestWaysIn(people);
    expect(ways.warm).toBe(6);
    expect(ways.ways[0]!.entry.person.displayName).toBe('A A');
    expect(isStandIn(ways.ways[0]!.entry.person.id)).toBe(true);
  });
  it('shows the friend by name, photo and LinkedIn when the student has no record of them', () => {
    const got = standInsFor([route('Dan Lee', 0.5)], [friend()]);
    expect(got.get('friend:u_ana')).toMatchObject({
      displayName: 'Ana Okafor',
      firstName: 'Ana',
      photoUrl: 'https://x.test/a.jpg',
    });
    expect(got.get('friend_person:Dan Lee')?.linkedinUrl).toContain('linkedin.com');
    expect(friendNode(route('Dan Lee', 0.5), [friend({ personId: 'p_ana' })])).toBe('p_ana');
  });
});

it("a friend is in the close ties however little the two have written, and someone who isn't stays out", () => {
  const people = [person('ana', { strength: 0.05 }), person('bo', { strength: 0.05 })];
  const { g } = reachGraphFrom(people, [], new Date(), { friends: new Set(['ana']) });
  expect([...connectorsIn(g)]).toEqual(['ana']);
});
