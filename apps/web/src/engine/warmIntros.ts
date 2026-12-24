/**
 * Warm intros: real intro paths to a person or a company from Village (integrations/village.ts), with how warm each
 * is and the hops in words, matched to the people Orbit knows so the app can act on them ("Ask Mia for an intro").
 * The sample student's paths come from the demo graph (integrations/connectorsMock.ts). When Village is off (not in
 * the build, or the student has not turned it on), not set up on Orbit's server, or has nothing, this returns an
 * empty list and Orbit's own routes stand alone; Settings reads `villageHealth` to say which.
 *
 * One lookup per target is shared for a few minutes, so the Map's warm intros and its routes (engine/graph.ts
 * `reachPerson`, which adds Village introducers as candidates) ask Village once, and its answer is kept on this
 * device for a week.
 *
 * An intro is a warm path, so its introducer must be in the stored warm-connector pool (graph/connectors.ts) unless
 * the caller asks for all connections (the Map's toggle, and the route candidates, which routing filters itself).
 */
import type { Person, User } from '@orbit/core';
import {
  DIRECT_TIE_SCORE,
  linkedInSlug,
  normalizeCompany,
  normalizeLinkedInUrl,
  storedConnector,
} from '@orbit/core';
import { allPeople } from '../db/rows';
import { db } from '../db/schema';
import { usesMockConnectors } from '../integrations/mockFlag';
import { readPrefs, writePrefs } from '../integrations/prefs';
import { type VillagePath, villageConfigured, villageLookup } from '../integrations/village';
import { tieScoreOf, type WarmPool } from './graph';

export type WarmthWord = 'warm' | 'good' | 'a stretch';

/** How warm a path is, in a word rather than a number. */
export function warmthWord(warmth: number): WarmthWord {
  if (warmth >= 0.7) return 'warm';
  if (warmth >= 0.45) return 'good';
  return 'a stretch';
}

export interface WarmIntro {
  introducer: { name: string; headline?: string; linkedinUrl?: string; personId?: string };
  /** 0 to 1, higher is warmer (kept for sorting; say `warmthWord` to people) */
  warmth: number;
  warmthWord: WarmthWord;
  /** the chain in words, starting with "You" */
  hops: string[];
  note?: string;
  /** the Orbit person the intro would be to, when known (a company path names someone there) */
  targetPersonId?: string;
  source: 'village' | 'demo';
}

/**
 * Warm intros are on: the student turned them on and Village is in the build, or this is the sample student. A
 * route lookup sends the target's name and company to Village, so it is the student's choice (Settings,
 * Integrations).
 */
/**
 * Village is no longer offered to students (it was taken out of Settings): only the sample student's made-up intros
 * show. The engine stays, behind this switch, for its tests.
 */
let villageOn = false;
export function setVillageEnabledForTests(on: boolean): void {
  villageOn = on;
}

export function villageAvailable(user: Pick<User, 'id'>): boolean {
  return usesMockConnectors(user.id) || (villageOn && villageConfigured() && readPrefs().warmIntros === true);
}

/** Warm intros can be turned on here: the sample student only (always on), unless the switch is on. */
export function villageOffered(user: Pick<User, 'id'>): boolean {
  return usesMockConnectors(user.id) || (villageOn && villageConfigured());
}

/** Turn warm intros on or off for this browser. */
export function setWarmIntros(on: boolean): void {
  writePrefs({ warmIntros: on });
}

const SHARE_MS = 5 * 60_000;
/** Village answers are kept on this device for a week (plan 34 A8): a reload or a Map recompute asks nothing new. */
export const VILLAGE_KEEP_MS = 7 * 86_400_000;
const shared = new Map<string, { at: number; p: Promise<VillagePath[] | undefined> }>();

async function keptPaths(key: string, now: number): Promise<VillagePath[] | undefined> {
  const row = await db.kv.get(`village:${key}`).catch(() => undefined);
  const v = row?.value as { at?: number; paths?: VillagePath[] } | undefined;
  return v?.paths && typeof v.at === 'number' && now - v.at < VILLAGE_KEEP_MS ? v.paths : undefined;
}

/** tests only */
export function resetWarmIntrosCache(): void {
  shared.clear();
}

