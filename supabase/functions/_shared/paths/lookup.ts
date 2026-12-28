/**
 * The ways in to whoever's LinkedIn profile is on the student's screen, for the Chrome extension's sidebar. The same
 * routes, in the same order, with the same words as the Map's (the web app's engine/graph.ts and friendWays.ts, over
 * core's `rankWarmPaths`), from what Orbit already has. Opening the sidebar on someone never puts them in the student's
 * network.
 *
 * A member can also have LinkedIn and the warm-intro service asked, as the Map asks them (`outside`). The quick answer
 * only reads what those said before and says when there is `more` to ask; a deep one asks. What they say of one of the
 * student's people is kept as ties, as the Map keeps it. Of somebody else it is used for this answer and not written:
 * a tie needs a person, so it is read again from the sources' own 30-day cache. Without a membership nobody is called.
 *
 * Who the profile is: the student's own person with its member id, else its slug, never its name; else a stand-in that
 * exists for this answer only (`li:<slug>`). Where the routes come from:
 *   - the student's own tie to them;
 *   - the ties Orbit holds around them, when they are one of the student's people;
 *   - the shared connections LinkedIn names on the page, each found among the student's own connections by slug, or by
 *     name when exactly one connection has it. LinkedIn has said that this person is a connection of both, so it is
 *     evidence enough to show; nothing is written from it;
 *   - friends on Orbit who share the person, whether or not the student has them.
 *
 * A route through someone starts with a warm connector, as everywhere. When that gives nobody, the student's plain
 * connections stand in, each route marked `weak`: a student who only just brought their connections in still sees who
 * they share.
 */
import type {
  ExtensionAsk,
  ExtensionLookupResponse,
  ExtensionPerson,
  ExtensionProfile,
  ExtensionRoute,
} from '@orbit/core/extension/api';
import { describeUserTie } from '@orbit/core/graph/explain';
import {
  DIRECT_TIE_SCORE,
  type ExternalCandidate,
  rankWarmPaths,
  type WarmHop,
  type WarmPath,
} from '@orbit/core/graph/route';
import { ROUTE_FLOOR, ROUTE_SCORE_CAP, routeBand } from '@orbit/core/graph/routeScale';
import { looksLikeMinor } from '@orbit/core/safety/rules';
import type { ContactFact } from '@orbit/core/scoring/contact';
import { isLinkedInMemberId, linkedInProfileUrl, parseName } from '@orbit/core/text/normalize';
import type { Person, ReachHop } from '@orbit/core/types';
import type { Behind } from '../behind.ts';
import type { Db } from '../db.ts';
import { EXTENSION_PROVIDER, FIRST_DEGREE } from '../extension.ts';
import { friendNode, isFriendNode, type SharingFriend, sharingLabel } from '../friends/shares.ts';
import { parseHeadline } from '../providers/unipileSync.ts';
import { iso } from '../rows.ts';
import type { Services } from '../services.ts';
import { NO_SOURCES, type SourcesInUse } from '../sources/states.ts';
import { providersOff } from '../switches.ts';
import type { ExternalTarget } from './externalCandidates.ts';
import {
  addIntroducers,
  addRoutePeople,
  emptyNeighbourhood,
  externalFor,
  FRIEND_ASK_P,
  type FriendLayer,
  friendLayerForPerson,
  friendLayerForProfile,
  friendsAsPeople,
  type GraphPerson,
  keepExternal,
  type LoadedGraph,
  loadNeighbourhood,
  pathId,
  routePeopleByIds,
  shareNode,
  withFullEvidence,
} from './find.ts';
import { friendPathsTo } from './friendRoutes.ts';

/** Routes in one answer, and of them, routes of the student's own through somebody (the Map lists as many). */
export const LOOKUP_ROUTES = 5;
const OWN_ROUTES = 3;
/** a tie the student has only by a LinkedIn connection (the web app's LINKEDIN_ONLY_WEIGHT) */
const CONNECTED_WEIGHT = 0.12;
/** an ask waits this long: a friend's (routes/friends.ts ASK_DAYS), and one the student sent themselves */
const FRIEND_ASK_DAYS = 14;
const PERSON_ASK_DAYS = 30;
const DAY = 86_400_000;

