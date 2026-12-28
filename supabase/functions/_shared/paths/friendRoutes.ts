/**
 * Routes through friends, alone (plan 29 §A5): "Through friends" on the Map and on a company page asks only who a
 * friend on Orbit can introduce, so it reads only the friends' projections. /paths/find answers the same question
 * inside a whole route search (LinkedIn's mutuals looked up, Village asked, the people queued for reading, the
 * student's graph loaded), which every open of a person or a company paid for, friends or no friends.
 *
 * The routes are the ones /paths/find gives for a friend hop: core's `rankWarmPaths` over the student, the friends and
 * the person, so the chance and the words are the same. A student with no friend who shares gets an empty answer from
 * one statement.
 */
import { pairKeyOf, rankWarmPaths, type WarmPath } from '@orbit/core/graph/route';
import type { TiePair } from '@orbit/core/graph/ties';
import { looksLikeMinor } from '@orbit/core/safety/rules';
import type { FriendRoutesResponse } from '@orbit/core/server/api';
import type { Db } from '../db.ts';
import { friendNode, isFriendNode } from '../friends/shares.ts';
import { HttpError } from '../http.ts';
import { NO_SOURCES, type SourcesInUse } from '../sources/states.ts';
import {
  applyFriendLayer,
  decorateFriendPath,
  type FriendLayer,
  friendLayerForCompany,
  friendLayerForPerson,
  type GraphPerson,
  pathId,
  routePeopleByIds,
  shareNode,
  type UserGraph,
} from './find.ts';

/** The most people one company lookup lists through friends. */
export const FRIEND_ROUTE_PEOPLE = 40;

export type FriendRouteTarget = { personId: string } | { company: string; domain?: string };

type Path = FriendRoutesResponse['paths'][number];

function emptyGraph(): UserGraph {
  return {
    selfId: null,
    people: new Map<string, GraphPerson>(),
    pairs: new Map<string, TiePair>(),
    connectors: new Set(),
    blocked: new Set(),
  };
}

/** The friend routes to one node of the graph, best first: you, a friend, the person. */
function routesTo(g: UserGraph, layer: FriendLayer, targetId: string, now: Date): WarmPath[] {
  const target = g.people.get(targetId);
  if (!target) return [];
  const r = rankWarmPaths({
    targetId,
    target: { name: target.name, isAlum: target.isAlumni, title: target.title },
    people: g.people,
    // only the friends' hops to this person: another person at the same company is no step on the way
    pairs: new Map([...g.pairs].filter(([, p]) => p.aId === targetId || p.bId === targetId)),
    connectors: g.connectors,
    now,
    limit: Math.max(1, layer.friends.length),
  });
  return r.paths
    .filter((p) => p.nodes.length === 3 && isFriendNode(p.nodes[1]!))
    .map((p) => decorateFriendPath(p, layer, target.name));
}

/**
 * The friends' routes to one person, as routing sees them, best first. Someone hidden, do not contact, a cold pitch or
 * a minor is nobody to be introduced to. The one rule for the Map (`findFriendRoutes`) and the Chrome extension
 * (paths/lookup.ts), so the two never disagree.
 */
export function friendPathsTo(layer: FriendLayer, person: GraphPerson, now: Date): WarmPath[] {
  if (person.hidden || person.doNotContact || looksLikeMinor({ title: person.title })) return [];
  const g = emptyGraph();
  g.people.set(person.id, person);
  applyFriendLayer(g, layer.shares);
  return routesTo(g, layer, person.id, now);
}

async function named(userId: string, g: UserGraph, p: WarmPath): Promise<Path> {
  const names: Record<string, string> = {};
  for (const n of p.nodes) names[n] = n === 'user' ? 'You' : (g.people.get(n)?.displayName ?? 'Someone');
  // a friend's person the student does not have: their public LinkedIn profile, so the name leads somewhere
  const last = p.nodes[p.nodes.length - 1]!;
  const url = last.startsWith('friend_person:') ? g.people.get(last)?.linkedinUrl : undefined;
  return { ...p, id: await pathId(userId, p.nodes), names, ...(url ? { links: { [last]: url } } : {}) };
}

export async function findFriendRoutes(
  db: Db,
  userId: string,
  target: FriendRouteTarget,
  now: Date,
  src: SourcesInUse = NO_SOURCES,
): Promise<FriendRoutesResponse> {
  const g = emptyGraph();
  if ('personId' in target) {
    const [own] = await db.sql<{ id: string }>`
      select id from orbit.people
       where id = ${target.personId}::uuid and user_id = ${userId}::uuid and deleted_at is null and not is_self`;
    if (!own) throw new HttpError(404, 'not_found', 'no such person');
    const layer = await friendLayerForPerson(db, userId, own.id, src.hidden);
    if (!layer.shares.length) return { paths: [], friends: layer.friends.length };
    const person = (await routePeopleByIds(db, userId, [own.id], now, src)).get(own.id);
    if (!person) return { paths: [], friends: layer.friends.length };
    g.people.set(person.id, person);
    const paths: Path[] = [];
    for (const p of friendPathsTo(layer, person, now)) paths.push(await named(userId, g, p));
    return { paths, friends: layer.friends.length };
  }
  const company = target.company.trim();
  if (!company) throw new HttpError(400, 'bad_request', 'company is required');
  const layer = await friendLayerForCompany(db, userId, company, target.domain, src.hidden);
  if (!layer.shares.length) return { paths: [], friends: layer.friends.length };
  const mine = [...new Set(layer.shares.map((x) => x.matchesPersonId).filter((x): x is string => !!x))];
  for (const [id, p] of await routePeopleByIds(db, userId, mine, now, src)) g.people.set(id, p);
  // a share of someone the student has, but may not be shown (hidden, out of use), is left out with them
  const usable = layer.shares.filter((x) => {
    if (!x.matchesPersonId) return !looksLikeMinor({ title: x.share.title ?? undefined });
    const p = g.people.get(x.matchesPersonId);
    return !!p && !p.hidden && !p.doNotContact && !looksLikeMinor({ title: p.title });
  });
  applyFriendLayer(g, usable);
  const found: WarmPath[] = [];
  for (const id of new Set(usable.map(shareNode))) {
    // a share `applyFriendLayer` left out (the student knows them as well themselves) has no hop to route on
    const reached = layer.friends.some((f) => g.pairs.has(pairKeyOf(friendNode(f.userId), id)));
    if (reached) found.push(...routesTo(g, layer, id, now));
  }
  found.sort((a, b) => b.p - a.p || a.nodes.join('>').localeCompare(b.nodes.join('>')));
  // the best people first, every friend's route to each of them kept
  const people: string[] = [];
  for (const p of found) {
    const last = p.nodes[p.nodes.length - 1]!;
    if (!people.includes(last)) people.push(last);
  }
  const keep = new Set(people.slice(0, FRIEND_ROUTE_PEOPLE));
  const paths: Path[] = [];
  for (const p of found) if (keep.has(p.nodes[p.nodes.length - 1]!)) paths.push(await named(userId, g, p));
  return { paths, friends: layer.friends.length };
}