/** Village's paths to a target, one request shared by every caller for a few minutes; undefined when it failed. */
function sharedLookup(
  key: string,
  target: { name?: string; company?: string; linkedinUrl?: string },
): Promise<VillagePath[] | undefined> {
  const now = Date.now();
  const hit = shared.get(key);
  if (hit && now - hit.at < SHARE_MS) return hit.p;
  const p = keptPaths(key, now).then(async (kept) => {
    if (kept) return kept;
    const r = await villageLookup(target);
    // a failure is not kept: the next look asks again
    if (!r.ok) {
      shared.delete(key);
      return undefined;
    }
    await db.kv
      .put({ key: `village:${key}`, value: { at: Date.now(), paths: r.value } })
      .catch(() => undefined);
    return r.value;
  });
  shared.set(key, { at: now, p });
  return p;
}

/**
 * Warm intro paths to a person or a company, warmest first, through close ties only unless `pool` is `all` (an
 * introducer Orbit does not have, or has only as a connection, is then left out). Never throws; empty when there are
 * none.
 */
export async function warmIntrosFor(
  user: Pick<User, 'id'>,
  target: { person?: Person; company?: string },
  opts: { signal?: AbortSignal; limit?: number; pool?: WarmPool; all?: boolean } = {},
): Promise<WarmIntro[]> {
  const limit = opts.limit ?? 4;
  // everything the student asked for: all connections, or all of them said so ("all"); else a short, honest list
  const everything = opts.all ?? opts.pool === 'all';
  // someone the student knows (a Warm tie or closer) is written to, not asked for through a service: no intros to them
  if (!everything && target.person && tieScoreOf(target.person) >= DIRECT_TIE_SCORE) return [];
  const all = await allWarmIntros(user, target, { ...opts, limit: opts.pool === 'all' ? limit : 50 });
  const rank = { all: everything, company: !target.person };
  if (opts.pool === 'all' || !all.length) return rankWarmIntros(all, rank).slice(0, limit);
  const ids = [...new Set(all.map((w) => w.introducer.personId).filter((id): id is string => !!id))];
  const people = await db.people.bulkGet(ids);
  const close = new Set(people.filter((p) => !!p && !!storedConnector(p)).map((p) => p!.id));
  return rankWarmIntros(
    all.filter((w) => !!w.introducer.personId && close.has(w.introducer.personId)),
    rank,
  ).slice(0, limit);
}

/**
 * What an ask to the first person on a longer route says about the rest of the chain, so the ask is honest about it:
 * "Ines" is not asked to introduce someone she does not know as if she did. `chain` is the people between her and the
 * target, in order. Nothing for a route of two hops, where the first person knows the target.
 */
export function chainNote(
  chain: Pick<Person, 'firstName' | 'displayName'>[],
  targetFirst: string,
): string | undefined {
  const named = chain.filter((p) => !!p.displayName);
  if (!named.length) return undefined;
  const [next, ...rest] = named;
  if (!rest.length)
    return `I think you know ${next!.displayName}, who knows ${targetFirst}, so it may be easier through ${
      next!.firstName || next!.displayName.split(' ')[0]
    }.`;
  return `I think you know ${next!.displayName}, who knows ${rest.map((p) => p.displayName).join(', who knows ')}, who knows ${targetFirst}.`;
}

/**
 * The chain note for a warm intro, from its names: "You, Ines, Yuki, Felix" is an ask to Ines about Felix through
 * Yuki, which the ask says. A company's chain ends on the company, which is no person. Nothing for an intro where the
 * first person knows the target.
 */
export function introChainNote(
  w: Pick<WarmIntro, 'hops' | 'targetPersonId'>,
  company: boolean,
): string | undefined {
  const people = w.hops.slice(1, company ? -1 : undefined);
  if (people.length < 3) return undefined;
  const person = (name: string) => ({ displayName: name, firstName: name.split(' ')[0]! });
  const target = people[people.length - 1]!;
  return chainNote(people.slice(1, -1).map(person), target.split(' ')[0]!);
}

/**
 * The chain note for a route (`hops`, You first) to someone: the people between the first person and the target, read
 * from this browser. Nothing for a route of one or two hops, or when the people are not here.
 */
export async function chainWhyFor(
  hops: { toId: string }[] | undefined,
  targetId: string,
): Promise<string | undefined> {
  if (!hops || hops.length < 3) return undefined;
  const [via, target] = await Promise.all([
    db.people.bulkGet(hops.slice(1, -1).map((h) => h.toId)),
    db.people.get(targetId),
  ]);
  if (!target || via.some((p) => !p)) return undefined;
  return chainNote(via as Person[], target.firstName || target.displayName);
}

/** A chain of more people than this is not offered unless all of them are asked for: three hops is the most. */
export const MAX_CHAIN_HOPS = 3;