export interface LookupOptions {
  now: Date;
  src?: SourcesInUse;
  /** whether an ask can also go to this friend on LinkedIn, and why not */
  friendReach: (friendUserId: string) => Promise<{ ok: true } | { ok: false; why: string }>;
  /** the outside sources, for a member only */
  outside?: Outside;
}

export interface Outside {
  /** ask them now; else only what they said before */
  deep: boolean;
  services: Services;
  /** holds the function open for a source that was too slow for this answer */
  behind?: Behind;
}
/** The longest a source is waited for: with the work around it, an answer within about 12 seconds. */
export const OUTSIDE_CAP_MS = 10_000;

/** A route while it is worked out: who asks for it, beside what the card draws. */
type Draft = Omit<ExtensionRoute, 'id' | 'ask'> & {
  /** the friend's own row for the person, on a friend's route */
  share?: { personId: string; closeness: 1 | 2 | 3 };
};

// ---- who the profile is -----------------------------------------------------------------------------------------------

export interface ProfileKeys {
  memberId?: string;
  slug?: string;
}

/** What the profile can be matched on. LinkedIn's address may hold the member id where the public name goes. */
export function profileKeys(p: Pick<ExtensionProfile, 'slug' | 'memberId'>): ProfileKeys {
  const inSlug = isLinkedInMemberId(p.slug) ? p.slug : undefined;
  const memberId = p.memberId ?? inSlug;
  return { ...(memberId ? { memberId } : {}), ...(inSlug ? {} : { slug: p.slug.toLowerCase() }) };
}

/** The student's own person with these keys (a merged one read as who they were merged into), by member id first. */
export async function personForProfile(
  db: Db,
  userId: string,
  k: ProfileKeys,
): Promise<{ id: string; isSelf: boolean } | undefined> {
  const [r] = await db.sql<{ id: string; is_self: boolean }>`
    with hit as (
      select p.id, p.merged_into, 1 as rank from orbit.people p
       where p.user_id = ${userId}::uuid and p.linkedin_member_id = ${k.memberId ?? null}
      union all
      select p.id, p.merged_into, 1 from orbit.person_identities i join orbit.people p on p.id = i.person_id
       where i.user_id = ${userId}::uuid and i.kind = 'linkedin_member' and i.value_norm = ${k.memberId ?? null}
      union all
      select p.id, p.merged_into, 2 from orbit.people p
       where p.user_id = ${userId}::uuid and lower(p.linkedin_slug) = ${k.slug ?? null}
         -- the same public name under another member id is somebody else: LinkedIn hands old names on
         and (${k.memberId ?? null}::text is null or p.linkedin_member_id is null
              or p.linkedin_member_id = ${k.memberId ?? null})
      union all
      select p.id, p.merged_into, 2 from orbit.person_identities i join orbit.people p on p.id = i.person_id
       where i.user_id = ${userId}::uuid and i.kind = 'linkedin_slug' and i.value_norm = ${k.slug ?? null}
         and (${k.memberId ?? null}::text is null or p.linkedin_member_id is null
              or p.linkedin_member_id = ${k.memberId ?? null}))
    select q.id, q.is_self from hit join orbit.people q on q.id = coalesce(hit.merged_into, hit.id)
     where q.deleted_at is null and q.merged_into is null
     order by hit.rank, q.is_self desc, q.id limit 1`;
  return r ? { id: r.id, isSelf: r.is_self } : undefined;
}

/**
 * Whether the student's own row says to leave this person alone: hidden, not to be contacted, or a cold pitch. Read off
 * the row itself, so it holds for someone whose source is out of use too.
 */
export async function leftAlone(db: Db, userId: string, personId: string): Promise<boolean> {
  const [r] = await db.sql<{ off: boolean }>`
    select (hidden_at is not null or do_not_contact or coalesce(cold_pitch->>'verdict' = 'pitch', false)) as off
      from orbit.people where id = ${personId}::uuid and user_id = ${userId}::uuid`;
  return !!r?.off;
}

/** Whether the profile is the student's own: the LinkedIn they connected, or the one their connections came from. */
async function isOwnProfile(db: Db, userId: string, k: ProfileKeys): Promise<boolean> {
  const [r] = await db.sql<{ own: boolean }>`
    select exists (
      select 1 from orbit.integration_accounts
       where user_id = ${userId}::uuid and provider in ('linkedin', ${EXTENSION_PROVIDER}) and status <> 'revoked'
         and (sync_state->'linkedin'->>'selfMemberId' = ${k.memberId ?? null}
              or lower(sync_state->'linkedin'->>'selfSlug') = ${k.slug ?? null})) as own`;
  return !!r?.own;
}

