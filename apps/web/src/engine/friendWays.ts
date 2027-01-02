/**
 * Routes through friends, as routes like any other: a friend on Orbit is a close tie, so who they can reach sits in
 * the one ranked list with the rest (the Map's routes to a person, "Best ways in" at a company), never in a section
 * of its own. Pure: the friends list and their routes are passed in.
 */
import type { Person } from '@orbit/core';
import { DIRECT_TIE_SCORE, seniorityClass } from '@orbit/core';
import type { FriendRow } from '../db/schema';
import type { FriendRoute } from './friends';
import { type CompanyPerson, routeBand, teamNameOf, teamOf, tieScoreOf, type WarmReachPath } from './graph';

/** A route that a friend forwards: the ask goes to them on Orbit (`route`), not into a draft. */
export interface FriendPath extends WarmReachPath {
  friendRoute: FriendRoute;
}

export const friendRouteOn = (p: WarmReachPath | undefined): FriendRoute | undefined =>
  (p as FriendPath | undefined)?.friendRoute;

/** Someone on a route who is not one of the student's people: a friend, or a person a friend shares. */
export const isStandIn = (id: string): boolean => /^friend(_person)?:/.test(id);

/** The friend's place on a route: the student's own record of them, else a stand-in. */
export const friendNode = (r: FriendRoute, friends: readonly FriendRow[]): string =>
  friends.find((f) => f.userId === r.friend.userId)?.personId ?? `friend:${r.friend.userId}`;

const standIn = (id: string, name: string, more: Partial<Person>): Person => {
  const [first = name, ...rest] = name.split(/\s+/);
  return {
    id,
    userId: '',
    displayName: name,
    firstName: first,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'other',
    strength: 0,
    interactionCount: 0,
    sources: [],
    isHuman: true,
    createdAt: '',
    updatedAt: '',
    ...more,
  } as Person;
};

/** The people on friends' routes that the student has no record of, by their place on the route. */
export function standInsFor(
  routes: readonly FriendRoute[],
  friends: readonly FriendRow[],
): Map<string, Person> {
  const out = new Map<string, Person>();
  for (const r of routes) {
    const f = friends.find((x) => x.userId === r.friend.userId);
    const node = friendNode(r, friends);
    if (isStandIn(node))
      out.set(
        node,
        standIn(node, r.friend.name, {
          photoUrl: f?.avatarUrl ?? undefined,
          linkedinUrl: f?.linkedinUrl,
        }),
      );
    if (!r.target.personId)
      out.set(
        r.target.nodeId,
        standIn(r.target.nodeId, r.target.name, { linkedinUrl: r.target.linkedinUrl }),
      );
  }
  return out;
}

/** A friend's route in the shape every route card reads. */
export function friendPath(r: FriendRoute, friends: readonly FriendRow[], targetId?: string): FriendPath {
  const via = friendNode(r, friends);
  const to = targetId ?? r.target.personId ?? r.target.nodeId;
  return {
    hops: [
      {
        fromId: 'user',
        toId: via,
        weight: r.path.hops[0]?.p ?? 0.9,
        type: 'strength',
        text: r.friend.group ? `${r.friend.group} classmate on Orbit` : 'Your friend on Orbit',
      },
      {
        fromId: via,
        toId: to,
        weight: r.path.hops[1]?.p ?? r.p,
        type: 'strength',
        text: `${r.friend.first} ${r.phrase}`,
      },
    ],
    score: r.p,
    band: routeBand(r.p),
    via: 'friend_path',
    friend: { userId: r.friend.userId, name: r.friend.name },
    friendRoute: r,
  };
}

/**
 * The routes to one person with the friends' among them, by the number each shows. The same friend's route from the
 * student's own records gives way to the friend's own word. After a tie the student writes to first, the order the
 * routes came in stays: that tie leads, and the rest are the other ways in.
 */
export function withFriendPaths(
  paths: WarmReachPath[],
  routes: readonly FriendRoute[],
  friends: readonly FriendRow[],
  targetId: string,
): WarmReachPath[] {
  const mine = routes
    .map((r) => friendPath(r, friends, targetId))
    .filter((p) => p.hops[0]!.toId !== targetId);
  if (!mine.length) return paths;
  const through = new Set(mine.map((p) => p.hops[0]!.toId));
  const own = paths.filter((p) => p.hops.length < 2 || !through.has(p.hops[0]!.toId));
  const lead =
    own.some((p) => p.other) || Math.round((own[0]?.score ?? 0) * 100) >= DIRECT_TIE_SCORE
      ? own.filter((p) => p.hops.length === 1).slice(0, 1)
      : [];
  const rest = [...own.filter((p) => !lead.includes(p)), ...mine].sort((a, b) => b.score - a.score);
  return [
    ...lead,
    ...rest.map(({ other: _, ...p }, i) =>
      lead.length ? { ...p, other: i === 0 ? ('first' as const) : ('more' as const) } : p,
    ),
  ];
}

/** A company's people with the friends' routes to them: each person once, with the stronger way in. */
export function withFriendPeople(
  people: readonly CompanyPerson[],
  routes: readonly FriendRoute[],
  friends: readonly FriendRow[],
  own: ReadonlyMap<string, Person>,
): CompanyPerson[] {
  if (!routes.length) return [...people];
  const stand = standInsFor(routes, friends);
  const out = new Map(people.map((c) => [c.person.id, c]));
  for (const r of routes) {
    const id = r.target.personId ?? r.target.nodeId;
    const had = out.get(id);
    const person = had?.person ?? own.get(id) ?? stand.get(id);
    if (!person || person.hiddenAt || friendNode(r, friends) === id) continue;
    if (had && (tieScoreOf(had.person) >= DIRECT_TIE_SCORE || had.route.score >= r.p)) continue;
    const path = friendPath(r, friends, id);
    const tie = had?.own ?? (had?.route.kind === 'direct' ? had.route.path : undefined);
    out.set(id, {
      person,
      team: had?.team ?? teamOf(person.currentTitle),
      teamName: had?.teamName ?? teamNameOf(person.currentTitle),
      seniority: had?.seniority ?? seniorityClass(person.currentTitle),
      alum: had?.alum ?? !!person.isAlumni,
      route: {
        kind: 'warm',
        path,
        score: path.score,
        band: path.band,
        line: `via ${r.friend.first}`,
        via: { id: path.hops[0]!.toId, name: r.friend.name },
      },
      ...(tie ? { own: tie } : {}),
      action: 'ask',
    });
  }
  return [...out.values()];
}