/** How many people the student's ask has to pass through: You, then each name, to the person (or the company's own). */
export function chainHops(w: Pick<WarmIntro, 'hops'>, company: boolean): number {
  // a company's chain ends on the company, which is no hop to a person
  return Math.max(1, w.hops.length - (company ? 2 : 1));
}

/**
 * How far an intro goes, in plain words and never as a promise that it will work: the Warm-intro service knows a route
 * exists, not that anyone will say yes. Counts the people the ask passes through before the target (or, for a company,
 * the person who works there), so a route of three people reads "a long way in" however it is drawn. Said on the panel,
 * on the route and on the Map's extra routes, so one route is never "warm" in one place and "long" in another.
 */
export function introWay(w: Pick<WarmIntro, 'hops'>, company: boolean): string {
  const people = Math.max(1, w.hops.length - 2);
  if (people === 1) return company ? 'Works there' : 'Knows them';
  if (people === 2) return company ? 'Knows someone there' : 'Through one person';
  return 'A long way in';
}

/**
 * Warm intros in the order they are worth asking: the shortest chain first (someone who works there, then a route
 * through someone who knows them, then a three person chain, whose first person does not know the target, so the ask
 * to them is the least honest), the warmer one first within a length. "A stretch" ones and chains of more than three
 * hops are left out unless `all` asks for them (the Map's "All connections").
 */
export function rankWarmIntros(
  intros: WarmIntro[],
  opts: { all?: boolean; company?: boolean } = {},
): WarmIntro[] {
  const hops = (w: WarmIntro) => chainHops(w, !!opts.company);
  return intros
    .filter((w) => opts.all || (w.warmthWord !== 'a stretch' && hops(w) <= MAX_CHAIN_HOPS))
    .sort((a, b) => hops(a) - hops(b) || b.warmth - a.warmth);
}

async function allWarmIntros(
  user: Pick<User, 'id'>,
  target: { person?: Person; company?: string },
  opts: { signal?: AbortSignal; limit: number },
): Promise<WarmIntro[]> {
  const limit = opts.limit;
  try {
    if (usesMockConnectors(user.id)) {
      const { mockVillagePaths } = await import('../integrations/connectorsMock');
      const paths = await mockVillagePaths(
        user.id,
        target.person ? { personId: target.person.id } : { company: target.company },
        limit,
      );
      return paths.map((p) => ({
        introducer: { ...p.introducer, personId: p.introducerId },
        warmth: p.warmth,
        warmthWord: warmthWord(p.warmth),
        hops: p.hops,
        note: p.note,
        targetPersonId: p.targetPersonId,
        source: 'demo' as const,
      }));
    }
    if (!villageAvailable(user)) return [];
    const company = target.person?.currentOrganizationRaw ?? target.company;
    const paths =
      (await sharedLookup(
        target.person ? `${user.id}|p:${target.person.id}` : `${user.id}|c:${normalizeCompany(company)}`,
        target.person
          ? { name: target.person.displayName, company, linkedinUrl: target.person.linkedinUrl }
          : { company },
      )) ?? [];
    if (opts.signal?.aborted || !paths.length) return [];
    const people = await allPeople(user.id);
    const find = (name: string | undefined, url?: string): Person | undefined => {
      const slug = linkedInSlug(normalizeLinkedInUrl(url));
      if (slug) {
        const p = people.find((x) => x.linkedinSlug === slug);
        if (p) return p;
      }
      const n = name?.trim().toLowerCase();
      const same = n ? people.filter((x) => x.nameNormalized === n && !x.hiddenAt) : [];
      return same.length === 1 ? same[0] : undefined;
    };
    const norm = normalizeCompany(company);
    return paths.slice(0, limit).map((p) => {
      const intro = find(p.introducer.name, p.introducer.linkedinUrl);
      // a company path's last named hop is the person there, when Orbit knows them
      const named = p.hops.filter((h) => h && h !== 'You');
      const last = target.person ? undefined : find(named[named.length - 1]);
      const there =
        last && (!norm || normalizeCompany(last.currentOrganizationRaw) === norm) ? last : undefined;
      return {
        introducer: { ...p.introducer, personId: intro?.id },
        warmth: p.warmth,
        warmthWord: warmthWord(p.warmth),
        hops: p.hops.length
          ? p.hops
          : ['You', p.introducer.name, target.person?.displayName ?? company ?? ''],
        note: p.note,
        targetPersonId: target.person?.id ?? (there && there.id !== intro?.id ? there.id : undefined),
        source: 'village' as const,
      };
    });
  } catch {
    return [];
  }
}