// ---- the shared connections LinkedIn names --------------------------------------------------------------------------

/**
 * The student's own connections among the people LinkedIn names on the page. By slug; else by the exact name, only when
 * exactly one of their connections has it and that one is not known under another slug.
 */
export async function mutualsOnPage(
  db: Db,
  userId: string,
  mutuals: readonly { name: string; slug?: string }[],
): Promise<string[]> {
  if (!mutuals.length) return [];
  const norm = (name: string) => parseName(name).normalized || name.trim().toLowerCase();
  const slugs = mutuals.map((m) => m.slug?.toLowerCase()).filter((x): x is string => !!x);
  const names = mutuals.map((m) => norm(m.name)).filter(Boolean);
  const rows = await db.query<{ id: string; name_norm: string | null; slugs: string[] }>(
    `select p.id, p.name_norm,
            array_remove(array(select i.value_norm from orbit.person_identities i
                                where i.person_id = p.id and i.kind = 'linkedin_slug') || lower(p.linkedin_slug),
                         null) as slugs
       from orbit.people p
      where p.user_id = $1::uuid and not p.is_self and p.deleted_at is null and p.merged_into is null
        and ${FIRST_DEGREE}
        and (lower(p.linkedin_slug) = any($2::text[]) or p.name_norm = any($3::text[])
             or exists (select 1 from orbit.person_identities i
                         where i.person_id = p.id and i.kind = 'linkedin_slug' and i.value_norm = any($2::text[])))`,
    [userId, slugs, names],
  );
  const out = new Set<string>();
  for (const m of mutuals) {
    const slug = m.slug?.toLowerCase();
    const bySlug = slug ? rows.find((r) => r.slugs.includes(slug)) : undefined;
    if (bySlug) {
      out.add(bySlug.id);
      continue;
    }
    const named = rows.filter((r) => r.name_norm === norm(m.name));
    if (named.length !== 1) continue;
    // a member id where the slug goes says nothing against them; another public name does
    const known = named[0]!.slugs.filter((s) => !/^acoaa/.test(s));
    if (slug && !/^acoaa/.test(slug) && known.length) continue;
    out.add(named[0]!.id);
  }
  return [...out];
}

// ---- the people on the routes ---------------------------------------------------------------------------------------

type PersonRow = {
  id: string;
  display_name: string;
  first_name: string | null;
  photo_url: string | null;
  linkedin_url: string | null;
  linkedin_member_id: string | null;
  title: string | null;
  company: string | null;
  strength: number | null;
  score: number | null;
  linkedin_connected_on: Date | string | null;
  contact_state: string | null;
  contact_via: string | null;
  last_contact_at: Date | string | null;
};

/** One of the student's people as the web app's cards hold them. */
interface Known {
  card: ExtensionPerson;
  /** how close the student is to them, as the web app weighs it (userTieWeight) */
  tie: number;
  /** what `describeUserTie` reads */
  person: Person;
}

function knownOf(r: PersonRow): Known {
  const strength = Math.max(0, Math.min(1, r.score !== null ? r.score / 100 : Number(r.strength ?? 0)));
  const connectedOn = iso(r.linkedin_connected_on) ?? undefined;
  const firstName = r.first_name || r.display_name.split(/\s+/)[0]!;
  const contact: ContactFact | undefined = r.contact_state
    ? {
        state: r.contact_state as ContactFact['state'],
        ...(r.last_contact_at ? { lastAt: iso(r.last_contact_at)! } : {}),
        ...(r.contact_via ? { via: r.contact_via as ContactFact['via'] } : {}),
      }
    : undefined;
  const linkedinUrl = linkedInProfileUrl(r.linkedin_url, r.linkedin_member_id);
  const card: ExtensionPerson = {
    id: r.id,
    displayName: r.display_name,
    firstName,
    ...(r.photo_url && /^https:/.test(r.photo_url) ? { photoUrl: r.photo_url } : {}),
    ...(linkedinUrl ? { linkedinUrl } : {}),
    ...(r.title ? { title: r.title } : {}),
    ...(r.company ? { company: r.company } : {}),
    strength,
    ...(connectedOn ? { linkedinConnectedOn: connectedOn } : {}),
    inOrbit: true,
  };
  return {
    card,
    tie: Math.max(strength > 0.02 ? strength : 0, connectedOn ? CONNECTED_WEIGHT : 0),
    person: {
      id: r.id,
      displayName: r.display_name,
      firstName: r.first_name ?? '',
      strength,
      linkedinConnectedOn: connectedOn,
      contact,
    } as Person,
  };
}

