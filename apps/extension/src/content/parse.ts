/**
 * Reads the two answers the import takes from LinkedIn: the connections list and "me". Both come in two shapes, the
 * plain one (things nested where they belong) and the normalized one (every thing once in `included`, pointed at by
 * its urn), and both are read here. Only the fields of ExtensionConnection are taken; the rest is dropped on the
 * spot. An answer that is neither shape gives undefined: the import stops and says so, it never guesses.
 */
import type { ExtensionConnection } from '@orbit/core/extension';
import { isMemberId, isSlug } from '../shared/ids';
import type { ConnectionsPage, LinkedInSelf } from '../shared/messages';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function text(v: unknown, max = 400): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : undefined;
}

/** The member id inside a profile's urn: "urn:li:fsd_profile:ACoAA…" → "ACoAA…". */
export function memberIdOf(urn: unknown): string | undefined {
  if (typeof urn !== 'string') return undefined;
  const id = urn.match(
    /^urn:li:(?:fsd_profile|fs_miniProfile|fs_profile|fs_normalized_profile):([\w-]+)$/,
  )?.[1];
  return isMemberId(id) ? id : undefined;
}

/** The things of a normalized answer by urn. */
function indexOf(json: Obj): Map<string, Obj> {
  const by = new Map<string, Obj>();
  if (Array.isArray(json.included)) {
    for (const x of json.included) {
      if (isObj(x) && typeof x.entityUrn === 'string') by.set(x.entityUrn, x);
    }
  }
  return by;
}

/** A field of a thing, held in place (`name`) or pointed at by its urn (`*name`, or a urn as the value). */
function follow(from: Obj, name: string, by: Map<string, Obj>): Obj | undefined {
  for (const v of [from[name], from[`*${name}`]]) {
    if (isObj(v)) return v;
    if (typeof v === 'string' && by.has(v)) return by.get(v);
  }
  return undefined;
}

/** The first picture (a root address and its sizes) inside a value, a few levels down. */
function findPicture(v: unknown, depth = 0): { rootUrl: string; artifacts: Obj[] } | undefined {
  if (!isObj(v) || depth > 5) return undefined;
  if (typeof v.rootUrl === 'string' && Array.isArray(v.artifacts)) {
    return { rootUrl: v.rootUrl, artifacts: v.artifacts.filter(isObj) };
  }
  for (const k of Object.keys(v)) {
    const found = findPicture(v[k], depth + 1);
    if (found) return found;
  }
  return undefined;
}

/** A face about 200 pixels wide: the smallest size that is at least that, or the largest there is. */
function photoOf(profile: Obj): string | undefined {
  const pic = findPicture(profile.profilePicture) ?? findPicture(profile.picture);
  if (!pic) return undefined;
  const sizes = pic.artifacts
    .map((a) => ({ width: Number(a.width) || 0, path: a.fileIdentifyingUrlPathSegment }))
    .filter((a): a is { width: number; path: string } => typeof a.path === 'string')
    .sort((a, b) => a.width - b.width);
  const pick = sizes.find((a) => a.width >= 200) ?? sizes.at(-1);
  if (!pick) return undefined;
  try {
    const url = new URL(pic.rootUrl + pick.path);
    return url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function when(v: unknown): string | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  const ms = v < 1e12 ? v * 1000 : v;
  // LinkedIn opened in 2003; a day ahead allows for clocks
  if (ms < Date.UTC(2003, 0, 1) || ms > Date.now() + 86_400_000) return undefined;
  return new Date(ms).toISOString();
}

function connectionOf(el: Obj, by: Map<string, Obj>): ExtensionConnection | undefined {
  const profile =
    follow(el, 'connectedMemberResolutionResult', by) ??
    follow(el, 'connectedMember', by) ??
    follow(el, 'miniProfile', by);
  if (!profile) return undefined;
  const memberId = memberIdOf(profile.entityUrn) ?? memberIdOf(el.connectedMember);
  const firstName = text(profile.firstName, 100) ?? '';
  const lastName = text(profile.lastName, 100) ?? '';
  if (!memberId || (!firstName && !lastName)) return undefined;
  const c: ExtensionConnection = { memberId, firstName, lastName };
  const slug = profile.publicIdentifier;
  const headline = text(profile.headline) ?? text(profile.occupation);
  const photoUrl = photoOf(profile);
  const connectedAt = when(el.createdAt);
  if (isSlug(slug)) c.slug = slug;
  if (headline) c.headline = headline;
  if (photoUrl) c.photoUrl = photoUrl;
  if (connectedAt) c.connectedAt = connectedAt;
  return c;
}

export function parseConnections(json: unknown): ConnectionsPage | undefined {
  if (!isObj(json)) return undefined;
  const by = indexOf(json);
  const root = isObj(json.data) ? json.data : json;
  const list = Array.isArray(root['*elements']) ? root['*elements'] : root.elements;
  if (!Array.isArray(list)) return undefined;

  const connections: ExtensionConnection[] = [];
  const seen = new Set<string>();
  for (const el of list) {
    const thing = isObj(el) ? el : typeof el === 'string' ? by.get(el) : undefined;
    const c = thing && connectionOf(thing, by);
    if (c && !seen.has(c.memberId)) {
      seen.add(c.memberId);
      connections.push(c);
    }
  }
  // a closed account is listed without a profile, and that is fine; a page of nothing but those is a new shape
  if (list.length >= 5 && connections.length === 0) return undefined;

  const total = isObj(root.paging) ? Number(root.paging.total) : 0;
  return { listed: list.length, connections, ...(total > 0 ? { total } : {}) };
}

export function parseSelf(json: unknown): LinkedInSelf | undefined {
  if (!isObj(json)) return undefined;
  const by = indexOf(json);
  const root = isObj(json.data) ? json.data : json;
  const mini = follow(root, 'miniProfile', by);
  const memberId = memberIdOf(mini?.entityUrn) ?? memberIdOf(mini?.dashEntityUrn);
  if (!mini || !memberId) return undefined;
  const slug = mini.publicIdentifier;
  const name = text([mini.firstName, mini.lastName].filter((x) => typeof x === 'string').join(' '), 200);
  return { memberId, ...(isSlug(slug) ? { slug } : {}), ...(name ? { name } : {}) };
}