async function knownPeople(db: Db, userId: string, ids: readonly string[]): Promise<Map<string, Known>> {
  if (!ids.length) return new Map();
  const rows = await db.sql<PersonRow>`
    select p.id, p.display_name, p.first_name, p.photo_url, p.linkedin_url, p.linkedin_member_id, p.title,
           coalesce(o.name, p.org_raw) as company, p.strength, ts.score::int as score, p.linkedin_connected_on,
           ts.contact_state, ts.contact_via, ts.last_contact_at
      from orbit.people p
      left join orbit.organizations o on o.id = p.org_id
      left join orbit.tie_scores ts on ts.user_id = p.user_id and ts.person_id = p.id
     where p.user_id = ${userId}::uuid and p.id = any(${[...ids]}::uuid[])`;
  return new Map(rows.map((r) => [r.id, knownOf(r)]));
}

// ---- the routes -------------------------------------------------------------------------------------------------------

/** One of core's routes with the words the web app puts on its hops (engine/graph.ts toV2ReachPath). */
function drawn(
  w: WarmPath,
  first: (id: string) => string,
  known: ReadonlyMap<string, Known>,
  now: Date,
): Draft {
  const lastKind = w.hops[w.hops.length - 1]?.kind;
  const hop = (h: WarmHop, i: number): ReachHop => {
    const at = { fromId: h.fromId, toId: h.toId, weight: h.p, type: h.kind };
    if (i > 0)
      return {
        ...at,
        text: h.phrase
          ? `${first(h.fromId)} ${h.phrase}`
          : `${first(h.fromId)} is connected to ${first(h.toId)} on LinkedIn`,
        ...(h.band ? { band: h.band } : {}),
        ...(h.fading ? { fading: true } : {}),
      };
    const p = known.get(h.toId)?.person;
    return {
      ...at,
      text:
        p && (p.linkedinConnectedOn || lastKind !== 'linkedin_mutual')
          ? describeUserTie(p, now)
          : `You're connected with ${first(h.toId)} on LinkedIn`,
    };
  };
  return {
    hops: w.hops.map(hop),
    score: w.p,
    band: routeBand(w.p),
    ...(w.weak ? { weak: true } : {}),
    ...(lastKind === 'linkedin_mutual' || lastKind === 'village_path' ? { via: lastKind } : {}),
  };
}

/** A friend's route as the web app draws it (engine/friendWays.ts friendPath). */
function drawnFriend(p: WarmPath, layer: FriendLayer, node: string, targetId: string): Draft | undefined {
  const friend = layer.friends.find((f) => friendNode(f.userId) === p.nodes[1]);
  const share = layer.shares.find((x) => x.friend.userId === friend?.userId && shareNode(x) === targetId);
  if (!friend || !share) return undefined;
  const label = sharingLabel(friend);
  return {
    hops: [
      {
        fromId: 'user',
        toId: node,
        weight: p.hops[0]!.p,
        type: 'strength',
        text: label === 'friend' ? 'Your friend on Orbit' : `${label} classmate on Orbit`,
      },
      {
        fromId: node,
        toId: targetId,
        weight: p.hops[1]!.p,
        type: 'strength',
        text: `${friend.firstName} ${p.hops[1]!.phrase ?? 'knows them'}`,
      },
    ],
    score: p.p,
    band: routeBand(p.p),
    via: 'friend_path',
    friend: { userId: friend.userId, name: friend.name },
    share: {
      personId: share.share.person_id,
      closeness: Math.min(3, Math.max(1, share.share.closeness)) as 1 | 2 | 3,
    },
  };
}

/**
 * The student's own routes, by the web app's rules (engine/graph.ts reachPersonIn): a warm tie is written to first and
 * the rest are the other ways in, none above it; a fainter one sits where its own number puts it.
 */
async function ownRoutes(
  db: Db,
  g: LoadedGraph,
  target: GraphPerson,
  tie: { weight: number; text: string } | undefined,
  candidates: ExternalCandidate[],
  known: ReadonlyMap<string, Known>,
  now: Date,
): Promise<Draft[]> {
  const warm = !!tie && Math.round(tie.weight * 100) >= DIRECT_TIE_SCORE;
  // core does not route to someone the student knows; the other ways in are still listed
  g.people.set(target.id, { ...target, score: 0 });
  const rank = (connectors: ReadonlySet<string>) =>
    rankWarmPaths({
      targetId: target.id,
      target: { name: target.name, isAlum: target.isAlumni, title: target.title },
      people: g.people,
      pairs: g.pairs,
      candidates,
      blockedPairs: g.blocked,
      connectors,
      now,
      limit: LOOKUP_ROUTES,
    }).paths;
  const ranked = async (connectors: ReadonlySet<string>) => {
    const paths = rank(connectors);
    // the chosen routes' words need their full evidence; ranking again over the same graph gives the same routes
    return (await withFullEvidence(db, g, paths)) ? rank(connectors) : paths;
  };
  const ceiling = warm ? Math.min(ROUTE_SCORE_CAP, tie.weight - 0.01) : ROUTE_SCORE_CAP;
  const first = (id: string) => g.people.get(id)?.name ?? 'them';
  const list = (paths: WarmPath[], all: boolean) =>
    paths
      .map((w) => drawn(w, first, known, now))
      .map((p) => {
        const score = Math.min(p.score, ceiling);
        return { ...p, score, band: routeBand(score), ...(all ? { weak: true } : {}) };
      })
      .filter((p) => all || p.score >= ROUTE_FLOOR)
      .slice(0, OWN_ROUTES);
  let routes = list(await ranked(g.connectors), false);
  if (!routes.length && !warm) {
    const ids = [...g.people.keys()].filter((id) => id !== target.id && known.has(id));
    const connections = ids.length
      ? await db.query<{ id: string }>(
          `select p.id from orbit.people p where p.user_id = $1::uuid and p.id = any($2::uuid[]) and ${FIRST_DEGREE}`,
          [g.userId, ids],
        )
      : [];
    if (connections.length) routes = list(await ranked(new Set(connections.map((r) => r.id))), true);
  }
  if (!tie) return routes;
  const direct: Draft = {
    hops: [{ fromId: 'user', toId: target.id, weight: tie.weight, type: 'strength', text: tie.text }],
    score: tie.weight,
    band: tie.weight >= 0.4 ? 'strong' : 'possible',
  };
  if (warm)
    return [
      direct,
      ...routes.map((p, i) => ({ ...p, other: i === 0 ? ('first' as const) : ('more' as const) })),
    ];
  const at = routes.findIndex((p) => p.score < direct.score);
  return at < 0 ? [...routes, direct] : [...routes.slice(0, at), direct, ...routes.slice(at)];
}

/** The friends' routes among the student's own, by the web app's rules (engine/friendWays.ts withFriendPaths). */
export function mergeRoutes(own: Draft[], friends: Draft[], targetId: string): Draft[] {
  const mine = friends.filter((p) => p.hops[0]!.toId !== targetId);
  if (!mine.length) return own;
  const through = new Set(mine.map((p) => p.hops[0]!.toId));
  const kept = own.filter((p) => p.hops.length < 2 || !through.has(p.hops[0]!.toId));
  const lead =
    kept.some((p) => p.other) || Math.round((kept[0]?.score ?? 0) * 100) >= DIRECT_TIE_SCORE
      ? kept.filter((p) => p.hops.length === 1).slice(0, 1)
      : [];
  const rest = [...kept.filter((p) => !lead.includes(p)), ...mine].sort((a, b) => b.score - a.score);
  return [
    ...lead,
    ...rest.map(({ other: _, ...p }, i) =>
      lead.length ? { ...p, other: i === 0 ? ('first' as const) : ('more' as const) } : p,
    ),
  ];
}

// ---- the outside sources ---------------------------------------------------------------------------------------------

/**
 * What LinkedIn and the warm-intro service say of the target, put into the graph: ties when the student has the person,
 * candidates for this answer when not. `more` when a source that is on has not been asked, or not for 30 days.
 */
async function askOutside(
  db: Db,
  g: LoadedGraph,
  target: ExternalTarget & { kind: 'person' },
  o: Outside,
): Promise<{ candidates: ExternalCandidate[]; more: boolean }> {
  const s = o.services;
  const ext = await externalFor(
    s,
    g.userId,
    target,
    o.deep ? { capMs: OUTSIDE_CAP_MS, behind: o.behind } : { cachedOnly: true },
  );
  if (o.deep && target.personId) {
    await keepExternal(db, g, ext);
    return { candidates: [], more: false };
  }
  const candidates = ext.candidates.flatMap((c): ExternalCandidate[] =>
    c.personId && c.personId !== target.personId
      ? [
          {
            introducerId: c.personId,
            kind: c.source,
            warmth: c.warmth,
            seenAt: s.now().toISOString(),
          },
        ]
      : [],
  );
  await addIntroducers(
    db,
    g,
    candidates.map((c) => c.introducerId),
  );
  const off = ext.unasked?.length ? await providersOff(db) : new Set<string>();
  const more = !!ext.unasked?.some((x) => !off.has(x === 'mutuals' ? 'unipile_reads' : 'village'));
  return { candidates, more };
}

// ---- the answer -------------------------------------------------------------------------------------------------------

export async function lookupProfile(
  db: Db,
  userId: string,
  profile: ExtensionProfile,
  o: LookupOptions,
): Promise<ExtensionLookupResponse> {
  const { now, src = NO_SOURCES } = o;
  const keys = profileKeys(profile);
  const [hit, own] = await Promise.all([personForProfile(db, userId, keys), isOwnProfile(db, userId, keys)]);
  const role = parseHeadline(profile.headline);
  const name = profile.name.trim() || profile.slug;
  const standIn: ExtensionPerson = {
    id: `li:${profile.slug}`,
    displayName: name,
    firstName: parseName(name).first || name.split(/\s+/)[0]!,
    ...(profile.photoUrl ? { photoUrl: profile.photoUrl } : {}),
    linkedinUrl: `https://www.linkedin.com/in/${profile.slug}`,
    ...(role.title ? { title: role.title } : {}),
    ...(profile.company || role.company ? { company: profile.company || role.company } : {}),
    strength: 0,
    inOrbit: false,
  };
  if (own || hit?.isSelf)
    return { target: standIn, self: true, routes: [], people: { [standIn.id]: standIn } };

  // someone known only from a source out of use is not one of the student's people for now
  const person = hit && (await routePeopleByIds(db, userId, [hit.id], now, src)).get(hit.id);
  const targetId = person?.id ?? standIn.id;
  const memberId = keys.memberId ?? person?.memberId;
  const [g, mutuals, { layer: byProfile, ownIds }, byPerson, unusedOff] = await Promise.all([
    person ? loadNeighbourhood(db, userId, person.id, now, src) : emptyNeighbourhood(db, userId, now, src),
    mutualsOnPage(db, userId, profile.mutuals ?? []),
    friendLayerForProfile(
      db,
      userId,
      { members: memberId ? [memberId] : [], slugs: keys.slug ? [keys.slug] : [] },
      targetId,
      src.hidden,
    ),
    person ? friendLayerForPerson(db, userId, person.id, src.hidden) : undefined,
    hit && !person ? leftAlone(db, userId, hit.id) : false,
  ]);
  const target: GraphPerson = person ?? {
    id: standIn.id,
    name: standIn.firstName,
    displayName: standIn.displayName,
    score: 0,
    isAlumni: false,
    title: standIn.title,
    org: standIn.company,
    doNotContact: false,
  };
  const introducers = mutuals.filter((id) => id !== targetId);
  await addRoutePeople(db, g, introducers);

  // a friend on Orbit who is also one of the student's people stands as that person, and says yes like a friend
  const layer: FriendLayer = {
    friends: byProfile.friends,
    shares: [...(byPerson?.shares ?? []), ...byProfile.shares],
  };
  const asPeople = await friendsAsPeople(db, userId, layer.friends);
  const nodeOf = new Map([...asPeople].map(([personId, node]) => [node, personId]));
  await addRoutePeople(db, g, [...asPeople.keys()]);

  // nobody to be introduced to: hidden, do not contact, a cold pitch, a minor, or the same person under another of the
  // student's own records that is
  const others = await routePeopleByIds(
    db,
    userId,
    ownIds.filter((id) => id !== targetId),
    now,
    src,
  );
  const off =
    unusedOff ||
    target.hidden ||
    target.doNotContact ||
    looksLikeMinor({ title: target.title, headline: profile.headline }) ||
    [...others.values()].some((p) => p.hidden || p.doNotContact);
  const said =
    o.outside && !off
      ? await askOutside(
          db,
          g,
          {
            kind: 'person',
            personId: person?.id,
            memberId: person?.memberId ?? keys.memberId,
            linkedinUrl: person?.linkedinUrl ?? standIn.linkedinUrl,
            name: target.displayName,
            company: target.org,
          },
          o.outside,
        )
      : { candidates: [], more: false };

  const known = await knownPeople(db, userId, [...g.people.keys()]);
  if (person && !known.has(person.id))
    for (const [id, k] of await knownPeople(db, userId, [person.id])) known.set(id, k);
  // the tie the web app counts, a bare connection's included
  for (const [id, p] of g.people) {
    const k = known.get(id);
    if (k) p.score = Math.round(k.tie * 100);
  }
  for (const f of layer.friends) {
    const p = g.people.get(nodeOf.get(friendNode(f.userId)) ?? '');
    if (!f.friendshipId || !p) continue;
    p.pAsk = FRIEND_ASK_P;
    g.connectors.add(p.id);
  }

  const targetKnown = person ? known.get(person.id) : undefined;
  const card: ExtensionPerson = targetKnown
    ? { ...standIn, ...targetKnown.card, photoUrl: targetKnown.card.photoUrl ?? standIn.photoUrl }
    : standIn;
  if (!card.photoUrl) delete card.photoUrl;
  if (asPeople.has(targetId)) card.friend = true;
  const people: Record<string, ExtensionPerson> = { [card.id]: card };

  if (off) return { target: card, routes: [], people };

  // LinkedIn's own page says the two are connected before Orbit has their connections
  const weight = Math.max(targetKnown?.tie ?? 0, profile.degree === 1 ? CONNECTED_WEIGHT : 0);
  const tie = weight
    ? {
        weight,
        text: targetKnown?.tie
          ? describeUserTie(targetKnown.person, now)
          : `You're connected with ${card.firstName} on LinkedIn`,
      }
    : undefined;
  const onPage = introducers.map(
    (id): ExternalCandidate => ({
      introducerId: id,
      kind: 'linkedin_mutual',
      seenAt: now.toISOString(),
    }),
  );
  const mine = await ownRoutes(db, g, target, tie, [...onPage, ...said.candidates], known, now);
  const friendRoutes = friendPathsTo(layer, target, now)
    .filter((p) => isFriendNode(p.nodes[1]!))
    .map((p) => drawnFriend(p, layer, nodeOf.get(p.nodes[1]!) ?? p.nodes[1]!, targetId))
    .filter((p): p is Draft => !!p);
  const drafts = mergeRoutes(mine, friendRoutes, targetId).slice(0, LOOKUP_ROUTES);

  await addPeople(db, people, drafts, known, layer.friends);
  for (const personId of asPeople.keys()) if (people[personId]) people[personId]!.friend = true;
  const asks = await asksFor(db, userId, drafts, person?.id, people, o);
  const routes: ExtensionRoute[] = [];
  for (const [i, { share: _, ...r }] of drafts.entries())
    routes.push({
      ...r,
      id: await pathId(userId, ['user', ...r.hops.map((h) => h.toId)]),
      ask: asks[i]!,
    });
  return { ...(said.more ? { more: true } : {}), target: card, routes, people };
}

/** Everyone on the routes: the student's people as they are, a friend who is not one of them from their own account. */
async function addPeople(
  db: Db,
  people: Record<string, ExtensionPerson>,
  drafts: readonly Draft[],
  known: ReadonlyMap<string, Known>,
  friends: readonly SharingFriend[],
): Promise<void> {
  const nodes = new Set(drafts.flatMap((r) => r.hops.map((h) => h.toId)));
  const strangers = friends.filter((f) => nodes.has(friendNode(f.userId)));
  const rows = strangers.length
    ? await db.sql<{ id: string; avatar_url: string | null; slug: string | null }>`
        select u.id, u.avatar_url, s.linkedin_slug as slug from orbit.users u
          left join orbit.people s on s.user_id = u.id and s.is_self and s.deleted_at is null
         where u.id = any(${strangers.map((f) => f.userId)}::uuid[])`
    : [];
  for (const id of nodes) {
    if (people[id]) continue;
    const k = known.get(id);
    if (k) {
      people[id] = k.card;
      continue;
    }
    const f = strangers.find((x) => friendNode(x.userId) === id);
    if (!f) continue;
    const row = rows.find((r) => r.id === f.userId);
    people[id] = {
      id,
      displayName: f.name,
      firstName: f.firstName,
      ...(row?.avatar_url ? { photoUrl: row.avatar_url } : {}),
      ...(row?.slug ? { linkedinUrl: `https://www.linkedin.com/in/${row.slug}` } : {}),
      strength: 0,
      friend: true,
      inOrbit: false,
    };
  }
}

/** What asking for each route takes, and an ask for it that already waits. */
async function asksFor(
  db: Db,
  userId: string,
  drafts: readonly Draft[],
  targetPersonId: string | undefined,
  people: Record<string, ExtensionPerson>,
  o: LookupOptions,
): Promise<ExtensionAsk[]> {
  const viaFriends = drafts.filter((r) => r.share && r.friend);
  const viaPeople = drafts.filter((r) => !r.share && r.hops.length > 1).map((r) => r.hops[0]!.toId);
  const [friendAsks, personAsks, reach] = await Promise.all([
    viaFriends.length
      ? db.sql<{ friend: string; target: string; at: Date | string; sent: boolean }>`
          select friend_user_id as friend, target_person_id as target, created_at as at, sent_at is not null as sent
            from orbit.friend_intro_asks
           where asker_user_id = ${userId}::uuid and status = 'asked'
             and target_person_id = any(${viaFriends.map((r) => r.share!.personId)}::uuid[])
             and created_at >= ${new Date(o.now.getTime() - FRIEND_ASK_DAYS * DAY)}::timestamptz
           order by created_at desc`
      : [],
    targetPersonId && viaPeople.length
      ? openAsks(db, userId, targetPersonId, viaPeople, o.now)
      : new Map<string, string>(),
    Promise.all(
      [...new Set(viaFriends.map((r) => r.friend!.userId))].map(
        async (id) => [id, await o.friendReach(id)] as const,
      ),
    ),
  ]);
  const reachOf = new Map(reach);
  return drafts.map((r): ExtensionAsk => {
    if (r.hops.length === 1) return { kind: 'write' };
    if (r.share && r.friend) {
      const { userId: friendUserId } = r.friend;
      const way = reachOf.get(friendUserId)!;
      const waiting = friendAsks.find((a) => a.friend === friendUserId && a.target === r.share!.personId);
      return {
        kind: 'friend',
        friendUserId,
        targetPersonId: r.share.personId,
        linkedin: way.ok,
        ...(way.ok ? {} : { why: way.why }),
        closeness: r.share.closeness,
        ...(waiting ? { asked: { at: iso(waiting.at)!, sent: waiting.sent } } : {}),
      };
    }
    const personId = r.hops[0]!.toId;
    const linkedinUrl = people[personId]?.linkedinUrl;
    const at = personAsks.get(personId);
    return {
      kind: 'person',
      personId,
      ...(linkedinUrl ? { linkedinUrl } : {}),
      ...(at ? { asked: { at } } : {}),
    };
  });
}

/** When the student last asked each of these people for an introduction to this person, while it still waits. */
export async function openAsks(
  db: Db,
  userId: string,
  targetPersonId: string,
  introducers: readonly string[],
  now: Date,
): Promise<Map<string, string>> {
  const rows = await db.sql<{ id: string; at: Date | string }>`
    select introducer_person_id as id, max(asked_at) as at from orbit.intro_requests
     where user_id = ${userId}::uuid and target_person_id = ${targetPersonId}::uuid and status = 'asked'
       and introducer_person_id = any(${[...introducers]}::uuid[])
       and asked_at >= ${new Date(now.getTime() - PERSON_ASK_DAYS * DAY)}::timestamptz
     group by introducer_person_id`;
  return new Map(rows.map((r) => [r.id, iso(r.at)!]));
}
