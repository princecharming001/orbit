/**
 * Orbit's connector proxy: Unipile (live LinkedIn: hosted connect, the student's connections, mutual connections,
 * unlinking) and Village (warm intro paths). Both third-party keys stay on the server here, never in the browser.
 * Only Orbit's own origins may call it, only the routes below, and each visitor (hashed IP) only so often. Kept free
 * of Deno APIs so it runs under Node tests.
 *
 * Routes (POST, JSON):
 *   /connect/start, /connect/status, /relations, /mutuals, /disconnect, /send,
 *   /inbox, /search, /me, /chats/history, /posts/activity, /engagement, /ledger, /account -> Unipile
 *   /paths                                                                     -> Village
 *   /profile, /company, /photo (Unipile), /web (Exa), /providers   -> enrichment (plan 17 E, block at the end)
 *
 * A connected account's routes need the account token /connect/status handed out (an HMAC of the account id with
 * the server's signing key), so knowing someone's Unipile account id is not enough to read their connections or
 * send as them. /send sends one message the student approved: a direct message to a connection, or a connection
 * request with a note to anyone else, at most ORBIT_LINKEDIN_SENDS_PER_DAY (25) per account per day. /inbox reads
 * the account's recent LinkedIn messages (so replies reach the pipeline on their own) and /search runs a LinkedIn
 * people search beyond the student's own network. /chats/history reads the student's 1:1 LinkedIn chats (full
 * history, or since a checkpoint) and /posts/activity the comments and reactions on their recent posts and their own
 * comments on others' posts. Both page with a signed cursor of their own until it comes back null, so nothing is
 * skipped silently. /engagement (plan 21) reads one page of a third party's public activity per call: their posts,
 * the posts and comments they reacted to, their comments, or the comments under one post, ids and dates only (never
 * comment text), each upstream call spaced by a random 400-1,500 ms.
 *
 * LinkedIn reads other than messaging come out of three ledgers per Unipile account per day (plan 21 §6), Unipile's
 * per-action guidance: `profile` (ORBIT_LINKEDIN_PROFILE_READS_PER_DAY, 100), `posts`
 * (ORBIT_LINKEDIN_POST_READS_PER_DAY, 100) and `search` (ORBIT_LINKEDIN_SEARCH_CALLS_PER_DAY, 100 calls, about 1,000
 * result rows). Within a ledger each kind of caller may fill it only up to its own ceiling, so what matters most is
 * never starved by what matters less (LEDGER_CEILINGS): the target's profile read in /mutuals up to 100%, so /mutuals
 * always keeps the last 15%; /profile with purpose "route" 85%, enrichment /profile and /company 50%, /photo 30%;
 * /engagement 100% and /posts/activity 85% (one unit per LinkedIn read); /mutuals pages 100% and Discover's /search 70%.
 * Background work (enrichment, photos, Discover) stops early on purpose: at least 50 profile reads and 30 searches a day
 * stay for what the student opens, so "who knows them" is never refused because the network was being filled in.
 * /ledger reports the day's use without counting anything. Sends keep their own bucket.
 *
 * Every route but /providers and /connect/notify is a signed-in member's (`members`, _shared/membership.ts): the browser
 * sends the student's Orbit session as `x-orbit-session`, and without a membership the answer is 402
 * `membership_required` before any provider is reached.
 *
 * A route whose provider key is not set returns 503 with x-orbit-connector: unconfigured, so the app shows the
 * CSV fallback (or its own graph) instead. Pasting the key as a function secret turns it on with no redeploy of
 * the app. The exact upstream request and response mapping lives in the adapter functions, so a live test with real
 * keys only changes this file (Village's lives in _shared/providers/village.ts, shared with the server).
 */

import {
  accountTokenOk,
  LINK_CREATED,
  linkedBrowserKept,
  postgrestLinkCreated,
} from '../_shared/accountToken.ts';
import { timingSafeEqual } from '../_shared/crypto.ts';
import {
  DEFAULT_TARGET_LIMITS,
  normTarget,
  SWARM_KIND,
  type TargetLimits,
  type TargetTake,
  type TargetVerdict,
  targetVerdict,
} from '../_shared/linkedinTargets.ts';
import { MEMBERSHIP_REQUIRED, type MemberGate, requestMember } from '../_shared/membership.ts';
import { clientIp, defaultOrigins } from '../_shared/origins.ts';
import { type PostingDeps, readPosting } from '../_shared/postings.ts';
import { EXA_SEARCH_USD } from '../_shared/providers/exa.ts';
import {
  answerOf,
  COMPANY_RETRY_MS,
  type CompanyAnswer,
  type CompanyCache,
  type CompanyPick,
  type CompanyRow,
  companyByName,
  companyNameKey,
  companyPage,
  copyLogo as copyCompanyLogo,
  isLinkedInImage,
  keepProfileLogos,
  LOOKUP_RULES,
  lookupCompany,
  pickAnswer,
  rowSettled,
  searchCompanies,
  searchName,
  storageLogoWriter,
} from '../_shared/providers/linkedinCompanies.ts';
import {
  companyIntros,
  createVillage,
  personIntros,
  VILLAGE_COMPANY_CREDITS,
  VILLAGE_PERSON_CREDITS,
  VILLAGE_USD_PER_CREDIT,
  type Village,
  type VillageIntro,
  type VillageUser,
} from '../_shared/providers/village';
import { ACTION_TTL_MS, SENDS_PAUSED_TAP_TEXT } from '../_shared/switches.ts';
import { isTimeout, TimedOut, timedFetch } from '../_shared/timedFetch.ts';
import {
  aliases,
  type CallCount,
  type CallSink,
  covers,
  getPerson,
  getPhoto,
  getViewer,
  keepOwnPhoto,
  keepReadPhoto,
  mutualsKey,
  type PhotoWriter,
  putPerson,
  putViewer,
  VIEWER_DAYS,
} from './people.ts';

export type { CompanyAnswer, CompanyCache, CompanyRow };
export { COMPANY_RETRY_MS, clientIp, companyNameKey, defaultOrigins, isLinkedInImage };

export interface Limits {
  perMinute: number;
  perDay: number;
}
/** A sync pages 200 connections per call, so the minute limit leaves room for a large network. */
export const DEFAULT_LIMITS: Limits = { perMinute: 120, perDay: 3000 };

export interface Bucket {
  key: string;
  limit: number;
  expires: string;
}
/** Increment every bucket and say whether all stayed within their limits (the same store orbit-claude uses). */
export interface Take {
  (buckets: Bucket[]): Promise<{ allowed: boolean; over?: string }>;
  /** how far each key has been counted, without counting it (0 for one never taken or expired) */
  peek?: (keys: string[]) => Promise<number[]>;
}

export interface ConnectorDeps {
  /**
   * Members only (_shared/membership.ts): set, every route but /providers and Unipile's /connect/notify needs the
   * student's Orbit session (`x-orbit-session`) and a membership; without one it answers 401 `signed_out` or 402
   * `membership_required` and reaches no provider. Unset (tests, a copy without accounts), nobody is asked.
   */
  members?: MemberGate;
  /**
   * whether the owner's `sends` stop button is on (orbit_private.provider_switches, _shared/switches.ts): while it
   * is off /send sends nothing and says so. Absent, or a store that cannot answer, means on
   */
  sendsOn?: () => Promise<boolean>;
  unipileKey: string | undefined;
  unipileBase: string | undefined; // e.g. https://api{dc}.unipile.com:{port}
  /** Village app secret key (VILLAGE_SECRET_KEY, or VILLAGE_API_KEY) */
  villageKey: string | undefined;
  villageBase: string | undefined;
  /** who Village provisions this deployment's paths for (VILLAGE_EXTERNAL_USER_ID, VILLAGE_USER_EMAIL) */
  villageUser?: VillageUser;
  origins: (origin: string) => boolean;
  /** the request counters; without one, an in-memory counter per function instance is used */
  take?: Take;
  limits?: Limits;
  /** salt for the visitor hash, so stored buckets never hold a raw IP */
  salt?: string;
  now?: () => Date;
  fetch?: typeof fetch;
  /** enrichment (plan 17 E): profile and company budgets, and the optional web and people-data keys */
  enrichment?: EnrichmentDeps;
  /** the reference for a new hosted connect (tests pin it) */
  newRef?: () => string;
  /** signs account tokens (the service role key in production); without it account routes are refused */
  signingKey?: string;
  /** whether an account was linked through /connect/start (first-version tokens open only those); Unipile by default */
  browserKept?: (accountId: string) => Promise<boolean>;
  /** LinkedIn messages and requests one account may send per day */
  sendsPerDay?: number;
  /** each LinkedIn ledger's daily total per account (DEFAULT_LEDGER for any left out) */
  ledger?: Partial<LedgerTotals>;
  /** waits between paced upstream calls (tests pass one that returns at once) */
  sleep?: (ms: number) => Promise<void>;
  /** 0 <= x < 1, for the random spacing (tests pin it) */
  random?: () => number;
  /** where Unipile reports the account a hosted sign-in produced; without it only the older account-list match runs */
  links?: LinkStore;
  /** this function's public address, for Unipile's notify_url */
  publicUrl?: string;
  /** job postings (plan 23 §4.1): the model key, the shared cache, and how many reads a visitor gets a day */
  postings?: PostingDeps & { perDay?: number };
  /** public LinkedIn reads shared across students for a day (SharedReads); without it every read is the account's */
  shared?: SharedReads;
  /** LinkedIn companies found once and kept for every student, with their logos in Orbit's own storage */
  companies?: CompanyCache;
  /** plan 41: people's photos copied into Orbit's storage, so a picture is read from LinkedIn once */
  photos?: PhotoWriter;
  /** plan 41: the daily count of LinkedIn reads made, saved and refused, per account, ledger and caller */
  calls?: CallSink;
  /**
   * The swarm limit (_shared/linkedinTargets.ts): asked before a read aimed at one person (/mutuals, /profile and
   * /photo when they really read from LinkedIn). Refused: no read, nothing stored, `busy` with when to try again.
   * Without it nothing is asked.
   */
  targetTake?: TargetTake;
  /**
   * Plan 34 E1: one orbit.usage_ledger row per paid call these routes make (Exa from /web, Village from /paths),
   * with no user and the visitor hash as the account, so the daily cost view misses nothing. Without it nothing is
   * recorded.
   */
  usage?: UsageSink;
}

/** One paid call a browser route made: the provider, what it was, credits or calls, and dollars. */
export interface UsageRow {
  provider: 'exa' | 'village' | 'anthropic';
  operation: string;
  units: number;
  costUsd: number;
  /** the visitor hash, never a raw IP */
  accountId: string;
}
export type UsageSink = (row: UsageRow) => Promise<void>;

/** Records a usage row without ever failing the route that paid for it. */
async function recordQuietly(sink: UsageSink | undefined, row: UsageRow): Promise<void> {
  if (!sink) return;
  try {
    await sink(row);
  } catch {
    // the cost view misses one row; the student's answer does not wait on it
  }
}

/**
 * Public LinkedIn reads kept a day and shared across students (supabase/migrations/20261027_orbit_linkedin_shared.sql).
 * When many students look at the same person, one account reads them and the rest get that copy: LinkedIn never sees
 * a crowd of accounts opening one profile, and nobody spends a read twice. Only what anyone would see is kept
 * (publicProfile drops contact details and network distance); keys are hashes.
 */
export interface SharedReads {
  get(key: string): Promise<Record<string, unknown> | undefined>;
  /** kept `days` (1 by default): public activity changes daily, a profile's work history much more slowly */
  put(key: string, value: Record<string, unknown>, days?: number): Promise<void>;
}

export function memorySharedReads(): SharedReads {
  const m = new Map<string, Record<string, unknown>>();
  return {
    get: async (k) => m.get(k),
    put: async (k, v) => {
      m.set(k, v);
    },
  };
}

export function memoryCompanyCache(): CompanyCache & {
  rows: Map<string, CompanyRow>;
  picks: Map<string, CompanyPick>;
} {
  const rows = new Map<string, CompanyRow>();
  const picks = new Map<string, CompanyPick>();
  return {
    rows,
    picks,
    getMany: async (keys) =>
      Object.fromEntries(keys.flatMap((k) => (rows.has(k) ? [[k, rows.get(k)!]] : []))),
    put: async (row) => {
      const had = rows.get(row.key);
      // as orbit_linkedin_companies_put: a stored logo stays only for the same company still found
      const keep = row.status === 'found' && had?.companyId === row.companyId ? had?.logoUrl : undefined;
      rows.set(row.key, { ...row, logoUrl: row.logoUrl ?? keep });
    },
    storeLogo: async (id) => `https://logos.test/${id}.png`,
    getPicks: async (accountId, keys) =>
      Object.fromEntries(
        keys.flatMap((k) => {
          const p = picks.get(`${accountId}|${k}`);
          return p ? [[k, p]] : [];
        }),
      ),
    putPick: async (accountId, pick) => {
      const had = picks.get(`${accountId}|${pick.key}`);
      // as orbit_linkedin_company_picks_put: the student's own pick is never replaced by a position
      if (had?.source === 'student' && pick.source !== 'student') return;
      picks.set(`${accountId}|${pick.key}`, pick);
    },
  };
}

/** The company cache over PostgREST (orbit_private.linkedin_companies) and Supabase Storage (bucket company-logos). */
export function postgrestCompanyCache(
  url: string,
  serviceKey: string,
  doFetch: typeof fetch = fetch,
): CompanyCache {
  const auth = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
  const rpc = (fn: string, args: Record<string, unknown>) =>
    doFetch(`${url}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify(args),
    });
  return {
    getMany: async (keys) => {
      if (!keys.length) return {};
      const r = await rpc('orbit_linkedin_companies_get', { p_keys: keys });
      if (!r.ok) return {};
      const rows = ((await r.json()) as Record<string, unknown>[] | null) ?? [];
      return Object.fromEntries(
        rows.map((x) => [
          String(x.key),
          {
            key: String(x.key),
            status: x.status as CompanyRow['status'],
            companyId: (x.company_id as string | null) ?? undefined,
            publicIdentifier: (x.public_identifier as string | null) ?? undefined,
            name: (x.name as string | null) ?? undefined,
            logoUrl: (x.logo_url as string | null) ?? undefined,
            checkedAt: String(x.checked_at),
            rules: Number(x.rules ?? 1),
          },
        ]),
      );
    },
    put: async (row) => {
      await rpc('orbit_linkedin_companies_put2', {
        p_key: row.key,
        p_status: row.status,
        p_company_id: row.companyId ?? null,
        p_public_identifier: row.publicIdentifier ?? null,
        p_name: row.name ?? null,
        p_logo_url: row.logoUrl ?? null,
        p_rules: row.rules ?? LOOKUP_RULES,
      });
    },
    storeLogo: storageLogoWriter(url, serviceKey, doFetch),
    getPicks: async (accountId, keys) => {
      if (!keys.length || !accountId) return {};
      const r = await rpc('orbit_linkedin_company_picks_get', { p_account: accountId, p_keys: keys });
      if (!r.ok) return {};
      const rows = ((await r.json()) as Record<string, unknown>[] | null) ?? [];
      return Object.fromEntries(
        rows.map((x) => [
          String(x.key),
          {
            key: String(x.key),
            companyId: String(x.company_id),
            publicIdentifier: (x.public_identifier as string | null) ?? undefined,
            name: (x.name as string | null) ?? undefined,
            logoUrl: (x.logo_url as string | null) ?? undefined,
            source: x.source === 'student' ? 'student' : 'position',
          } satisfies CompanyPick,
        ]),
      );
    },
    putPick: async (accountId, p) => {
      await rpc('orbit_linkedin_company_picks_put', {
        p_account: accountId,
        p_key: p.key,
        p_company_id: p.companyId,
        p_public_identifier: p.publicIdentifier ?? null,
        p_name: p.name ?? null,
        p_logo_url: p.logoUrl ?? null,
        p_source: p.source,
      });
    },
  };
}

/** The shared reads over PostgREST: two service-role-only functions over orbit_private.linkedin_shared. */
export function postgrestSharedReads(
  url: string,
  serviceKey: string,
  doFetch: typeof fetch = fetch,
): SharedReads {
  const headers = {
    'content-type': 'application/json',
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
  };
  return {
    get: async (key) => {
      const r = await doFetch(`${url}/rest/v1/rpc/orbit_linkedin_shared_get`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ p_key: key }),
      });
      if (!r.ok) return undefined;
      return ((await r.json()) as Record<string, unknown> | null) ?? undefined;
    },
    put: async (key, value, days = 1) => {
      await doFetch(`${url}/rest/v1/rpc/orbit_linkedin_shared_put`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ p_key: key, p_value: value, p_days: days }),
      });
    },
  };
}

/**
 * The swarm limit over PostgREST: public.orbit_linkedin_target_take, a service-role-only function. A store that
 * cannot be asked throws, and the route answers 503 (a read is never made uncounted).
 */
export function postgrestTargetTake(
  url: string,
  serviceKey: string,
  limits: Partial<TargetLimits> = {},
  doFetch: typeof fetch = fetch,
): TargetTake {
  const { accountsPerDay, gapSeconds } = { ...DEFAULT_TARGET_LIMITS, ...limits };
  return async (accountId, target) => {
    const r = await doFetch(`${url}/rest/v1/rpc/orbit_linkedin_target_take`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      },
      body: JSON.stringify({
        p_target: target,
        p_account: accountId,
        p_max_accounts: accountsPerDay,
        p_gap_seconds: gapSeconds,
      }),
    });
    if (!r.ok) throw new StoreDown();
    return targetVerdict(await r.json());
  };
}

/** What a student is told when other students' accounts looked this person up lately. */
export const MUTUALS_LATER = 'Orbit will check who you both know a little later.';
export const PROFILE_LATER = 'Orbit will read this profile a little later.';

/**
 * May this account look this person up now (the swarm limit)? A refusal is counted for the day as kind 'swarm'.
 * Without a take, always. Throws StoreDown when the store cannot be asked.
 */
async function takeTarget(
  deps: ConnectorDeps,
  accountId: string,
  target: string,
  caller: string,
): Promise<TargetVerdict> {
  if (!deps.targetTake) return { allowed: true };
  let v: TargetVerdict;
  try {
    v = await deps.targetTake(accountId, normTarget(target), caller);
  } catch {
    throw new StoreDown();
  }
  if (!v.allowed) await countCalls(deps, { accountId, kind: SWARM_KIND, caller, refused: 1 });
  return v;
}

/** A shared read, or nothing when the store is missing or down (a miss: the account reads it as before). */
async function sharedGet(deps: ConnectorDeps, key: string): Promise<Record<string, unknown> | undefined> {
  if (!deps.shared) return undefined;
  return deps.shared.get(key).catch(() => undefined);
}
async function sharedPut(
  deps: ConnectorDeps,
  key: string,
  value: Record<string, unknown>,
  days?: number,
): Promise<void> {
  if (!deps.shared) return;
  await deps.shared.put(key, value, days).catch(() => undefined);
}

/** One row for the day's count of LinkedIn reads; the student's answer never waits on a count that failed. */
async function countCalls(deps: ConnectorDeps, row: CallCount): Promise<void> {
  if (!deps.calls || !row.accountId) return;
  await deps.calls(row).catch(() => undefined);
}

/** Which sections a profile read asks for, as the read and what is kept of it both name them. */
function profileWant(body: Record<string, unknown>): { sections: string[]; recommendations: boolean } {
  const sections = (Array.isArray(body.sections) ? body.sections : [])
    .map(String)
    .filter((x) => PROFILE_SECTIONS.has(x));
  return { sections: [...new Set(sections)].sort(), recommendations: body.recommendations === true };
}

/**
 * Plan 41: keep everything one profile read brought, so no other route reads this person again for it. The photo is
 * copied into storage (the answer carries the copy, which never expires), what depends on the reader is kept for this
 * account, and what anyone would see is kept for every student under each name LinkedIn has for them. A read LinkedIn
 * held sections back on is kept as a read of no sections.
 */
async function rememberRead(
  deps: ConnectorDeps,
  accountId: string,
  identifier: string,
  profile: ReturnType<typeof mapProfile>,
  pictures: (string | undefined)[],
  want: { sections: string[]; recommendations: boolean },
  doFetch: typeof fetch,
  now: Date,
): Promise<ReturnType<typeof mapProfile>> {
  if (!deps.shared) return profile;
  const ids = aliases([identifier, profile.providerId, profile.publicIdentifier]);
  const kept = await keepReadPhoto(
    deps.shared,
    deps.photos,
    { ids, providerId: profile.providerId, publicIdentifier: profile.publicIdentifier },
    pictures,
    doFetch,
    now,
  );
  const out = kept ? { ...profile, pictureUrl: kept } : profile;
  await putViewer(deps.shared, accountId, ids, {
    mutualCount: profile.mutualCount,
    distance: profile.distance,
    contact: profile.contact,
    at: now.toISOString(),
  });
  const whole = !profile.throttled.length;
  await putPerson(deps.shared, ids, {
    profile: publicProfile(out as Record<string, unknown>),
    sections: whole ? want.sections : [],
    recommendations: whole && want.recommendations,
    at: now.toISOString(),
  });
  return out;
}

/** The shared key for one profile read: who (as written), which sections, and whether recommendations were read. */
export async function profileShareKey(body: Record<string, unknown>): Promise<string | undefined> {
  const identifier = text(body.identifier, 200)?.toLowerCase();
  if (!identifier) return undefined;
  const sections = (Array.isArray(body.sections) ? body.sections : [])
    .map(String)
    .filter((x) => PROFILE_SECTIONS.has(x))
    .sort();
  return `p1:${await sha256(`${identifier}|${[...new Set(sections)].join(',')}|${body.recommendations === true}`)}`;
}

/** The shared key for the first page of someone's public activity (pages after it are the account's own). */
export async function engagementShareKey(r: EngagementRequest): Promise<string | undefined> {
  if (r.cursor) return undefined;
  return `e1:${await sha256(`${r.want}|${(r.want === 'thread' ? r.postId : r.memberId) ?? ''}`)}`;
}

/** What anyone on LinkedIn would see of a profile: never contact details or how far they are from the reader. */
export function publicProfile(p: Record<string, unknown>): Record<string, unknown> {
  const { distance: _d, contact: _c, mutualCount: _m, ...rest } = p;
  return rest;
}

/** Today's bucket for posting reads, per visitor: a fetch and a small model call each. */
export function postingBucket(visitor: string, now: Date, perDay: number): Bucket {
  const b = sendBucket(`visitor:${visitor}`, now, perDay);
  return { ...b, key: b.key.replace('connectors:send:', 'connectors:postings:') };
}

/** Which account each hosted sign-in produced (by the reference Orbit gave the sign-in link). */
export interface LinkStore {
  put(ref: string, accountId: string, status: string): Promise<void>;
  get(ref: string): Promise<string | undefined>;
  /** whether a sign-in made this account new: the proof a browser linked it (accountTokenOk) */
  created(accountId: string): Promise<boolean>;
}

export function memoryLinks(): LinkStore {
  const m = new Map<string, { id: string; status: string }>();
  return {
    put: async (ref, id, status) => {
      m.set(ref, { id, status });
    },
    get: async (ref) => m.get(ref)?.id,
    created: async (accountId) =>
      [...m.values()].some((l) => l.id === accountId && l.status === LINK_CREATED),
  };
}

/**
 * One of the owner's stop buttons over PostgREST (public.orbit_provider_enabled, service role only), read at most
 * every `ttlMs` so a flip holds within half a minute. A store that cannot answer counts as on.
 */
export function postgrestSwitchOn(
  url: string,
  serviceKey: string,
  name: string,
  doFetch: typeof fetch = fetch,
  ttlMs: number = ACTION_TTL_MS,
  clock: () => number = Date.now,
): () => Promise<boolean> {
  let kept: { at: number; on: Promise<boolean> } | undefined;
  return () => {
    if (kept && clock() - kept.at < ttlMs) return kept.on;
    const on = (async () => {
      try {
        const r = await doFetch(`${url}/rest/v1/rpc/orbit_provider_enabled`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            apikey: serviceKey,
            Authorization: `Bearer ${serviceKey}`,
          },
          body: JSON.stringify({ p: name }),
        });
        if (!r.ok) return true;
        return (await r.json()) !== false;
      } catch {
        return true;
      }
    })();
    kept = { at: clock(), on };
    return on;
  };
}

/** The links table (public.orbit_unipile_links) over PostgREST with the service role key. */
export function postgrestLinks(url: string, serviceKey: string, doFetch: typeof fetch = fetch): LinkStore {
  const headers = {
    'content-type': 'application/json',
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
  };
  return {
    put: async (ref, accountId, status) => {
      const r = await doFetch(`${url}/rest/v1/orbit_unipile_links?on_conflict=ref`, {
        method: 'POST',
        headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({ ref, account_id: accountId, status }),
      });
      if (!r.ok) throw new Error(`links store ${r.status}`);
    },
    get: async (ref) => {
      const r = await doFetch(
        `${url}/rest/v1/orbit_unipile_links?ref=eq.${encodeURIComponent(ref)}&select=account_id`,
        { headers },
      );
      if (!r.ok) throw new Error(`links store ${r.status}`);
      const rows = (await r.json()) as { account_id?: string }[];
      return rows[0]?.account_id || undefined;
    },
    created: postgrestLinkCreated(url, serviceKey, doFetch),
  };
}

/** A connected account's token: base64url HMAC-SHA256 of its id with the signing key. */
export async function accountToken(accountId: string, signingKey: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(signingKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`unipile-account:${accountId}`)),
  );
  return btoa(String.fromCharCode(...sig))
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

/** Constant-time check of an account token. */
async function tokenValid(
  accountId: string,
  token: unknown,
  signingKey: string | undefined,
): Promise<boolean> {
  if (!signingKey || !accountId || typeof token !== 'string' || !token) return false;
  const want = await accountToken(accountId, signingKey);
  if (want.length !== token.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ token.charCodeAt(i);
  return diff === 0;
}

/** The per-account send bucket for today. */
export function sendBucket(accountId: string, now: Date, perDay: number): Bucket {
  const day = now.toISOString().slice(0, 10);
  const end = new Date(`${day}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 1);
  return { key: `connectors:send:${day}:${accountId}`, limit: perDay, expires: end.toISOString() };
}

/** New companies one call may look up on LinkedIn (the rest wait for the next call); cached ones are always free. */
export const COMPANIES_PER_CALL = 8;

/**
 * Logos and LinkedIn ids for many companies at once (`names`, up to 60). Every company any student has found before is
 * answered from the shared cache with no LinkedIn read; up to COMPANIES_PER_CALL new ones are looked up on LinkedIn
 * (a company search, and its page when the search gives no logo), from the account's company ledger, and kept for
 * everyone. LinkedIn's logo is copied into Orbit's storage, so it never expires. A name LinkedIn cannot pin down (none,
 * or several of that name) is kept as such for a month, so nobody searches it again meanwhile.
 */
async function companiesRoute(
  deps: ConnectorDeps,
  body: Record<string, unknown>,
  ctx: {
    doFetch: typeof fetch;
    spend: <K extends LedgerKind>(kind: K, caller: LedgerCaller<K>) => Promise<boolean>;
    now: () => Date;
  },
): Promise<Record<string, unknown>> {
  const accountId = String(body.accountId ?? '');
  const names = (Array.isArray(body.names) ? body.names : [])
    .map((n) => text(n, 160))
    .filter((n): n is string => !!n)
    .slice(0, 60);
  // LinkedIn's id for a company, by the name sent, when a profile's position named it: read by id, nothing guessed
  const idsIn = (body.ids && typeof body.ids === 'object' ? body.ids : {}) as Record<string, unknown>;
  const byKey = new Map<string, string>();
  for (const n of names) {
    const k = companyNameKey(n);
    if (k && !byKey.has(k)) byKey.set(k, n);
  }
  const cache = deps.companies;
  // the name as written, and the company it names once cleaned ("Deel (YC 19)" is Deel): either answers
  const clean = new Map([...byKey].map(([k, n]) => [k, companyNameKey(searchName(n))] as const));
  const keys = [...new Set([...byKey.keys(), ...[...clean.values()].filter(Boolean)])];
  const rows = (cache ? await cache.getMany(keys).catch(() => ({})) : {}) as Record<string, CompanyRow>;
  // what this account's own people's positions, or the student, settled: before anything the shared list says
  const picks = (
    cache?.getPicks && accountId ? await cache.getPicks(accountId, [...byKey.keys()]).catch(() => ({})) : {}
  ) as Record<string, CompanyPick>;
  const now = ctx.now();
  const companies: Record<string, CompanyAnswer> = {};
  const misses: [string, string][] = [];
  for (const [key, name] of byKey) {
    const pick = picks[key];
    if (pick) {
      companies[name] = pickAnswer(pick);
      continue;
    }
    const own = rows[key];
    const cleaned = rows[clean.get(key) ?? ''];
    const r = own?.status === 'found' ? own : cleaned?.status === 'found' ? cleaned : own;
    if (r && rowSettled(r, now)) companies[name] = answerOf(r);
    else misses.push([key, name]);
  }
  const want = Math.min(Number(body.resolve ?? COMPANIES_PER_CALL) || 0, COMPANIES_PER_CALL);
  let stopped: string | undefined;
  let looked = 0;
  const u = { base: deps.unipileBase ?? '', key: deps.unipileKey ?? '' };
  for (const [key, name] of misses.slice(0, want)) {
    const r = await lookupCompany(u, {
      accountId,
      key,
      name,
      companyId: text(idsIn[name], 40),
      cache,
      doFetch: ctx.doFetch,
      now,
      spend: () => ctx.spend('company', 'logos'),
    });
    if (r.looked) looked++;
    if (r.answer) companies[name] = r.answer;
    if (r.stopped) {
      stopped = r.stopped;
      break;
    }
  }
  return {
    ok: true,
    companies,
    // names still to look up on a later call (the caller asks again; cached answers never cost a read)
    pending: Math.max(0, misses.length - looked),
    ...(stopped ? { stopped } : {}),
  };
}

/** One company LinkedIn's search lists for a name, for the student to choose from (its logo is LinkedIn's link). */
export interface CompanyOption {
  id: string;
  name: string;
  industry?: string;
  location?: string;
  logoUrl?: string;
  publicIdentifier?: string;
}

/**
 * POST /companies/options {accountId, token, name} → {ok, options}: the companies LinkedIn's own search lists for a
 * name, in LinkedIn's order, so the student picks the one they mean ("Triumph": Triumph Labs in San Francisco, TRIUMPH
 * the aerospace group, ...). One company search from the account's ledger; the logos are LinkedIn's links, shown now
 * and copied only for the one picked.
 */
async function companyOptionsRoute(
  deps: ConnectorDeps,
  body: Record<string, unknown>,
  ctx: {
    doFetch: typeof fetch;
    spend: <K extends LedgerKind>(kind: K, caller: LedgerCaller<K>) => Promise<boolean>;
  },
): Promise<Record<string, unknown>> {
  const accountId = String(body.accountId ?? '');
  const name = text(body.name, 120);
  if (!name || name.length < 2) return { ok: false, reason: 'bad_request', message: 'Type a company name.' };
  if (!(await ctx.spend('company', 'logos'))) return LEDGER_LIMIT;
  const u = { base: deps.unipileBase ?? '', key: deps.unipileKey ?? '' };
  const items = await searchCompanies(u, accountId, name, ctx.doFetch);
  if (!Array.isArray(items)) return { ok: false, reason: items.reason, message: items.message };
  const options: CompanyOption[] = [];
  for (const c of items) {
    const id = c.id === undefined || c.id === null ? '' : String(c.id);
    const n = text(c.name, 160);
    if (!/^\d+$/.test(id) || !n) continue;
    const industry = Array.isArray(c.industry) ? c.industry.find((x) => typeof x === 'string') : c.industry;
    options.push({
      id,
      name: n,
      industry: text(industry, 80),
      location: text(c.location, 80),
      logoUrl: licdn(c.logo),
      publicIdentifier: text(c.public_identifier, 160),
    });
    if (options.length >= 8) break;
  }
  return { ok: true, options };
}

/**
 * POST /companies/pick {accountId, token, name, companyId} → {ok, company}: the student says which LinkedIn company a
 * name means. Its page is read by that id (one company read), its logo copied into Orbit's storage, and it becomes
 * this account's pick for the name: exact, and never changed by a position read later.
 */
async function companyPickRoute(
  deps: ConnectorDeps,
  body: Record<string, unknown>,
  ctx: {
    doFetch: typeof fetch;
    spend: <K extends LedgerKind>(kind: K, caller: LedgerCaller<K>) => Promise<boolean>;
    now: () => Date;
  },
): Promise<Record<string, unknown>> {
  const accountId = String(body.accountId ?? '');
  const name = text(body.name, 160);
  const companyId = text(body.companyId, 40);
  const key = name ? companyNameKey(name) : '';
  if (!key || !companyId || !/^\d+$/.test(companyId))
    return { ok: false, reason: 'bad_request', message: 'Say which company.' };
  if (!(await ctx.spend('company', 'logos'))) return LEDGER_LIMIT;
  const u = { base: deps.unipileBase ?? '', key: deps.unipileKey ?? '' };
  const page = await companyPage(u, accountId, companyId, ctx.doFetch);
  if (!('company' in page) || !page.company) return page;
  const c = page.company;
  const cache = deps.companies;
  const logoUrl =
    c.logoUrl && cache ? await copyCompanyLogo(cache, c.id ?? companyId, c.logoUrl, ctx.doFetch) : undefined;
  const pick: CompanyPick = {
    key,
    companyId: c.id ?? companyId,
    publicIdentifier: c.publicIdentifier,
    name: c.name,
    logoUrl,
    source: 'student',
  };
  await cache?.putPick?.(accountId, pick).catch(() => undefined);
  return { ok: true, company: { ...pickAnswer(pick), logoUrl: logoUrl ?? c.logoUrl } };
}

/** The LinkedIn ledgers: profile reads, post reads, search calls (plan 21 §6), and company lookups for logos. */
export type LedgerKind = 'profile' | 'posts' | 'search' | 'company';
export type LedgerTotals = Record<LedgerKind, number>;
/** Unipile's guidance per account per day: ~100 profile reads, ~100 of each other read, ~1,000 search rows. */
export const DEFAULT_LEDGER: LedgerTotals = { profile: 100, posts: 100, search: 100, company: 150 };

/**
 * How far into a ledger each kind of caller may go, as a share of the day's total. The same ledger key is taken with
 * a lower limit for what matters less, so once enrichment has spent 50 profile reads it stops, a route the student
 * is looking at can still read up to 85, and /mutuals' target read up to the full 100.
 */
export const LEDGER_CEILINGS = {
  // reading: orbit-worker search_reading's background profile reads (plan 33, over SQL); reading_ask: POST /search/read
  profile: { mutuals: 1, route: 0.85, reading_ask: 0.6, enrich: 0.5, reading: 0.6, photo: 0.3 },
  posts: { engagement: 1, activity: 0.85 },
  // census: the background sweep of the student's connections (orbit-worker search_census, plan 32 §6.4), which
  // takes from the same counters over SQL; facets: the lookups a network search makes while the student waits
  search: { mutuals: 1, discover: 0.7, facets: 0.7, logos: 0.5, census: 0.4 },
  // company pages and company searches for logos: a company page is not a profile view (nobody is told), so it has
  // its own ledger instead of taking reads from people
  company: { logos: 1, reading_ask: 0.8, reading: 0.6 },
} as const;

export type LedgerCaller<K extends LedgerKind = LedgerKind> = keyof (typeof LEDGER_CEILINGS)[K];

/** What a caller may fill a ledger to today. */
export function ledgerLimit<K extends LedgerKind>(kind: K, caller: LedgerCaller<K>, total: number): number {
  const share = (LEDGER_CEILINGS[kind] as Record<string, number>)[caller as string] ?? 0;
  return Math.max(0, Math.round(total * share));
}

/** A ledger's bucket for today, per Unipile account (browser and server modes share the key). */
export function ledgerBucket(kind: LedgerKind, accountId: string, now: Date, limit: number): Bucket {
  const b = sendBucket(accountId, now, limit);
  return { ...b, key: b.key.replace('connectors:send:', `connectors:li:${kind}:`) };
}

/** The answer when a ledger refuses a read. */
export const LEDGER_LIMIT = {
  ok: false,
  reason: 'limit',
  message: 'Orbit has read as much from LinkedIn as it allows today. It carries on tomorrow.',
} as const;

/** The counter store could not be reached: the read is refused (503), never made uncounted. */
class StoreDown extends Error {}

/**
 * Spend `units` of a ledger for a caller (one per LinkedIn read the call may make): true when they fit within that
 * caller's ceiling. A store that can peek is asked first, so a refused low-priority read never adds to the count the
 * higher-priority readers share.
 */
async function spendLedger<K extends LedgerKind>(
  take: Take,
  totals: LedgerTotals,
  kind: K,
  caller: LedgerCaller<K>,
  accountId: string,
  now: Date,
  units = 1,
): Promise<boolean> {
  const b = ledgerBucket(kind, accountId, now, ledgerLimit(kind, caller, totals[kind]));
  try {
    if (take.peek) {
      const [used = 0] = await take.peek([b.key]);
      if (used + units > b.limit) return false;
    }
    for (let i = 0; i < units; i++) if (!(await take([b])).allowed) return false;
    return true;
  } catch {
    throw new StoreDown('counter store unavailable');
  }
}

/** LinkedIn caps a connection-request note at this many characters. */
export const INVITE_NOTE_MAX = 300;

function cors(origin: string | null, allowed: boolean): Record<string, string> {
  if (!origin || !allowed) return { Vary: 'Origin' };
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Expose-Headers': 'x-orbit-connector, x-orbit-limit, retry-after',
    Vary: 'Origin',
  };
}

/** What a request refused for want of a session or a membership says. */
const MEMBER_WORDS: Record<'signed_out' | 'membership_required' | 'unavailable', string> = {
  signed_out: 'Sign in to Orbit to use this.',
  membership_required: MEMBERSHIP_REQUIRED,
  unavailable: 'unavailable right now',
};

function json(status: number, body: unknown, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

const unconfigured = (h: Record<string, string>) =>
  json(503, { error: 'not configured' }, { ...h, 'x-orbit-connector': 'unconfigured' });

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, '0')).join('');
}

/** The per-visitor buckets for this minute and this day. Keys are prefixed so they never mix with orbit-claude's. */
export function buckets(visitor: string, now: Date, limits: Limits): Bucket[] {
  const iso = now.toISOString();
  const day = iso.slice(0, 10);
  const minute = iso.slice(0, 16);
  const endOfDay = new Date(`${day}T00:00:00Z`);
  endOfDay.setUTCDate(endOfDay.getUTCDate() + 1);
  const endOfMinute = new Date(`${minute}:00Z`);
  endOfMinute.setUTCMinutes(endOfMinute.getUTCMinutes() + 1);
  return [
    {
      key: `connectors:min:${minute}:${visitor}`,
      limit: limits.perMinute,
      expires: endOfMinute.toISOString(),
    },
    { key: `connectors:day:${day}:${visitor}`, limit: limits.perDay, expires: endOfDay.toISOString() },
  ];
}

/**
 * Counters in this function instance's memory: the fallback when no shared store is configured. Expiry reads the
 * same clock the buckets were cut with, so a pinned clock (tests) never sees its own buckets as expired.
 */
export function memoryTake(clock: () => number = Date.now): Take {
  const counts = new Map<string, { n: number; expires: number }>();
  const sweep = () => {
    const now = clock();
    for (const [k, v] of counts) if (v.expires < now) counts.delete(k);
  };
  const take: Take = async (bs) => {
    sweep();
    for (const b of bs) {
      const c = counts.get(b.key) ?? { n: 0, expires: Date.parse(b.expires) };
      c.n++;
      counts.set(b.key, c);
      if (c.n > b.limit) return { allowed: false, over: b.key };
    }
    return { allowed: true };
  };
  take.peek = async (keys) => {
    sweep();
    return keys.map((k) => counts.get(k)?.n ?? 0);
  };
  return take;
}

const UNIPILE_ROUTES = new Set([
  '/companies',
  '/companies/options',
  '/companies/pick',
  '/connect/start',
  '/connect/status',
  '/relations',
  '/mutuals',
  '/disconnect',
  '/send',
  '/inbox',
  '/search',
  '/me',
  '/chats/history',
  '/posts/activity',
  '/engagement',
  '/ledger',
  '/account',
]);
/** Routes that act on a connected account, so need its token. */
const ACCOUNT_ROUTES = new Set([
  '/companies',
  '/companies/options',
  '/companies/pick',
  '/account',
  '/relations',
  '/mutuals',
  '/disconnect',
  '/send',
  '/inbox',
  '/search',
  '/me',
  '/chats/history',
  '/posts/activity',
  '/engagement',
  '/ledger',
]);

/** The most one call to a provider may take (LinkedIn reads through Unipile answer in one to ten seconds). */
const PROVIDER_MS = 25_000;

export function makeHandler(deps: ConnectorDeps): (req: Request) => Promise<Response> {
  const doFetch = timedFetch(deps.fetch ?? ((...a) => fetch(...a)), PROVIDER_MS, 'LinkedIn');
  // which accounts a browser linked, from Orbit's record of its own sign-ins; one cache per handler, shared by every
  // route that checks an account token
  const links = deps.links;
  deps.browserKept ??= linkedBrowserKept(async (id) => (links ? links.created(id) : false));
  const browserKept = deps.browserKept;
  const limits = deps.limits ?? DEFAULT_LIMITS;
  const now = deps.now ?? (() => new Date());
  const take = deps.take ?? memoryTake(() => now().getTime());
  // one client per instance, so its token (minted per user, kept 50 minutes) is reused across requests
  const village = createVillage({
    fetch: doFetch,
    secretKey: deps.villageKey,
    baseUrl: deps.villageBase,
    clock: () => now().getTime(),
    timeoutMs: 6000,
    maxRetries: 1,
  });
  return async (req) => {
    // Unipile's server reports a finished sign-in here: no browser origin, but the link Orbit gave it is signed
    if (new URL(req.url).pathname.endsWith('/connect/notify')) return unipileNotify(deps, req);
    const origin = req.headers.get('origin');
    const allowed = !!origin && deps.origins(origin);
    const h = cors(origin, allowed);
    if (req.method === 'OPTIONS') {
      if (!allowed) return new Response(null, { status: 403, headers: h });
      return new Response(null, {
        status: 204,
        headers: {
          ...h,
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': req.headers.get('access-control-request-headers') ?? '*',
          'Access-Control-Max-Age': '86400',
        },
      });
    }
    if (!allowed) return json(403, { error: 'origin not allowed' }, h);
    if (req.method !== 'POST') return json(405, { error: 'POST only' }, h);
    const path = new URL(req.url).pathname.replace(/.*\/orbit-connectors/, '') || '/';
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }

    const isVillage = path === '/paths';
    const isEnrich = ENRICH_ROUTES.has(path);
    const isPosting = path === '/posting';
    if (!isVillage && !isEnrich && !isPosting && !UNIPILE_ROUTES.has(path))
      return json(404, { error: 'no such route' }, h);
    if (path === '/providers') return json(200, providerStatus(deps), h);
    // a signed-in member only: someone who has not paid gets no LinkedIn, no lookups and no warm paths
    let userId: string | undefined;
    if (deps.members) {
      const v = await requestMember(req, deps.members, now());
      if (!v.ok) return json(v.status, { error: MEMBER_WORDS[v.code], code: v.code }, h);
      userId = v.userId;
    }
    if (isVillage && (!deps.villageKey || !deps.villageBase || !deps.villageUser?.email))
      return unconfigured(h);
    if (!isVillage && !isEnrich && !isPosting && (!deps.unipileKey || !deps.unipileBase))
      return unconfigured(h);

    // only calls that would reach a provider count against the visitor's limits. A signed-in student is their own
    // visitor wherever they are: a whole campus can share one address
    const visitor = (
      await sha256(`${deps.salt ?? 'orbit'}:${userId ? `user:${userId}` : clientIp(req)}`)
    ).slice(0, 32);
    let verdict: { allowed: boolean; over?: string };
    try {
      verdict = await take(buckets(visitor, now(), limits));
    } catch {
      return json(503, { error: 'unavailable right now' }, h);
    }
    if (!verdict.allowed) {
      const minute = verdict.over?.includes(':min:') ?? false;
      return json(
        429,
        { error: minute ? 'too many requests, try again shortly' : "today's limit reached" },
        {
          ...h,
          'x-orbit-limit': minute ? 'minute' : 'day',
          ...(minute ? { 'retry-after': '30' } : {}),
        },
      );
    }

    const totals: LedgerTotals = { ...DEFAULT_LEDGER, ...deps.ledger };
    const accountId = String(body.accountId ?? '');
    // every read is counted for the day's report, whether it was made, refused, or answered from what Orbit kept
    const spend = async <K extends LedgerKind>(kind: K, caller: LedgerCaller<K>, units = 1) => {
      const within = await spendLedger(take, totals, kind, caller, accountId, now(), units);
      await countCalls(deps, {
        accountId,
        kind,
        caller: String(caller),
        ...(within ? { made: units } : { refused: units }),
      });
      return within;
    };
    const saved = <K extends LedgerKind>(kind: K, caller: LedgerCaller<K>, units = 1) =>
      countCalls(deps, { accountId, kind, caller: String(caller), saved: units });
    if (isEnrich) return enrichmentRoute(deps, path, body, { h, doFetch, take, now, visitor, spend, saved });
    const villageCharge = async (kind: 'person' | 'company') => {
      const credits = kind === 'person' ? VILLAGE_PERSON_CREDITS : VILLAGE_COMPANY_CREDITS;
      await recordQuietly(deps.usage, {
        provider: 'village',
        operation: `paths:${kind}`,
        units: credits,
        costUsd: credits * VILLAGE_USD_PER_CREDIT,
        accountId: visitor,
      });
    };
    if (isPosting) {
      // plan 23 §4.1: a job posting read once and cached for everyone; only a fetch counts against the visitor's day
      const p = deps.postings ?? {};
      const answer = await readPosting(
        { url: text(body.url, 2000), text: text(body.text, 20_000) },
        {
          ...p,
          fetch: p.fetch ?? doFetch,
          // plan 35 A5: each Haiku read lands in orbit.usage_ledger under the visitor
          onUsage: (u) =>
            recordQuietly(deps.usage, {
              provider: 'anthropic',
              operation: 'posting',
              units: u.usage.input_tokens + u.usage.output_tokens,
              costUsd: u.costUsd,
              accountId: visitor,
            }),
        },
        {
          take: async () => {
            try {
              return (await take([postingBucket(visitor, now(), p.perDay ?? 10)])).allowed;
            } catch {
              return false;
            }
          },
        },
      );
      return json(200, answer, h);
    }
    if (
      ACCOUNT_ROUTES.has(path) &&
      !(await accountTokenOk(accountId, body.token, deps.signingKey, browserKept))
    )
      return json(403, { error: 'this LinkedIn account is not linked to this browser' }, h);
    if (path === '/send') {
      let sendVerdict: { allowed: boolean };
      try {
        sendVerdict = await take([sendBucket(accountId, now(), deps.sendsPerDay ?? 25)]);
      } catch {
        return json(503, { error: 'unavailable right now' }, h);
      }
      if (!sendVerdict.allowed)
        return json(
          200,
          {
            ok: false,
            reason: 'limit',
            message: 'You have sent as many LinkedIn messages as Orbit allows today.',
          },
          h,
        );
    }
    if (path === '/ledger') return ledgerReport(take, totals, accountId, now(), h);
    if (path === '/companies') return json(200, await companiesRoute(deps, body, { doFetch, spend, now }), h);
    if (path === '/companies/options')
      return json(200, await companyOptionsRoute(deps, body, { doFetch, spend }), h);
    if (path === '/companies/pick')
      return json(200, await companyPickRoute(deps, body, { doFetch, spend, now }), h);
    let engagement: EngagementRequest | undefined;
    if (path === '/engagement') {
      const parsed = engagementRequest(body);
      if ('message' in parsed) return json(200, parsed, h);
      engagement = parsed;
      // someone another student's account read today: their copy, with no read and no ledger spent
      const key = await engagementShareKey(parsed);
      const hit = key ? await sharedGet(deps, key) : undefined;
      if (hit) return json(200, { ...hit, cursor: null, shared: true }, h);
      // the swarm limit: someone's posts, reactions or comments are a look at them (a thread is one post's)
      if (parsed.want !== 'thread' && parsed.memberId) {
        let v: TargetVerdict;
        try {
          v = await takeTarget(deps, accountId, parsed.memberId, 'engagement');
        } catch {
          return json(503, { error: 'unavailable right now' }, h);
        }
        if (!v.allowed)
          return json(
            200,
            {
              ok: false,
              reason: 'busy',
              retryAt: v.retryAt ?? null,
              message: "Orbit will read this person's activity a little later.",
            },
            h,
          );
      }
    }
    // the reads that come out of a ledger: one unit per LinkedIn read (/posts/activity may make up to
    // POSTS_UPSTREAM_PER_CALL in one call, so it spends that many; /mutuals spends its own, per upstream read)
    const ledgerSpend =
      path === '/search'
        ? () => spend('search', body.purpose === 'facets' ? 'facets' : 'discover')
        : path === '/posts/activity'
          ? () => spend('posts', 'activity', POSTS_UPSTREAM_PER_CALL)
          : path === '/engagement'
            ? () => spend('posts', 'engagement')
            : undefined;
    if (ledgerSpend) {
      let within: boolean;
      try {
        within = await ledgerSpend();
      } catch {
        return json(503, { error: 'unavailable right now' }, h);
      }
      if (!within) return json(200, LEDGER_LIMIT, h);
    }

    try {
      if (isVillage) return json(200, await villagePaths(village, deps.villageUser!, body, villageCharge), h);
      // a reconnect names the student's existing account; only the browser holding its token may ask for it
      const reconnect = text(body.reconnectAccountId, 200);
      if (reconnect && !(await accountTokenOk(reconnect, body.token, deps.signingKey, browserKept)))
        return json(403, { error: 'this LinkedIn account is not linked to this browser' }, h);
      if (path === '/connect/start')
        return json(200, await unipileConnectStart(deps, doFetch, deps.newRef ?? newRef, reconnect), h);
      if (path === '/connect/status') {
        const st = await unipileConnectStatus(deps, body, doFetch);
        // the browser that finished signing in gets the token its later calls must carry
        if (st.status === 'connected' && st.accountId && deps.signingKey)
          return json(200, { ...st, token: await accountToken(st.accountId, deps.signingKey) }, h);
        return json(200, st, h);
      }
      if (path === '/account') return json(200, await unipileAccountHealth(deps, accountId, doFetch), h);
      if (path === '/send') {
        // the owner's stop button for every send: nothing reaches LinkedIn, and the student is told to try again
        if (deps.sendsOn && !(await deps.sendsOn().catch(() => true)))
          return json(200, { ok: false, reason: 'paused', message: SENDS_PAUSED_TAP_TEXT }, h);
        return json(200, await unipileSend(deps, body, doFetch), h);
      }
      if (path === '/relations') return json(200, await unipileRelations(deps, body, doFetch), h);
      if (path === '/mutuals')
        return json(200, await unipileMutuals(deps, body, doFetch, spend, { saved, now: now() }), h);
      if (path === '/inbox') return json(200, await unipileInbox(deps, body, doFetch), h);
      if (path === '/search') return json(200, await unipileSearch(deps, body, doFetch), h);
      if (path === '/me') return json(200, await unipileMe(deps, body, doFetch), h);
      if (path === '/chats/history') return json(200, await unipileChatHistory(deps, body, doFetch), h);
      if (path === '/posts/activity')
        return json(200, await unipilePostActivity(deps, body, doFetch, now()), h);
      if (engagement) {
        const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
        await sleep(jitterMs(deps.random ?? Math.random));
        const read = await unipileEngagement(deps, accountId, engagement, doFetch, now());
        const key = read.ok ? await engagementShareKey(engagement) : undefined;
        if (key) await sharedPut(deps, key, { ...read, cursor: null });
        return json(200, read, h);
      }
      return json(200, await unipileDisconnect(deps, body, doFetch), h);
    } catch (e) {
      if (e instanceof StoreDown) return json(503, { error: 'unavailable right now' }, h);
      if (isTimeout(e)) return json(504, { error: new TimedOut('LinkedIn').message, code: 'timeout' }, h);
      return json(502, { error: e instanceof Error ? e.message : 'upstream error' }, h);
    }
  };
}

/** The shape of a ref /connect/start issues: never an Orbit user id. */
const ISSUED_REF = /^orbit_[A-Za-z0-9-]{4,64}$/;

function newRef(): string {
  return `orbit_${crypto.randomUUID()}`;
}

// ---- Unipile adapters (shapes per Unipile's API; corrected against a live key before launch) ----------------

function uHeaders(deps: ConnectorDeps): Record<string, string> {
  return { 'content-type': 'application/json', accept: 'application/json', 'X-API-KEY': deps.unipileKey! };
}

/** The signed address Unipile calls when a sign-in finishes; only the reference it was made for can use it. */
async function notifyUrl(deps: ConnectorDeps, ref: string): Promise<string | undefined> {
  if (!deps.publicUrl || !deps.signingKey || !deps.links) return undefined;
  const sig = await accountToken(`link:${ref}`, deps.signingKey);
  return `${deps.publicUrl}/connect/notify?ref=${encodeURIComponent(ref)}&sig=${encodeURIComponent(sig)}`;
}

/**
 * Start a hosted sign-in. With `reconnect` (the student's existing account id, its token checked by the handler) the
 * wizard signs that same account in again instead of creating a second one: Unipile bills per account, and a
 * CREDENTIALS account left behind would be billed until deleted.
 */
async function unipileConnectStart(
  deps: ConnectorDeps,
  doFetch: typeof fetch,
  makeRef: () => string,
  reconnect?: string,
) {
  const ref = makeRef();
  const notify_url = await notifyUrl(deps, ref);
  const res = await doFetch(`${deps.unipileBase}/api/v1/hosted/accounts/link`, {
    method: 'POST',
    headers: uHeaders(deps),
    body: JSON.stringify({
      type: reconnect ? 'reconnect' : 'create',
      ...(reconnect ? { reconnect_account: reconnect } : {}),
      providers: ['LINKEDIN'],
      api_url: deps.unipileBase,
      expiresOn: new Date(Date.now() + 60 * 60_000).toISOString(),
      // Unipile hands this back with the new account's id, to notify_url: that is how the two are matched
      name: ref,
      ...(notify_url ? { notify_url } : {}),
    }),
  });
  if (!res.ok) throw new Error(`unipile ${res.status}`);
  const b = (await res.json()) as { url?: string };
  if (!b.url) throw new Error('unipile gave no link');
  return { url: b.url, ref };
}

/** Unipile's source states that mean the sign-in failed or the account stopped working. */
const FAILED_SOURCE = new Set(['ERROR', 'CREDENTIALS', 'PERMISSIONS', 'STOPPED']);

/** Where a hosted LinkedIn sign-in stands. */
type ConnectStatus = { status: 'connected' | 'pending' | 'error'; accountId?: string; message?: string };

async function unipileConnectStatus(
  deps: ConnectorDeps,
  body: Record<string, unknown>,
  doFetch: typeof fetch,
): Promise<ConnectStatus> {
  const ref = String(body.ref ?? '');
  if (!ref) return { status: 'error', message: 'No connection was started.' };
  // only a ref this function issued (/connect/start: orbit_<random>, unguessable) finds an account. orbit-api's
  // sign-ins carry the Orbit user id as their reference, and a user id is no secret (friends see each other's), so a
  // bare id here must never hand anyone that user's LinkedIn account and a token for it
  if (!ISSUED_REF.test(ref)) return { status: 'error', message: 'No connection was started.' };
  // a reconnect keeps the account's id: its own state says when the sign-in is through (the handler checked the token)
  const reconnect = text(body.reconnectAccountId, 200);
  if (reconnect) {
    const one = await doFetch(`${deps.unipileBase}/api/v1/accounts/${encodeURIComponent(reconnect)}`, {
      headers: uHeaders(deps),
    });
    if (one.ok) return accountState((await one.json()) as UnipileAccount, reconnect);
    if (one.status !== 404) throw new Error(`unipile ${one.status}`);
    return { status: 'error', message: 'LinkedIn no longer has that account. Connect it again.' };
  }
  // the account Unipile reported for this sign-in (notify_url), and nothing else: Unipile names a LinkedIn account
  // after the person, never after the reference, so the reference cannot be looked for among the accounts (and the
  // account's later calls are refused without that report: accountTokenOk). Until it arrives, still waiting.
  const linked = await deps.links?.get(ref).catch(() => undefined);
  if (!linked) return { status: 'pending' };
  const one = await doFetch(`${deps.unipileBase}/api/v1/accounts/${encodeURIComponent(linked)}`, {
    headers: uHeaders(deps),
  });
  if (one.ok) return accountState((await one.json()) as UnipileAccount, linked);
  // reported but not readable yet is still waiting; anything else is Unipile failing
  if (one.status === 404) return { status: 'pending' };
  throw new Error(`unipile ${one.status}`);
}

type UnipileAccount = { id?: string; name?: string; sources?: { status?: string }[] };

/**
 * Whether a connected account still works, for Settings' LinkedIn switch: Unipile still has it signed in
 * ('connected'), LinkedIn signed it out and the student must sign in again ('signin'), it is still finishing
 * ('pending'), or Unipile no longer has it at all ('gone').
 */
async function unipileAccountHealth(
  deps: ConnectorDeps,
  accountId: string,
  doFetch: typeof fetch,
): Promise<{ status: 'connected' | 'signin' | 'pending' | 'gone' }> {
  const res = await doFetch(`${deps.unipileBase}/api/v1/accounts/${encodeURIComponent(accountId)}`, {
    headers: uHeaders(deps),
  });
  if (res.status === 404) return { status: 'gone' };
  if (!res.ok) throw new Error(`unipile ${res.status}`);
  const st = accountState((await res.json()) as UnipileAccount, accountId);
  return { status: st.status === 'error' ? 'signin' : st.status };
}

/** An account's sign-in state from its sources: connected, failed, or still finishing. */
function accountState(acc: UnipileAccount, id: string | undefined): ConnectStatus {
  const states = (acc.sources ?? []).map((x) => String(x.status ?? '').toUpperCase());
  if (states.includes('OK') && id) return { status: 'connected', accountId: id };
  if (states.some((x) => FAILED_SOURCE.has(x)))
    return {
      status: 'error',
      accountId: id,
      message: states.includes('CREDENTIALS')
        ? 'LinkedIn did not accept the sign-in. Try again.'
        : 'LinkedIn could not be connected. Try again.',
    };
  return { status: 'pending' };
}

/**
 * Unipile's report that a hosted sign-in finished: {status, account_id, name}. Kept only when the link's signature
 * matches its reference and the report names that same reference, so nobody can tie someone else's account to it.
 */
async function unipileNotify(deps: ConnectorDeps, req: Request): Promise<Response> {
  const plain = { 'content-type': 'application/json', 'cache-control': 'no-store' };
  const no = (status: number) => new Response(JSON.stringify({ ok: false }), { status, headers: plain });
  if (req.method !== 'POST' || !deps.links || !deps.signingKey) return no(404);
  const q = new URL(req.url).searchParams;
  const ref = q.get('ref') ?? '';
  const sig = q.get('sig') ?? '';
  if (!ref || !sig || !(await timingSafeEqual(sig, await accountToken(`link:${ref}`, deps.signingKey))))
    return no(403);
  let b: { status?: unknown; account_id?: unknown; name?: unknown };
  try {
    b = (await req.json()) as typeof b;
  } catch {
    return no(400);
  }
  const status = String(b.status ?? '');
  if (b.name !== ref || typeof b.account_id !== 'string' || !b.account_id) return no(400);
  if (status !== 'CREATION_SUCCESS' && status !== 'RECONNECTED') return no(400);
  await deps.links.put(ref, b.account_id, status);
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: plain });
}

/** Unlink an account at Unipile. One that is already gone counts as unlinked. */
async function unipileDisconnect(deps: ConnectorDeps, body: Record<string, unknown>, doFetch: typeof fetch) {
  const accountId = String(body.accountId ?? '');
  if (!accountId) throw new Error('no account');
  const res = await doFetch(`${deps.unipileBase}/api/v1/accounts/${encodeURIComponent(accountId)}`, {
    method: 'DELETE',
    headers: uHeaders(deps),
  });
  if (!res.ok && res.status !== 404) throw new Error(`unipile ${res.status}`);
  return { ok: true };
}

/** Unipile's error body: its words for the student, and every field joined for reading what kind it is. */
async function unipileErrorBody(res: Response): Promise<{ message: string; text: string }> {
  try {
    const b = (await res.json()) as { type?: string; detail?: string; title?: string; message?: string };
    return {
      message: String(b.detail ?? b.title ?? b.message ?? `LinkedIn refused it (${res.status}).`),
      text: [b.type, b.title, b.detail, b.message].filter((x) => typeof x === 'string').join(' '),
    };
  } catch {
    return { message: `LinkedIn refused it (${res.status}).`, text: '' };
  }
}

async function unipileError(res: Response): Promise<string> {
  try {
    const b = (await res.json()) as { detail?: string; title?: string; message?: string };
    return String(b.detail ?? b.title ?? b.message ?? `LinkedIn refused it (${res.status}).`);
  } catch {
    return `LinkedIn refused it (${res.status}).`;
  }
}

/**
 * Send one message the student approved, from their own LinkedIn: a direct message when they are connected, else a
 * connection request with the text as its note (LinkedIn allows only a request to someone they are not connected
 * to). The recipient is their LinkedIn member id when Orbit has it, else their public profile name, looked up first.
 * With `chatId`, the conversation already open with them, the message goes into that conversation.
 *
 * A request with no text is a request with no note: what a free account sends once its few notes a month are used up,
 * while the note waits in Orbit for after they accept. A refused request says why in `reason`: `note_limit` (a request
 * with a note refused for a limit; LinkedIn answers the same `cannot_resend_yet` for the monthly notes and the weekly
 * requests, so a note refused this way is read as the note limit), `invite_limit` (a request with no note refused for a
 * limit), `already_invited` (one is already waiting), else `refused`.
 */
export async function unipileSend(deps: ConnectorDeps, body: Record<string, unknown>, doFetch: typeof fetch) {
  const accountId = String(body.accountId ?? '');
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  const invite = body.invite === true;
  if (!text && !invite) return { ok: false, reason: 'bad_request', message: 'The message is empty.' };
  if (invite && text.length > INVITE_NOTE_MAX)
    return {
      ok: false,
      reason: 'bad_request',
      message: `A connection note can be at most ${INVITE_NOTE_MAX} characters.`,
    };
  let providerId = typeof body.memberId === 'string' ? body.memberId.trim() : '';
  const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
  // a conversation is already open with them (core linkedin/reach.ts): the message goes into it, whatever their
  // degree. No lookup and never a request.
  const chatId = !invite && typeof body.chatId === 'string' ? body.chatId.trim() : '';
  if (chatId) {
    const form = new FormData();
    form.append('account_id', accountId);
    form.append('text', text);
    const res = await doFetch(`${deps.unipileBase}/api/v1/chats/${encodeURIComponent(chatId)}/messages`, {
      method: 'POST',
      headers: { accept: 'application/json', 'X-API-KEY': deps.unipileKey! },
      body: form,
    });
    // a chat LinkedIn no longer has (kept from another account, or deleted there): written to as a new chat below,
    // still a message and never a request
    if (res.status !== 404) {
      if (res.status >= 400 && res.status < 500)
        return { ok: false, reason: 'refused', message: await unipileError(res) };
      if (!res.ok) throw new Error(`unipile ${res.status}`);
      const b = (await res.json()) as { message_id?: string; id?: string };
      return {
        ok: true,
        invited: false,
        chatId,
        messageId: b.message_id ?? b.id,
        ...(providerId ? { memberId: providerId } : {}),
      };
    }
  }
  if (!providerId) {
    if (!slug)
      return { ok: false, reason: 'bad_request', message: 'Orbit has no LinkedIn profile for them.' };
    const res = await doFetch(
      `${deps.unipileBase}/api/v1/users/${encodeURIComponent(slug)}?account_id=${encodeURIComponent(accountId)}&notify=false`,
      { headers: uHeaders(deps) },
    );
    if (res.status === 404 || res.status === 422)
      return { ok: false, reason: 'not_found', message: 'LinkedIn could not find that profile.' };
    if (!res.ok) throw new Error(`unipile ${res.status}`);
    const p = (await res.json()) as { provider_id?: string };
    if (!p.provider_id)
      return { ok: false, reason: 'not_found', message: 'LinkedIn could not find that profile.' };
    providerId = p.provider_id;
  }
  if (invite) {
    const res = await doFetch(`${deps.unipileBase}/api/v1/users/invite`, {
      method: 'POST',
      headers: uHeaders(deps),
      body: JSON.stringify({
        account_id: accountId,
        provider_id: providerId,
        ...(text ? { message: text } : {}),
      }),
    });
    if (res.status >= 400 && res.status < 500) {
      const said = await unipileErrorBody(res);
      const words = said.text.toLowerCase();
      const reason = /already[_ ]invited|already (sent|pending)|invitation (is )?(already|pending)/.test(
        words,
      )
        ? 'already_invited'
        : /cannot_resend|limit[_ ](exceeded|reached)|too[_ ]many|quota/.test(words)
          ? text
            ? 'note_limit'
            : 'invite_limit'
          : 'refused';
      return { ok: false, reason, message: said.message };
    }
    if (!res.ok) throw new Error(`unipile ${res.status}`);
    const b = (await res.json()) as { invitation_id?: string };
    return { ok: true, invited: true, messageId: b.invitation_id, memberId: providerId };
  }
  const form = new FormData();
  form.append('account_id', accountId);
  form.append('text', text);
  form.append('attendees_ids', providerId);
  const res = await doFetch(`${deps.unipileBase}/api/v1/chats`, {
    method: 'POST',
    // FormData sets its own multipart content type
    headers: { accept: 'application/json', 'X-API-KEY': deps.unipileKey! },
    body: form,
  });
  if (res.status >= 400 && res.status < 500)
    return { ok: false, reason: 'refused', message: await unipileError(res) };
  if (!res.ok) throw new Error(`unipile ${res.status}`);
  const b = (await res.json()) as { chat_id?: string; message_id?: string };
  return { ok: true, invited: false, chatId: b.chat_id, messageId: b.message_id, memberId: providerId };
}

/** A date Unipile gives as epoch milliseconds, epoch seconds or text, as ISO text (or nothing). */
export function isoDate(v: unknown): string | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0)
    return new Date(v > 1e12 ? v : v * 1000).toISOString();
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return new Date(n > 1e12 ? n : n * 1000).toISOString();
    const t = Date.parse(v);
    return Number.isNaN(t) ? undefined : new Date(t).toISOString();
  }
  return undefined;
}

/** One relation as Orbit reads it, whichever of Unipile's field names it came with. */
export function mapRelation(r: Record<string, unknown>) {
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const full = str(r.display_name) ?? str(r.name) ?? '';
  const first = str(r.first_name) ?? full.split(/\s+/)[0];
  const last = str(r.last_name) ?? (full ? full.split(/\s+/).slice(1).join(' ') : undefined);
  const slug = str(r.public_identifier);
  const picture = [r.profile_picture_url, r.profile_picture_url_large]
    .map(str)
    .find((u): u is string => !!u && isLinkedInImage(u));
  return {
    first_name: first,
    last_name: last,
    headline: str(r.headline),
    position: str(r.occupation) ?? str(r.headline),
    company: str(r.company),
    public_profile_url:
      str(r.public_profile_url) ??
      str(r.profile_url) ??
      (slug ? `https://www.linkedin.com/in/${slug}` : undefined),
    connected_at: isoDate(r.created_at ?? r.connected_at ?? r.date),
    member_id: str(r.member_id) ?? str(r.provider_id) ?? str(r.id),
    picture_url: picture,
  };
}

async function unipileRelations(deps: ConnectorDeps, body: Record<string, unknown>, doFetch: typeof fetch) {
  const accountId = String(body.accountId ?? '');
  const cursor = body.cursor ? `&cursor=${encodeURIComponent(String(body.cursor))}` : '';
  const res = await doFetch(
    `${deps.unipileBase}/api/v1/users/relations?account_id=${encodeURIComponent(accountId)}&limit=1000${cursor}`,
    { headers: uHeaders(deps) },
  );
  if (!res.ok) throw new Error(`unipile ${res.status}`);
  const b = (await res.json()) as {
    items?: Record<string, unknown>[];
    data?: Record<string, unknown>[];
    cursor?: string | null;
    next_cursor?: string | null;
  };
  return {
    items: (b.items ?? b.data ?? []).filter((r) => !!r && typeof r === 'object').map(mapRelation),
    cursor: b.cursor ?? b.next_cursor ?? null,
  };
}

/** A profile photo is at most this big: a small square, kept in the student's browser. */
export const PHOTO_MAX_BYTES = 400_000;

function base64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * The student's own LinkedIn profile: their name, headline and photo. LinkedIn's photo links expire after a few
 * weeks, so the photo comes back as the image itself (a data: URL) for the browser to keep.
 */
async function unipileMe(deps: ConnectorDeps, body: Record<string, unknown>, doFetch: typeof fetch) {
  const accountId = String(body.accountId ?? '');
  const res = await doFetch(
    `${deps.unipileBase}/api/v1/users/me?account_id=${encodeURIComponent(accountId)}`,
    {
      headers: uHeaders(deps),
    },
  );
  if (!res.ok) throw new Error(`unipile ${res.status}`);
  const me = (await res.json()) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const pictureUrl = str(me.profile_picture_url_large) ?? str(me.profile_picture_url);
  let picture: string | undefined;
  if (pictureUrl && isLinkedInImage(pictureUrl)) {
    try {
      const img = await doFetch(pictureUrl);
      const type = img.headers.get('content-type') ?? '';
      const bytes = img.ok && type.startsWith('image/') ? new Uint8Array(await img.arrayBuffer()) : undefined;
      if (bytes && bytes.length <= PHOTO_MAX_BYTES)
        picture = `data:${type.split(';')[0]};base64,${base64(bytes)}`;
    } catch {
      // no photo is fine: the initials stay
    }
  }
  return {
    firstName: str(me.first_name),
    lastName: str(me.last_name),
    headline: str(me.headline) ?? str(me.occupation),
    publicIdentifier: str(me.public_identifier),
    // the student's own LinkedIn member id: their messages and comments carry it
    providerId: str(me.provider_id),
    picture,
  };
}

/** LinkedIn gives 10 people per page of a classic search: this many pages of mutual connections are read. */
export const MUTUALS_MAX_PAGES = 5;

/** Unipile's answer when it refused, as a bounded error the proxy's 502 body and logs can show (never the key). */
async function upstreamError(res: Response): Promise<Error> {
  let detail = '';
  try {
    detail = (await res.text()).replace(/\s+/g, ' ').trim().slice(0, 200);
  } catch {
    detail = '';
  }
  return new Error(`unipile ${res.status}${detail ? `: ${detail}` : ''}`);
}

/**
 * The student's 1st-degree connections who are also connected to the target: LinkedIn's "Connections of" filter
 * (`connections_of`, a list of member ids) on a search of the student's own connections. Unipile echoes the filters
 * it parsed (`config.params`) but not whether LinkedIn honoured them, so the answer is held against the target's
 * profile: LinkedIn says there how many connections the two share, and a search that finds far more than that is the
 * student's own connections, not people who know the target. Without LinkedIn's count nothing is claimed.
 */
async function unipileMutuals(
  deps: ConnectorDeps,
  body: Record<string, unknown>,
  doFetch: typeof fetch,
  spend: <K extends LedgerKind>(kind: K, caller: LedgerCaller<K>) => Promise<boolean>,
  ctx: { saved: <K extends LedgerKind>(kind: K, caller: LedgerCaller<K>) => Promise<void>; now: Date },
) {
  const accountId = String(body.accountId ?? '');
  const target = String(body.targetMemberId ?? '').trim();
  if (!target) return { mutuals: [], verified: false, reason: 'no_target' };
  // plan 41: who two people both know changes slowly, so a checked answer is kept two weeks for this account
  // (`fresh` asks LinkedIn again)
  const fresh = body.fresh === true;
  const mkey = deps.shared ? await mutualsKey(accountId, target) : undefined;
  if (mkey && !fresh) {
    const hit = await sharedGet(deps, mkey);
    if (hit) {
      await ctx.saved('search', 'mutuals');
      return { ...hit, kept: true };
    }
  }
  // how many connections the two share: from this account's last read of them when it is still kept, else from their
  // plain profile (a route read, the highest profile ceiling), and that read is kept for every other route
  let shared: number | undefined;
  // the swarm limit, asked once before the first read of this person (their profile or their connections): when
  // other students' accounts looked them up lately, nothing is read and nothing is kept, not even "none"
  let looked = false;
  const later = async () => {
    if (looked) return undefined;
    const v = await takeTarget(deps, accountId, target, 'mutuals');
    if (v.allowed) {
      looked = true;
      return undefined;
    }
    return { ok: false, reason: 'busy', retryAt: v.retryAt ?? null, message: MUTUALS_LATER } as const;
  };
  const mine = deps.shared && !fresh ? await getViewer(deps.shared, accountId, target) : undefined;
  if (mine?.mutualCount !== undefined) {
    shared = mine.mutualCount;
    await ctx.saved('profile', 'mutuals');
  } else {
    const busy = await later();
    if (busy) return busy;
    if (!(await spend('profile', 'mutuals'))) return LEDGER_LIMIT;
    const q = new URLSearchParams({ account_id: accountId, notify: 'false' });
    const res = await doFetch(`${deps.unipileBase}/api/v1/users/${encodeURIComponent(target)}?${q}`, {
      headers: uHeaders(deps),
    });
    if (!res.ok && res.status >= 500) throw await upstreamError(res);
    if (res.ok) {
      const p = (await res.json()) as Record<string, unknown>;
      const profile = mapProfile(p);
      shared = profile.mutualCount;
      await rememberRead(
        deps,
        accountId,
        target,
        profile,
        [licdn(p.profile_picture_url_large), licdn(p.profile_picture_url)],
        { sections: [], recommendations: false },
        doFetch,
        ctx.now,
      );
    }
  }
  if (shared === undefined) return { mutuals: [], verified: false, reason: 'no_shared_count' };
  if (shared === 0) {
    const none = { mutuals: [], verified: true, count: 0 };
    if (mkey) await sharedPut(deps, mkey, none, VIEWER_DAYS);
    return none;
  }
  const busy = await later();
  if (busy) return busy;
  const mutuals: Record<string, unknown>[] = [];
  let cursor: string | undefined;
  let total: number | undefined;
  let limited = false;
  for (let page = 0; page < MUTUALS_MAX_PAGES; page++) {
    if (!(await spend('search', 'mutuals'))) {
      if (page === 0) return LEDGER_LIMIT;
      // what was read so far stands; the rest waits for tomorrow's allowance
      limited = true;
      break;
    }
    const q = new URLSearchParams({ account_id: accountId });
    if (cursor) q.set('cursor', cursor);
    const res = await doFetch(`${deps.unipileBase}/api/v1/linkedin/search?${q}`, {
      method: 'POST',
      headers: uHeaders(deps),
      body: JSON.stringify({
        api: 'classic',
        category: 'people',
        network_distance: [1],
        connections_of: [target],
      }),
    });
    if (!res.ok) throw await upstreamError(res);
    const b = (await res.json()) as {
      items?: Record<string, unknown>[];
      cursor?: string | null;
      paging?: { total_count?: number };
      config?: { params?: Record<string, unknown> };
    };
    // the filter must be in what Unipile searched for, and the result must be about the size LinkedIn says
    const applied = b.config?.params?.connections_of;
    const kept = Array.isArray(applied)
      ? applied.map(String)
      : applied === undefined
        ? []
        : [String(applied)];
    if (!kept.includes(target)) return { mutuals: [], verified: false, reason: 'filter_dropped' };
    if (typeof b.paging?.total_count === 'number') total = b.paging.total_count;
    if (page === 0)
      console.log(`mutuals: shared=${shared} total=${total ?? '?'} page=${(b.items ?? []).length}`);
    if (total !== undefined && total > shared * 1.5 + 5)
      return { mutuals: [], verified: false, reason: 'unfiltered', count: shared };
    for (const m of b.items ?? []) {
      // never the target themself, and only people the student is connected to
      const id = m.member_id ?? m.id;
      if (id === target) continue;
      if (typeof m.network_distance === 'string' && m.network_distance !== 'DISTANCE_1') continue;
      mutuals.push(m);
    }
    cursor = typeof b.cursor === 'string' && b.cursor ? b.cursor : undefined;
    if (!cursor || !(b.items ?? []).length || mutuals.length >= shared) break;
  }
  const answer = {
    verified: true,
    count: shared,
    ...(limited ? { limited: true } : {}),
    mutuals: mutuals.map((m) => ({
      name: m.name ?? `${m.first_name ?? ''} ${m.last_name ?? ''}`.trim(),
      headline: m.headline,
      url: m.public_profile_url ?? m.profile_url,
      member_id: m.member_id ?? m.id,
      // LinkedIn's own photo link, for showing (it expires after a few weeks)
      picture_url: [m.profile_picture_url, m.profile_picture_url_large].find(
        (u): u is string => typeof u === 'string' && isLinkedInImage(u),
      ),
    })),
  };
  // a whole answer is kept; one cut short by today's allowance is asked again tomorrow
  if (mkey && !limited) await sharedPut(deps, mkey, answer as Record<string, unknown>, VIEWER_DAYS);
  return answer;
}

/** At most this many pages of 250 messages per inbox call, and this many chats looked up one by one per call. */
export const INBOX_MAX_PAGES = 4;
export const INBOX_MAX_CHATS = 40;
/** Pages of 250 chats read per inbox call to learn who each recent chat is with (one call instead of one per chat). */
const INBOX_CHAT_PAGES = 2;
/** Without an `after`, the inbox reads back this far. */
const INBOX_DEFAULT_DAYS = 30;

/** Who a 1:1 chat is with, from Unipile's chat object; undefined for a group, a channel or an ad. */
function oneToOne(c: Record<string, unknown>): { providerId: string; name?: string } | undefined {
  // 0 is a 1:1 chat (Unipile's SINGLE); groups (1) and channels (2) are not one person's messages
  const type = c.type === undefined || c.type === null ? 0 : Number(c.type);
  if (type !== 0) return undefined;
  // sponsored messages and LinkedIn's own offers are advertising, not a person writing
  if (c.content_type === 'sponsored' || c.content_type === 'linkedin_offer') return undefined;
  const providerId = typeof c.attendee_provider_id === 'string' ? c.attendee_provider_id.trim() : '';
  if (!providerId) return undefined;
  return { providerId, name: typeof c.name === 'string' && c.name.trim() ? c.name.trim() : undefined };
}

/** A message that is a person writing: not an event (a reaction, a call), not hidden or deleted. */
const isWritten = (m: Record<string, unknown>) => !m.hidden && !m.deleted && !m.is_event;

/**
 * The account's LinkedIn messages since `after`, newest first as Unipile pages them, each with the person on the
 * other side of its 1:1 chat. Group chats, events and hidden or deleted messages are left out. Who each chat is with
 * comes from the list of chats active since `after` (and a lookup per chat for any it misses).
 *
 * Nothing is dropped quietly: when there are more messages than one call reads, `cursor` continues the read (send it
 * back as `cursor`), and `complete` is false whenever a message's chat could not be looked up. `latest` is the newest
 * message time; it is the next read's `after` only once a read ends with no cursor and complete.
 */
async function unipileInbox(deps: ConnectorDeps, body: Record<string, unknown>, doFetch: typeof fetch) {
  const accountId = String(body.accountId ?? '');
  const parsed = typeof body.after === 'string' ? new Date(body.after) : undefined;
  const after =
    parsed && !Number.isNaN(parsed.getTime())
      ? parsed
      : new Date(Date.now() - INBOX_DEFAULT_DAYS * 86_400_000);
  const raw: Record<string, unknown>[] = [];
  let cursor = typeof body.cursor === 'string' && body.cursor ? body.cursor : undefined;
  for (let page = 0; page < INBOX_MAX_PAGES; page++) {
    const q = new URLSearchParams({ account_id: accountId, limit: '250' });
    if (cursor) q.set('cursor', cursor);
    else q.set('after', after.toISOString());
    const res = await doFetch(`${deps.unipileBase}/api/v1/messages?${q}`, { headers: uHeaders(deps) });
    if (!res.ok) throw new Error(`unipile ${res.status}`);
    const b = (await res.json()) as { items?: Record<string, unknown>[]; cursor?: string | null };
    raw.push(...(b.items ?? []));
    cursor = typeof b.cursor === 'string' && b.cursor ? b.cursor : undefined;
    if (!cursor) break;
  }
  const kept = raw.filter(
    (m) => isWritten(m) && typeof m.chat_id === 'string' && typeof m.text === 'string' && m.text.trim(),
  );
  // who each chat is with: the chats active since `after`, a page of 250 at a time
  const chats = new Map<string, { providerId?: string; name?: string; group: boolean }>();
  const wanted = new Set(kept.map((m) => String(m.chat_id)));
  let chatCursor: string | undefined;
  for (let page = 0; page < INBOX_CHAT_PAGES && wanted.size > 0; page++) {
    const q = new URLSearchParams({ account_id: accountId, limit: '250' });
    if (chatCursor) q.set('cursor', chatCursor);
    else q.set('after', after.toISOString());
    const res = await doFetch(`${deps.unipileBase}/api/v1/chats?${q}`, { headers: uHeaders(deps) });
    if (!res.ok) break;
    const b = (await res.json()) as { items?: Record<string, unknown>[]; cursor?: string | null };
    for (const c of b.items ?? []) {
      if (typeof c.id !== 'string') continue;
      const one = oneToOne(c);
      chats.set(c.id, one ? { ...one, group: false } : { group: true });
    }
    if ([...wanted].every((id) => chats.has(id))) break;
    chatCursor = typeof b.cursor === 'string' && b.cursor ? b.cursor : undefined;
    if (!chatCursor) break;
  }
  // any chat the list did not name: one lookup each, most recent first, up to the budget
  let unattributed = 0;
  let lookups = 0;
  for (const id of wanted) {
    if (chats.has(id)) continue;
    if (lookups >= INBOX_MAX_CHATS) {
      unattributed += kept.filter((m) => m.chat_id === id).length;
      continue;
    }
    lookups++;
    const res = await doFetch(`${deps.unipileBase}/api/v1/chats/${encodeURIComponent(id)}`, {
      headers: uHeaders(deps),
    });
    if (!res.ok) {
      // a chat that is gone (404) has nobody to attribute; anything else is LinkedIn failing, and is said
      if (res.status !== 404) unattributed += kept.filter((m) => m.chat_id === id).length;
      continue;
    }
    const c = (await res.json()) as Record<string, unknown>;
    const one = oneToOne(c);
    chats.set(id, one ? { ...one, group: false } : { group: true });
  }
  const messages = kept
    .filter((m) => {
      const c = chats.get(String(m.chat_id));
      return !!c && !c.group && !!c.providerId;
    })
    .map((m) => {
      const c = chats.get(String(m.chat_id))!;
      return {
        id: String(m.id),
        chatId: String(m.chat_id),
        text: String(m.text).trim(),
        at: isoDate(m.timestamp) ?? String(m.timestamp ?? ''),
        fromMe: m.is_sender === 1 || m.is_sender === true,
        senderId: typeof m.sender_id === 'string' ? m.sender_id : undefined,
        counterpart: { providerId: c.providerId!, name: c.name },
      };
    });
  const latest = raw
    .map((m) => isoDate(m.timestamp))
    .filter((t): t is string => !!t)
    .sort()
    .at(-1);
  return {
    messages,
    latest: latest ?? null,
    more: !!cursor,
    cursor: cursor ?? null,
    complete: unattributed === 0,
    unattributed,
  };
}

// ---- LinkedIn activity: 1:1 chat history and post engagement, with signed cursors ------------------------------

/** A cursor Orbit hands out for a multi-call read: its state, signed for this account so it cannot be forged. */
async function sealCursor(deps: ConnectorDeps, accountId: string, state: unknown): Promise<string> {
  const payload = base64(new TextEncoder().encode(JSON.stringify(state)))
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  const sig = await accountToken(`cursor:${accountId}:${payload}`, deps.signingKey!);
  return `${payload}.${sig}`;
}

/** The state inside a cursor this server sealed for this account, or undefined when it is not one. */
async function openCursor<T>(
  deps: ConnectorDeps,
  accountId: string,
  cursor: unknown,
): Promise<T | undefined> {
  if (typeof cursor !== 'string' || !deps.signingKey) return undefined;
  const dot = cursor.lastIndexOf('.');
  if (dot <= 0) return undefined;
  const payload = cursor.slice(0, dot);
  if (!(await tokenValid(`cursor:${accountId}:${payload}`, cursor.slice(dot + 1), deps.signingKey)))
    return undefined;
  try {
    const bin = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)))) as T;
  } catch {
    return undefined;
  }
}

/** A short piece of a message or comment: enough to recognise it, never the whole text. */
export const SNIPPET_MAX = 140;
const snippet = (v: unknown) =>
  typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, SNIPPET_MAX) : '';

/** Chats per page of the chat list, and Unipile requests per /chats/history call (the rest continue by cursor). */
export const HISTORY_CHATS_PAGE = 40;
export const HISTORY_UPSTREAM_PER_CALL = 24;

interface HistoryState {
  /** only messages after this (ISO); none reads the whole history */
  a?: string;
  /** the chat list's next page: undefined before the first page, null once every page is read */
  c?: string | null;
  /** chats from the current page still to read: id, the other person's member id, their name, a message cursor */
  q: { id: string; m: string; n?: string; k?: string }[];
}

/**
 * The student's 1:1 LinkedIn chats and their messages, the whole history or since `after`: per chat the other
 * person's member id and, per message, its id, time, direction and a short snippet. Groups, channels, ads, events
 * and hidden or deleted messages are left out. One call makes at most HISTORY_UPSTREAM_PER_CALL requests to Unipile
 * (whose chats and messages are synced on its side, so reading them costs LinkedIn nothing); `cursor` continues the
 * read and is null once everything was read. A chat cut off mid-way comes back in the next call with its remaining
 * messages. `latest` is the newest message time in this call.
 */
async function unipileChatHistory(deps: ConnectorDeps, body: Record<string, unknown>, doFetch: typeof fetch) {
  const accountId = String(body.accountId ?? '');
  let st: HistoryState;
  if (body.cursor) {
    const open = await openCursor<HistoryState>(deps, accountId, body.cursor);
    if (!open || !Array.isArray(open.q))
      return { ok: false, reason: 'bad_cursor', message: 'That read cannot be continued. Start it again.' };
    st = open;
  } else {
    const parsed = typeof body.after === 'string' ? new Date(body.after) : undefined;
    st = { q: [], ...(parsed && !Number.isNaN(parsed.getTime()) ? { a: parsed.toISOString() } : {}) };
  }
  const out = new Map<
    string,
    {
      chatId: string;
      memberId: string;
      name?: string;
      messages: { id: string; at: string; out: boolean; text: string }[];
    }
  >();
  let latest: string | undefined;
  let groups = 0;
  let budget = HISTORY_UPSTREAM_PER_CALL;
  while (budget > 0) {
    if (!st.q.length) {
      if (st.c === null) break;
      const q = new URLSearchParams({
        account_id: accountId,
        account_type: 'LINKEDIN',
        limit: String(HISTORY_CHATS_PAGE),
      });
      if (st.c) q.set('cursor', st.c);
      else if (st.a) q.set('after', st.a);
      budget--;
      const res = await doFetch(`${deps.unipileBase}/api/v1/chats?${q}`, { headers: uHeaders(deps) });
      if (!res.ok) throw new Error(`unipile ${res.status}`);
      const b = (await res.json()) as { items?: Record<string, unknown>[]; cursor?: string | null };
      st.c = typeof b.cursor === 'string' && b.cursor ? b.cursor : null;
      for (const c of b.items ?? []) {
        const one = typeof c.id === 'string' ? oneToOne(c) : undefined;
        if (!one) {
          groups++;
          continue;
        }
        st.q.push({ id: c.id as string, m: one.providerId, ...(one.name ? { n: one.name } : {}) });
      }
      continue;
    }
    const chat = st.q[0]!;
    const q = new URLSearchParams({ limit: '250' });
    if (chat.k) q.set('cursor', chat.k);
    else if (st.a) q.set('after', st.a);
    budget--;
    const res = await doFetch(
      `${deps.unipileBase}/api/v1/chats/${encodeURIComponent(chat.id)}/messages?${q}`,
      { headers: uHeaders(deps) },
    );
    if (res.status === 404) {
      // the chat is gone: nothing to read
      st.q.shift();
      continue;
    }
    if (!res.ok) throw new Error(`unipile ${res.status}`);
    const b = (await res.json()) as { items?: Record<string, unknown>[]; cursor?: string | null };
    const entry = out.get(chat.id) ?? {
      chatId: chat.id,
      memberId: chat.m,
      ...(chat.n ? { name: chat.n } : {}),
      messages: [],
    };
    for (const m of b.items ?? []) {
      const at = isoDate(m.timestamp);
      if (!at || !isWritten(m) || typeof m.id !== 'string') continue;
      if (!latest || at > latest) latest = at;
      entry.messages.push({
        id: m.id,
        at,
        out: m.is_sender === 1 || m.is_sender === true,
        text: snippet(m.text),
      });
    }
    out.set(chat.id, entry);
    chat.k = typeof b.cursor === 'string' && b.cursor ? b.cursor : undefined;
    if (!chat.k) st.q.shift();
  }
  const done = !st.q.length && st.c === null;
  return {
    chats: [...out.values()].filter((c) => c.messages.length),
    latest: latest ?? null,
    groups,
    cursor: done ? null : await sealCursor(deps, accountId, st),
  };
}

/** Posts of the student's whose comments and reactions are read: the most recent ones, one page. */
export const POSTS_MAX = 20;
/** Unipile requests per /posts/activity call; each is a LinkedIn read, so few. */
export const POSTS_UPSTREAM_PER_CALL = 8;
/** Without `commentsSince`, the student's own comments are read back this far. */
export const OWN_COMMENTS_DAYS = 365;

/**
 * A comment's date as Unipile gives it: ISO text, epoch time, or LinkedIn's relative form ("3d", "2w", "5mo",
 * "1yr", "4h", "now"), read against `now`. Undefined when it is none of those.
 */
export function postDate(v: unknown, now: Date): string | undefined {
  const exact = isoDate(v);
  if (exact) return exact;
  if (typeof v !== 'string') return undefined;
  const t = v.trim().toLowerCase();
  if (t === 'now' || t === 'just now') return now.toISOString();
  const m = /^(\d+)\s*(s|sec|m|min|h|hr|d|w|wk|mo|y|yr)s?(?:\s+ago)?$/.exec(t);
  if (!m) return undefined;
  const n = Number(m[1]);
  const unit = { s: 1e3, sec: 1e3, m: 6e4, min: 6e4, h: 36e5, hr: 36e5, d: 864e5, w: 6048e5, wk: 6048e5 }[
    m[2] as 's'
  ];
  const d = new Date(now);
  if (unit) d.setTime(d.getTime() - n * unit);
  else if (m[2] === 'mo') d.setUTCMonth(d.getUTCMonth() - n);
  else d.setUTCFullYear(d.getUTCFullYear() - n);
  return d.toISOString();
}

/** A post id `GET /posts/{id}` reads: an activity URN becomes its number, other URNs stay as they are. */
function postLookupId(v: string): string {
  const m = /^urn:li:activity:(\d+)$/.exec(v);
  return m ? m[1]! : v;
}

interface PostTask {
  /** comments ('c') or reactions ('r') on one of the student's posts, or who wrote a post the student commented on ('a') */
  t: 'c' | 'r' | 'a';
  /** the post: its social id (c, r) or the id to look it up by (a) */
  s: string;
  /** the post's time (c, r), the fallback date for what is on it */
  at?: string;
  /** the post's counters when it was listed: "comments:reactions" */
  sig?: string;
  /** Unipile's cursor within the post */
  k?: string;
  /** a: the student's comments on that post */
  cm?: { id: string; at?: string; text: string }[];
}

interface PostState {
  /** the student's own member id */
  me: string;
  q: PostTask[];
  /** the student's own comments still to page through (undefined once done); `since` stops paging at older ones */
  own?: { k?: string; since?: string };
  /** the student's own posts (social ids), so a comment on one is not read as a comment on someone else's */
  mine: string[];
}

type PostItem = {
  kind: 'comment_in' | 'reaction_in' | 'comment_out';
  /** the other person's LinkedIn member id */
  memberId: string;
  at: string;
  /** stable per comment, or per post and person for a reaction */
  id: string;
  postId: string;
  text?: string;
};

/**
 * Engagement on LinkedIn posts: who commented on and reacted to the student's recent posts (POSTS_MAX, newest
 * first; a post whose counters match `seen[socialId]` was read before and is skipped), and the student's own comments
 * on other people's posts (back to `commentsSince`, else a year), each with the post author found by one lookup per
 * post.
 * Reactions carry no time on LinkedIn, so they take the post's. Replies under comments are not read. `cursor`
 * continues the read and is null once everything was read; `postsRead` are the posts finished in this call (with the
 * counters to pass as `seen` next time) and `ownDone` says the student's comments were read to the end.
 */
async function unipilePostActivity(
  deps: ConnectorDeps,
  body: Record<string, unknown>,
  doFetch: typeof fetch,
  now: Date,
) {
  const accountId = String(body.accountId ?? '');
  const acct = encodeURIComponent(accountId);
  const get = async (path: string) =>
    doFetch(`${deps.unipileBase}${path}${path.includes('?') ? '&' : '?'}account_id=${acct}`, {
      headers: uHeaders(deps),
    });
  let budget = POSTS_UPSTREAM_PER_CALL;
  let st: PostState;
  let olderPosts = false;
  /** posts whose comments and reactions were read to the end in this call, with the counters they were listed at */
  const finished = new Map<string, string>();
  if (body.cursor) {
    const open = await openCursor<PostState>(deps, accountId, body.cursor);
    if (!open || !Array.isArray(open.q) || !open.me)
      return { ok: false, reason: 'bad_cursor', message: 'That read cannot be continued. Start it again.' };
    st = open;
  } else {
    budget -= 2;
    const meRes = await get('/api/v1/users/me');
    if (!meRes.ok) throw new Error(`unipile ${meRes.status}`);
    const me = String(((await meRes.json()) as { provider_id?: unknown }).provider_id ?? '');
    if (!me) throw new Error('unipile gave no member id for the account');
    const postsRes = await get(`/api/v1/users/${encodeURIComponent(me)}/posts?limit=${POSTS_MAX}`);
    if (!postsRes.ok) throw new Error(`unipile ${postsRes.status}`);
    const pb = (await postsRes.json()) as { items?: Record<string, unknown>[]; cursor?: string | null };
    olderPosts = !!pb.cursor;
    const seen = body.seen && typeof body.seen === 'object' ? (body.seen as Record<string, unknown>) : {};
    // the student's own comments since the last read; the first read goes back a year
    const since =
      typeof body.commentsSince === 'string' && !Number.isNaN(Date.parse(body.commentsSince))
        ? new Date(body.commentsSince).toISOString()
        : new Date(now.getTime() - OWN_COMMENTS_DAYS * 86_400_000).toISOString();
    st = { me, q: [], mine: [], own: { since } };
    for (const p of pb.items ?? []) {
      const socialId = typeof p.social_id === 'string' ? p.social_id : undefined;
      if (!socialId) continue;
      st.mine.push(socialId);
      if (typeof p.id === 'string' || typeof p.id === 'number') st.mine.push(String(p.id));
      const comments = Number(p.comment_counter ?? 0) || 0;
      const reactions = Number(p.reaction_counter ?? 0) || 0;
      const sig = `${comments}:${reactions}`;
      if (seen[socialId] === sig) continue;
      const at = postDate(p.parsed_datetime, now) ?? postDate(p.date, now);
      if (comments > 0) st.q.push({ t: 'c', s: socialId, at, sig });
      if (reactions > 0) st.q.push({ t: 'r', s: socialId, at, sig });
      // nothing on it yet: read as it is
      if (!comments && !reactions) finished.set(socialId, sig);
    }
  }
  const items: PostItem[] = [];
  let ownDone = false;
  const finish = (task: PostTask) => {
    st.q.shift();
    if (task.t !== 'a' && task.sig) finished.set(task.s, task.sig);
  };
  while (budget > 0) {
    const task = st.q[0];
    if (!task) {
      if (!st.own) break;
      // the student's own comments, newest first, back to `since`
      budget--;
      const q = new URLSearchParams({ limit: '100' });
      if (st.own.k) q.set('cursor', st.own.k);
      const res = await get(`/api/v1/users/${encodeURIComponent(st.me)}/comments?${q}`);
      if (!res.ok) throw new Error(`unipile ${res.status}`);
      const b = (await res.json()) as { items?: Record<string, unknown>[]; cursor?: string | null };
      const byPost = new Map<string, PostTask>();
      let older = false;
      for (const c of b.items ?? []) {
        const at = postDate(c.date, now);
        if (st.own.since && at && at < st.own.since) {
          older = true;
          continue;
        }
        const post = [c.post_urn, c.post_id].find((x): x is string => typeof x === 'string' && !!x);
        if (
          !post ||
          typeof c.id !== 'string' ||
          st.mine.includes(post) ||
          st.mine.includes(postLookupId(post))
        )
          continue;
        const task = byPost.get(post) ?? { t: 'a' as const, s: post, cm: [] };
        task.cm!.push({ id: c.id, ...(at ? { at } : {}), text: snippet(c.text) });
        byPost.set(post, task);
      }
      st.q.push(...byPost.values());
      const next = typeof b.cursor === 'string' && b.cursor ? b.cursor : undefined;
      if (next && !older) st.own.k = next;
      else {
        st.own = undefined;
        ownDone = true;
      }
      continue;
    }
    budget--;
    if (task.t === 'a') {
      // who wrote the post the student commented on
      const res = await get(`/api/v1/posts/${encodeURIComponent(postLookupId(task.s))}`);
      st.q.shift();
      if (res.status === 404 || res.status === 422) continue;
      if (!res.ok) throw new Error(`unipile ${res.status}`);
      const p = (await res.json()) as { author?: Record<string, unknown>; parsed_datetime?: unknown };
      const author = typeof p.author?.id === 'string' ? p.author.id : '';
      if (!author || p.author?.is_company === true || author === st.me) continue;
      const postAt = postDate(p.parsed_datetime, now);
      for (const c of task.cm ?? []) {
        const at = c.at ?? postAt;
        if (!at) continue;
        items.push({ kind: 'comment_out', memberId: author, at, id: c.id, postId: task.s, text: c.text });
      }
      continue;
    }
    const q = new URLSearchParams({ limit: '100' });
    if (task.k) q.set('cursor', task.k);
    const path = `/api/v1/posts/${encodeURIComponent(task.s)}/${task.t === 'c' ? 'comments' : 'reactions'}?${q}`;
    const res = await get(path);
    if (res.status === 404) {
      finish(task);
      continue;
    }
    if (!res.ok) throw new Error(`unipile ${res.status}`);
    const b = (await res.json()) as {
      items?: Record<string, unknown>[];
      cursor?: string | null;
      paging?: { cursor?: string | null };
    };
    for (const it of b.items ?? []) {
      if (task.t === 'c') {
        const d = (it.author_details ?? {}) as Record<string, unknown>;
        const who = typeof d.id === 'string' ? d.id : '';
        if (!who || who === st.me || typeof it.id !== 'string') continue;
        const at = postDate(it.date, now) ?? task.at;
        if (!at) continue;
        items.push({
          kind: 'comment_in',
          memberId: who,
          at,
          id: it.id,
          postId: task.s,
          text: snippet(it.text),
        });
      } else {
        const a = (it.author ?? {}) as Record<string, unknown>;
        const who = typeof a.id === 'string' ? a.id : '';
        if (!who || who === st.me || String(a.type ?? '').toUpperCase() === 'COMPANY' || !task.at) continue;
        items.push({
          kind: 'reaction_in',
          memberId: who,
          at: task.at,
          id: `${task.s}:${who}`,
          postId: task.s,
        });
      }
    }
    const next = [b.paging?.cursor, b.cursor].find((x): x is string => typeof x === 'string' && !!x);
    if (next) task.k = next;
    else finish(task);
  }
  // a post is read once neither its comments nor its reactions are still waiting
  const postsRead = [...finished]
    .filter(([s]) => !st.q.some((t) => t.s === s && t.t !== 'a'))
    .map(([socialId, seen]) => ({ socialId, seen }));
  const done = !st.q.length && !st.own;
  return {
    ok: true,
    items,
    postsRead,
    ownDone,
    olderPosts,
    cursor: done ? null : await sealCursor(deps, accountId, st),
  };
}

// ---- Third-party engagement (plan 21): one upstream page per call, ids and dates only ---------------------------

export type EngagementWant = 'posts' | 'reactions' | 'comments' | 'thread';
const ENGAGEMENT_WANTS = new Set<EngagementWant>(['posts', 'reactions', 'comments', 'thread']);
/** Page sizes per kind of read. */
export const ENGAGEMENT_LIMITS: Record<EngagementWant, number> = {
  posts: 20,
  reactions: 100,
  comments: 100,
  thread: 50,
};
/** The random wait before each paced upstream call, in milliseconds. */
export const JITTER_MIN_MS = 400;
export const JITTER_MAX_MS = 1500;

export function jitterMs(random: () => number): number {
  const r = Math.min(Math.max(random(), 0), 0.999999);
  return JITTER_MIN_MS + Math.floor(r * (JITTER_MAX_MS - JITTER_MIN_MS + 1));
}

interface EngagementRequest {
  want: EngagementWant;
  memberId?: string;
  postId?: string;
  cursor?: string;
}

/** The request /engagement was sent, or why it cannot be read (answered before anything is counted). */
function engagementRequest(
  body: Record<string, unknown>,
): EngagementRequest | { ok: false; reason: 'bad_request'; message: string } {
  const bad = (message: string) => ({ ok: false as const, reason: 'bad_request' as const, message });
  const want = String(body.want ?? '') as EngagementWant;
  if (!ENGAGEMENT_WANTS.has(want)) return bad('Say what to read: posts, reactions, comments or thread.');
  const memberId = text(body.memberId, 200);
  const postId = text(body.postId, 200);
  const cursor = text(body.cursor, 2000);
  if (want === 'thread' ? !postId : !memberId)
    return bad(want === 'thread' ? 'Say which post to read.' : 'Say whose activity to read.');
  return { want, memberId, postId, cursor };
}

/** The post id a thread read asks Unipile for: a bare activity number becomes its URN (the post's social id). */
function threadPostId(v: string): string {
  return /^\d+$/.test(v) ? `urn:li:activity:${v}` : v;
}

/** A LinkedIn member id from a mention: an id field, or the last part of a profile URN; never a slug or a URL. */
function mentionMemberId(m: Record<string, unknown>): string | undefined {
  for (const k of ['provider_id', 'profile_id', 'member_id', 'id', 'urn', 'profile_urn', 'entity_urn']) {
    const v = m[k];
    if (typeof v !== 'string' || !v.trim()) continue;
    const t = v.trim();
    if (/^https?:|\//.test(t)) continue;
    const urn = /^urn:li:(?:fsd_profile|fs_miniProfile|member|person|profile):([^,()\s]+)$/.exec(t);
    if (urn) return urn[1];
    if (t.startsWith('urn:')) continue;
    if (/^[A-Za-z0-9_-]{6,}$/.test(t)) return t;
  }
  return undefined;
}

const isCompany = (a: Record<string, unknown>) =>
  a.is_company === true || /^(COMPANY|ORGANIZATION)$/i.test(String(a.type ?? ''));

/**
 * One page of a person's public LinkedIn activity, in exactly one upstream call:
 *   posts      GET /users/{member}/posts      -> their posts with counters, what they repost, whom they mention
 *   reactions  GET /users/{member}/reactions  -> the posts (or comments) they reacted to, with that post's author
 *   comments   GET /users/{member}/comments   -> the posts they commented on, and when
 *   thread     GET /posts/{post}/comments     -> who commented on one post, and when
 * Post ids are normalised as /posts/activity does (an activity URN becomes its number) so the pages match each
 * other. No comment text ever comes back. LinkedIn refusing the person (404, 422) is `unavailable`, not an error.
 */
async function unipileEngagement(
  deps: ConnectorDeps,
  accountId: string,
  r: EngagementRequest,
  doFetch: typeof fetch,
  now: Date,
) {
  const q = new URLSearchParams({ account_id: accountId, limit: String(ENGAGEMENT_LIMITS[r.want]) });
  if (r.cursor) q.set('cursor', r.cursor);
  const path =
    r.want === 'thread'
      ? `/api/v1/posts/${encodeURIComponent(threadPostId(r.postId!))}/comments`
      : `/api/v1/users/${encodeURIComponent(r.memberId!)}/${r.want}`;
  const res = await doFetch(`${deps.unipileBase}${path}?${q}`, { headers: uHeaders(deps) });
  if (res.status === 404 || res.status === 422)
    return { ok: false, reason: 'unavailable', message: "LinkedIn wouldn't show this person's activity." };
  if (!res.ok) throw await upstreamError(res);
  const b = (await res.json()) as {
    items?: unknown[];
    cursor?: string | null;
    paging?: { cursor?: string | null };
  };
  const cursor = [b.cursor, b.paging?.cursor].find((x): x is string => typeof x === 'string' && !!x) ?? null;
  const rows = (Array.isArray(b.items) ? b.items : []).filter(
    (x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x),
  );
  const id = (v: unknown) =>
    typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : undefined;
  const obj = (v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const count = (v: unknown) => {
    const n = Number(v ?? 0);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  };

  if (r.want === 'posts') {
    const items = rows.flatMap((p) => {
      const socialId = id(p.social_id);
      const own = id(p.id);
      const postId =
        socialId && /^urn:li:activity:\d+$/.test(socialId) ? postLookupId(socialId) : (own ?? socialId);
      if (!postId) return [];
      const people = (Array.isArray(p.mentions) ? p.mentions : [])
        .map(obj)
        .filter((m) => Object.keys(m).length && !isCompany(m));
      const mentions = [...new Set(people.map(mentionMemberId).filter((x): x is string => !!x))];
      const repostOf = p.is_repost === true ? id(obj(obj(p.repost_content).author).id) : undefined;
      const at = postDate(p.parsed_datetime, now) ?? postDate(p.date, now);
      return [
        {
          id: postLookupId(postId),
          ...(socialId ? { socialId } : {}),
          ...(at ? { at } : {}),
          reactions: count(p.reaction_counter),
          comments: count(p.comment_counter),
          ...(repostOf ? { repostOf } : {}),
          mentions,
          tagged: people.length,
        },
      ];
    });
    return { ok: true, want: 'posts', items, cursor };
  }
  if (r.want === 'reactions') {
    const items = rows.flatMap((x) => {
      const postId = id(x.post_id);
      const author = obj(x.author);
      const authorId = id(author.id);
      if (!postId || !authorId || isCompany(author)) return [];
      return [{ postId: postLookupId(postId), authorId, onComment: !!id(x.comment_id) }];
    });
    return { ok: true, want: 'reactions', items, cursor };
  }
  if (r.want === 'comments') {
    const items = rows.flatMap((c) => {
      const cid = id(c.id);
      const post = id(c.post_urn) ?? id(c.post_id);
      if (!cid || !post) return [];
      const at = postDate(c.date, now);
      const threadId = id(c.thread_id);
      return [
        { id: cid, postId: postLookupId(post), ...(at ? { at } : {}), ...(threadId ? { threadId } : {}) },
      ];
    });
    return { ok: true, want: 'comments', items, cursor };
  }
  const items = rows.flatMap((c) => {
    const cid = id(c.id);
    const who = Object.keys(obj(c.author_details)).length ? obj(c.author_details) : obj(c.author);
    const commenterId = id(who.id) ?? id(who.provider_id);
    if (!cid || !commenterId || isCompany(who)) return [];
    const at = postDate(c.date, now);
    return [{ id: cid, commenterId, ...(at ? { at } : {}) }];
  });
  return { ok: true, want: 'thread', items, cursor };
}

/** Today's use of each LinkedIn ledger for one account, counted by nothing (for Settings). */
async function ledgerReport(
  take: Take,
  totals: LedgerTotals,
  accountId: string,
  now: Date,
  h: Record<string, string>,
): Promise<Response> {
  if (!take.peek) return json(503, { error: 'unavailable right now' }, h);
  const kinds: LedgerKind[] = ['profile', 'posts', 'search', 'company'];
  let used: number[];
  try {
    used = await take.peek(kinds.map((k) => ledgerBucket(k, accountId, now, totals[k]).key));
  } catch {
    return json(503, { error: 'unavailable right now' }, h);
  }
  const out: Record<string, unknown> = { ok: true, day: now.toISOString().slice(0, 10) };
  kinds.forEach((k, i) => {
    out[k] = { used: Math.min(Math.max(used[i] ?? 0, 0), totals[k]), limit: totals[k] };
  });
  return json(200, out, h);
}

/**
 * LinkedIn's id for a company, school or place never changes and is the same for every account, so it is asked once:
 * kept in this process and in the shared store, 30 days (a name LinkedIn does not know, 1 day). Before, every /search
 * with a company filter cost two LinkedIn reads, and every page of it again; now the filter costs nothing after the
 * first time anyone asked for that name. A failed lookup is never kept.
 */
const PARAM_DAYS = 30;
const PARAM_MISS_DAYS = 1;
const paramIds = new WeakMap<ConnectorDeps, Map<string, { id?: string; until: number }>>();

/** The first LinkedIn search-parameter id for a name ("Goldman Sachs" -> its company id), if LinkedIn knows it. */
async function searchParameterId(
  deps: ConnectorDeps,
  accountId: string,
  type: 'COMPANY' | 'SCHOOL' | 'LOCATION',
  keywords: string,
  doFetch: typeof fetch,
): Promise<string | undefined> {
  const key = `li_param:${type}:${keywords.trim().toLowerCase().replace(/\s+/g, ' ')}`;
  const nowMs = Date.now();
  let mem = paramIds.get(deps);
  if (!mem) paramIds.set(deps, (mem = new Map()));
  const known = mem.get(key);
  if (known && known.until > nowMs) return known.id;
  const keep = (id: string | undefined) =>
    mem.set(key, { id, until: nowMs + (id ? PARAM_DAYS : PARAM_MISS_DAYS) * 86_400_000 });
  const kept = await sharedGet(deps, key);
  if (kept && 'id' in kept) {
    const id = typeof kept.id === 'string' && kept.id ? kept.id : undefined;
    keep(id);
    return id;
  }
  const q = new URLSearchParams({ account_id: accountId, type, keywords, limit: '1' });
  const res = await doFetch(`${deps.unipileBase}/api/v1/linkedin/search/parameters?${q}`, {
    headers: uHeaders(deps),
  });
  if (!res.ok) return undefined;
  const b = (await res.json()) as { items?: { id?: string | number }[] };
  const raw = b.items?.[0]?.id;
  const id = raw === undefined || raw === null || raw === '' ? undefined : String(raw);
  keep(id);
  await sharedPut(deps, key, { id: id ?? null }, id ? PARAM_DAYS : PARAM_MISS_DAYS);
  return id;
}

const text = (v: unknown, max = 120) =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;

/**
 * A LinkedIn people search (classic) from the student's account: keywords and a title as written, and a company,
 * school and location by name (each turned into LinkedIn's id first; a name LinkedIn does not know becomes a
 * keyword instead). By default it looks past the student's own connections (2nd and 3rd degree).
 */
/** A search result's current positions, trimmed to what Orbit keeps: the company, its LinkedIn id and logo, the role. */
export function currentPositions(
  raw: unknown,
): { company: string; companyId?: string; logoUrl?: string; role?: string }[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    .map((x) => ({
      company: text(x.company, 160) ?? '',
      companyId: x.company_id == null ? undefined : text(String(x.company_id), 60),
      logoUrl: licdn(x.logo),
      role: text(x.role, 200),
    }))
    .filter((x) => x.company)
    .slice(0, 3);
  return out.length ? out : undefined;
}

async function unipileSearch(deps: ConnectorDeps, body: Record<string, unknown>, doFetch: typeof fetch) {
  const accountId = String(body.accountId ?? '');
  const keywords = [text(body.keywords, 200)];
  const company = text(body.company);
  const school = text(body.school);
  const location = text(body.location);
  const title = text(body.title);
  const distance = Array.isArray(body.distance)
    ? [...new Set(body.distance.map(Number).filter((n) => n === 1 || n === 2 || n === 3))]
    : [];
  const search: Record<string, unknown> = {
    api: 'classic',
    category: 'people',
    network_distance: distance.length ? distance : [2, 3],
  };
  const advanced: Record<string, string> = {};
  // strict: a filter LinkedIn has no id for is refused, not searched as words (a network search's lookup keeps what
  // LinkedIn lists as a fact, which a keyword hit is not)
  const strict = body.strict === true;
  const unknownFilter = {
    ok: false,
    reason: 'unknown_filter',
    message: 'LinkedIn does not know that company, school or place.',
  } as const;
  if (title) advanced.title = title;
  if (company) {
    const id = await searchParameterId(deps, accountId, 'COMPANY', company, doFetch);
    if (id) search.company = [id];
    else if (strict) return unknownFilter;
    else advanced.company = company;
  }
  if (school) {
    const id = await searchParameterId(deps, accountId, 'SCHOOL', school, doFetch);
    if (id) search.school = [id];
    else if (strict) return unknownFilter;
    else advanced.school = school;
  }
  if (location) {
    const id = await searchParameterId(deps, accountId, 'LOCATION', location, doFetch);
    if (id) search.location = [id];
    else if (strict) return unknownFilter;
    else keywords.push(location);
  }
  const kw = keywords.filter(Boolean).join(' ');
  if (kw) search.keywords = kw;
  if (Object.keys(advanced).length) search.advanced_keywords = advanced;
  // a sweep of the student's own connections (distance 1 alone) needs no keywords: it pages through who they know
  const sweep = body.sweep === true && distance.length === 1 && distance[0] === 1;
  if (!sweep && !kw && !Object.keys(advanced).length && !search.company && !search.school && !search.location)
    return {
      ok: false,
      reason: 'bad_request',
      message: 'Say who to look for: a role, company, school or name.',
    };
  const q = new URLSearchParams({ account_id: accountId, limit: '10' });
  if (typeof body.cursor === 'string' && body.cursor) q.set('cursor', body.cursor);
  const res = await doFetch(`${deps.unipileBase}/api/v1/linkedin/search?${q}`, {
    method: 'POST',
    headers: uHeaders(deps),
    body: JSON.stringify(search),
  });
  if (res.status >= 400 && res.status < 500)
    return { ok: false, reason: 'refused', message: await unipileError(res) };
  if (!res.ok) throw new Error(`unipile ${res.status}`);
  const b = (await res.json()) as {
    items?: Record<string, unknown>[];
    cursor?: string | null;
    paging?: { total_count?: number };
  };
  const degree = (d: unknown) => {
    const m = /(\d)/.exec(String(d ?? ''));
    return m ? Number(m[1]) : undefined;
  };
  return {
    ok: true,
    people: (b.items ?? [])
      .filter((p) => typeof p.name === 'string' && p.name.trim() && p.id)
      .map((p) => ({
        memberId: String(p.id),
        name: String(p.name).trim(),
        headline: text(p.headline, 220),
        location: text(p.location),
        profileUrl: text(p.public_profile_url, 300) ?? text(p.profile_url, 300),
        distance: degree(p.network_distance),
        // how many connections the student shares with them (LinkedIn's count, when it gives one)
        mutualCount: [p.shared_connections_count, p.mutual_connections_count].find(
          (n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0,
        ),
        // LinkedIn's own photo link (it expires after a few weeks, so it is for showing, not keeping)
        pictureUrl: [p.profile_picture_url, p.profile_picture_url_large]
          .map((u) => text(u, 1000))
          .find((u): u is string => !!u && isLinkedInImage(u)),
        // where they work now, when LinkedIn says (their company's id and logo come with it): a search page names
        // ten people's employers for one call, where a profile read names one
        positions: currentPositions(p.current_positions),
      })),
    cursor: b.cursor ?? null,
    total: typeof b.paging?.total_count === 'number' ? b.paging.total_count : undefined,
  };
}

// ---- Enrichment (plan 17 E): a person's full LinkedIn profile, a company's page, optional web lookups -----------
//
// Unipile shapes, checked against its API reference and its official SDK (unipile-node-sdk 1.9.3, ISC licence):
//   GET /api/v1/users/{provider_id | public_identifier}?account_id=…&linkedin_sections=experience&linkedin_sections=…
//     -> work_experience[] {position, company, company_id, company_url, company_picture_url, current, start, end,
//        description (with the full experience section)},
//        education[] {school, school_id, school_picture_url, degree, field_of_study, start, end}, summary,
//        contact_info {emails, phones} (1st-degree connections), throttled_sections[], network_distance,
//        profile_picture_url(_large). Several sections go as one parameter each (a comma-joined list is refused).
//   GET /api/v1/linkedin/company/{id | public_identifier | urn}?account_id=… -> {id, name, public_identifier, logo,
//     website, industry[]}
// Payloads back to the browser are trimmed to what Orbit keeps.

/**
 * What enrichment needs from the deployment: the web budget and the optional web and people-data keys. Its LinkedIn
 * reads come out of the profile ledger (ConnectorDeps.ledger).
 */
export interface EnrichmentDeps {
  /** web lookups per visitor per day */
  webPerDay?: number;
  /** Exa (search plus page text); without it /web answers "unconfigured" */
  exaKey?: string;
  exaBase?: string;
  /** keys Orbit reports as set up or not (/providers); no route uses them yet */
  firecrawlKey?: string;
  apolloKey?: string;
  pdlKey?: string;
}

const ENRICH_ROUTES = new Set(['/profile', '/company', '/photo', '/web', '/providers']);

/** The sections a profile read may ask for: full ones, and the lighter previews for what matters less. */
export const PROFILE_SECTIONS = new Set([
  'experience',
  'education',
  'about',
  'skills',
  'languages',
  'certifications',
  'volunteering_experience',
  'projects',
  'experience_preview',
  'education_preview',
  'skills_preview',
  'languages_preview',
  'certifications_preview',
  '*_preview',
]);

/** Which providers this deployment has keys for, so the app can say "not set up" instead of failing. */
export function providerStatus(deps: ConnectorDeps) {
  const e = deps.enrichment ?? {};
  return {
    linkedin: !!deps.unipileKey && !!deps.unipileBase,
    exa: !!e.exaKey,
    firecrawl: !!e.firecrawlKey,
    apollo: !!e.apolloKey,
    peopleDataLabs: !!e.pdlKey,
  };
}

/** Today's bucket for web lookups, per visitor (LinkedIn reads use the ledgers instead). */
export function webBucket(visitor: string, now: Date, perDay: number): Bucket {
  const b = sendBucket(`visitor:${visitor}`, now, perDay);
  return { ...b, key: b.key.replace('connectors:send:', 'connectors:web:') };
}

async function enrichmentRoute(
  deps: ConnectorDeps,
  path: string,
  body: Record<string, unknown>,
  ctx: {
    h: Record<string, string>;
    doFetch: typeof fetch;
    take: Take;
    now: () => Date;
    visitor: string;
    spend: <K extends LedgerKind>(kind: K, caller: LedgerCaller<K>) => Promise<boolean>;
    saved: <K extends LedgerKind>(kind: K, caller: LedgerCaller<K>) => Promise<void>;
  },
): Promise<Response> {
  const { h, doFetch, take, now } = ctx;
  const e = deps.enrichment ?? {};
  const kind =
    path === '/profile' ? 'profile' : path === '/company' ? 'company' : path === '/photo' ? 'photo' : 'web';
  if (kind === 'web') {
    if (!e.exaKey) return unconfigured(h);
    let verdict: { allowed: boolean };
    try {
      verdict = await take([webBucket(ctx.visitor, now(), e.webPerDay ?? 30)]);
    } catch {
      return json(503, { error: 'unavailable right now' }, h);
    }
    if (!verdict.allowed)
      return json(
        200,
        {
          ok: false,
          reason: 'limit',
          message: 'Orbit has looked up as many people on the web as it allows today.',
        },
        h,
      );
  } else {
    if (!deps.unipileKey || !deps.unipileBase) return unconfigured(h);
    if (
      !(await accountTokenOk(
        String(body.accountId ?? ''),
        body.token,
        deps.signingKey,
        deps.browserKept ?? (async () => false),
      ))
    )
      return json(403, { error: 'this LinkedIn account is not linked to this browser' }, h);
    const accountId = String(body.accountId ?? '');
    const identifier = text(body.identifier, 200);
    // a profile read for a route the student is looking at may use most of the ledger; enrichment and photos less
    const caller =
      kind === 'photo' ? 'photo' : kind === 'profile' && body.purpose === 'route' ? 'route' : 'enrich';
    // plan 41: what Orbit already kept of this person answers first, with no read and nothing spent
    // (`fresh` asks LinkedIn again)
    const fresh = body.fresh === true;
    if (kind === 'profile' && identifier && deps.shared && !fresh) {
      const want = profileWant(body);
      const rec = await getPerson(deps.shared, identifier);
      if (rec && covers(rec, want.sections, want.recommendations)) {
        // what anyone would see is enough (`public`), or this account's own read of them is still kept
        const mine = body.public === true ? undefined : await getViewer(deps.shared, accountId, identifier);
        if (body.public === true || mine) {
          await ctx.saved('profile', caller);
          const profile = mine
            ? {
                ...rec.profile,
                distance: mine.distance,
                contact: mine.contact,
                mutualCount: mine.mutualCount,
              }
            : rec.profile;
          return json(200, { ok: true, profile, shared: true }, h);
        }
      }
    }
    // a read that only needs what anyone would see (`public`): another student's account may have read it today
    if (kind === 'profile' && body.public === true && !fresh) {
      const key = await profileShareKey(body);
      const hit = key ? await sharedGet(deps, key) : undefined;
      if (hit) {
        await ctx.saved('profile', caller);
        return json(200, { ok: true, profile: hit, shared: true }, h);
      }
    }
    if (kind === 'photo' && identifier && deps.shared && !fresh) {
      // a picture link the browser already has (the connections list, a search row, a chat): copied, not read
      const known = licdn(body.known);
      // a photo already kept (from any read of them, or handed over by this account's browser); "LinkedIn has no
      // picture for them" stands only while the browser has none either
      const had = await getPhoto(deps.shared, accountId, identifier);
      if (had && (had.url || !known)) {
        await ctx.saved('profile', 'photo');
        return json(
          200,
          {
            ok: true,
            photo: {
              pictureUrl: had.url,
              providerId: had.providerId,
              publicIdentifier: had.publicIdentifier,
              kept: true,
            },
          },
          h,
        );
      }
      if (known) {
        const kept = await keepOwnPhoto(
          deps.shared,
          deps.photos,
          accountId,
          [identifier],
          known,
          doFetch,
          now(),
        );
        if (kept) {
          await ctx.saved('profile', 'photo');
          return json(200, { ok: true, photo: { pictureUrl: kept, kept: true } }, h);
        }
        // the link would not copy and nothing else is known: the browser keeps the link it has
        if (body.keepOnly === true) return json(200, { ok: true, photo: { kept: false } }, h);
      }
    }
    // the swarm limit: a profile or photo read is a look at one person. Refused: the public record Orbit keeps of them
    // when it has what was asked for, else "later", with nothing read and nothing stored
    if ((kind === 'profile' || kind === 'photo') && identifier) {
      let v: TargetVerdict;
      try {
        v = await takeTarget(deps, accountId, identifier, caller);
      } catch {
        return json(503, { error: 'unavailable right now' }, h);
      }
      if (!v.allowed) {
        if (kind === 'profile') {
          const want = profileWant(body);
          const rec = deps.shared ? await getPerson(deps.shared, identifier) : undefined;
          const key =
            rec && covers(rec, want.sections, want.recommendations) ? undefined : await profileShareKey(body);
          const pub = rec && !key ? rec.profile : key ? await sharedGet(deps, key) : undefined;
          if (pub) return json(200, { ok: true, profile: pub, shared: true }, h);
        }
        return json(
          200,
          {
            ok: false,
            reason: 'busy',
            retryAt: v.retryAt ?? null,
            message: kind === 'profile' ? PROFILE_LATER : 'Orbit will look for this photo a little later.',
          },
          h,
        );
      }
    }
    let within: boolean;
    try {
      // a company page is not a profile view (nobody is told): it comes out of the company ledger
      within = kind === 'company' ? await ctx.spend('company', 'logos') : await ctx.spend('profile', caller);
    } catch {
      return json(503, { error: 'unavailable right now' }, h);
    }
    if (!within) return json(200, LEDGER_LIMIT, h);
    // a company found by its name first searches LinkedIn's companies, from the search ledger (below Discover)
    if (kind === 'company' && !text(body.identifier, 200) && text(body.name, 160)) {
      try {
        within = await ctx.spend('search', 'logos');
      } catch {
        return json(503, { error: 'unavailable right now' }, h);
      }
      if (!within) return json(200, LEDGER_LIMIT, h);
    }
  }
  try {
    if (kind === 'profile') {
      const read = await unipileProfile(deps, body, doFetch);
      // the logos LinkedIn shows on the profile, copied into Orbit's storage so they never expire (and kept for
      // everyone in the shared company list): the profile answers with the copies
      if (read.ok && 'profile' in read && read.profile)
        await keepProfileLogos(
          deps.companies,
          [...(read.profile.experience ?? []), ...(read.profile.education ?? [])],
          doFetch,
          now(),
          { accountId: String(body.accountId ?? '') || undefined },
        ).catch(() => 0);
      // every full read refreshes the shared copy, with only what anyone would see; a read LinkedIn held sections
      // back on is this account's alone
      if (read.ok && 'profile' in read && read.profile && !read.profile.throttled.length) {
        const key = await profileShareKey(body);
        // a month: someone's work history changes far more slowly than that, and Orbit reads a profile again only
        // after 45 days anyway
        if (key) await sharedPut(deps, key, publicProfile(read.profile as Record<string, unknown>), 30);
      }
      if (read.ok && 'profile' in read && read.profile) {
        const profile = await rememberRead(
          deps,
          String(body.accountId ?? ''),
          text(body.identifier, 200) ?? '',
          read.profile,
          read.pictures,
          profileWant(body),
          doFetch,
          now(),
        );
        return json(200, { ok: true, profile }, h);
      }
      return json(200, read, h);
    }
    if (kind === 'company') return json(200, await unipileCompany(deps, body, doFetch), h);
    if (kind === 'photo') {
      const accountId = String(body.accountId ?? '');
      const identifier = text(body.identifier, 200);
      if (!identifier)
        return json(200, { ok: false, reason: 'bad_request', message: 'Say whose photo to fetch.' }, h);
      const read = await readPlain(deps, accountId, identifier, doFetch);
      if (!('profile' in read)) return json(200, read, h);
      // the plainest read still says who they are, how many connections are shared and what they look like: all kept
      const profile = await rememberRead(
        deps,
        accountId,
        identifier,
        read.profile,
        read.pictures,
        { sections: [], recommendations: false },
        doFetch,
        now(),
      );
      return json(
        200,
        {
          ok: true,
          photo: {
            pictureUrl: profile.pictureUrl,
            providerId: profile.providerId,
            publicIdentifier: profile.publicIdentifier,
          },
        },
        h,
      );
    }
    return json(
      200,
      await exaSearch(e, body, doFetch, () =>
        recordQuietly(deps.usage, {
          provider: 'exa',
          operation: 'web',
          units: 1,
          costUsd: EXA_SEARCH_USD,
          accountId: ctx.visitor,
        }),
      ),
      h,
    );
  } catch (err) {
    return json(502, { error: err instanceof Error ? err.message : 'upstream error' }, h);
  }
}

/** A LinkedIn date as text: "2021-06", "6/2021", or an object {year, month, day}. */
function dateText(v: unknown): string | undefined {
  if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 40);
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (v && typeof v === 'object') {
    const d = v as { year?: unknown; month?: unknown; day?: unknown };
    const y = Number(d.year);
    if (!Number.isFinite(y) || y < 1900) return undefined;
    const m = Number(d.month);
    const day = Number(d.day);
    const pad = (n: number) => String(n).padStart(2, '0');
    return m >= 1 && m <= 12 ? `${y}-${pad(m)}${day >= 1 && day <= 31 ? `-${pad(day)}` : ''}` : String(y);
  }
  return undefined;
}

const licdn = (v: unknown) => {
  const u = text(v, 1000);
  return u && isLinkedInImage(u) ? u : undefined;
};

/** "https://www.linkedin.com/company/enactus-berkeley/" -> "enactus-berkeley" (numeric ids are not slugs). */
export function companySlugFromUrl(url: unknown): string | undefined {
  const m = /linkedin\.com\/(?:company|school)\/([^/?#]+)/i.exec(typeof url === 'string' ? url : '');
  const slug = m?.[1] ? decodeURIComponent(m[1]).toLowerCase() : undefined;
  return slug && !/^\d+$/.test(slug) ? slug : undefined;
}

/** A recommendation's caption is cut to this many characters; its text is never kept. */
export const RECOMMENDATION_CAPTION_MAX = 80;

export interface ProfileRecommendation {
  direction: 'received' | 'given';
  /** the other person's LinkedIn member id */
  actorId: string;
  actorName?: string;
  year?: number;
  caption?: string;
}

/**
 * The recommendations on a profile, read tolerantly: `recommendations.received/given`, or separate
 * `recommendations_received` / `recommendations_given` lists. Who wrote or received each one and when, never the text.
 */
export function mapRecommendations(p: Record<string, unknown>): ProfileRecommendation[] {
  const nested = (p.recommendations ?? {}) as Record<string, unknown>;
  const lists: [ProfileRecommendation['direction'], unknown][] = [
    ['received', Array.isArray(nested.received) ? nested.received : p.recommendations_received],
    ['given', Array.isArray(nested.given) ? nested.given : p.recommendations_given],
  ];
  const out: ProfileRecommendation[] = [];
  for (const [direction, list] of lists) {
    for (const r of Array.isArray(list) ? list : []) {
      if (!r || typeof r !== 'object') continue;
      const rec = r as Record<string, unknown>;
      const actor = (rec.actor && typeof rec.actor === 'object' ? rec.actor : {}) as Record<string, unknown>;
      const actorId = text(actor.provider_id, 200) ?? text(actor.id, 200);
      if (!actorId) continue;
      const name = [text(actor.first_name, 80), text(actor.last_name, 80)].filter(Boolean).join(' ');
      const caption = text(rec.caption, RECOMMENDATION_CAPTION_MAX);
      // LinkedIn's caption reads like "June 12, 2023, Ana managed Noah directly": the year is the one date it gives
      const year = Number(/\b(19[5-9]\d|20\d\d)\b/.exec(caption ?? '')?.[1] ?? rec.year ?? Number.NaN);
      out.push({
        direction,
        actorId,
        ...(name ? { actorName: name } : {}),
        ...(Number.isInteger(year) && year > 1950 ? { year } : {}),
        ...(caption ? { caption } : {}),
      });
      if (out.length >= 100) return out;
    }
  }
  return out;
}

/** The most of one position's description that is kept: a long one is cut, never dropped. */
export const POSITION_DESCRIPTION_MAX = 2000;

/**
 * One LinkedIn profile, trimmed to what Orbit keeps: identity, current and past positions (each with what the person
 * wrote about it, when LinkedIn gives it), schools, contact.
 */
export function mapProfile(p: Record<string, unknown>, opts: { recommendations?: boolean } = {}) {
  const num = (v: unknown) => {
    const n = typeof v === 'string' ? Number(v.replace(/[,+\s]/g, '')) : Number(v);
    return v !== null && v !== undefined && v !== '' && Number.isFinite(n) && n >= 0
      ? Math.floor(n)
      : undefined;
  };
  const str = (v: unknown, max = 200) => text(v, max);
  const degree = String(p.network_distance ?? '');
  const distance = /FIRST|DISTANCE_1/.test(degree)
    ? 1
    : /SECOND|DISTANCE_2/.test(degree)
      ? 2
      : /THIRD|DISTANCE_3/.test(degree)
        ? 3
        : undefined;
  const list = (v: unknown) =>
    (Array.isArray(v) ? v : []).filter(
      (x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x),
    );
  const contact = (p.contact_info ?? {}) as { emails?: unknown; phones?: unknown };
  const strings = (v: unknown, max: number) =>
    (Array.isArray(v) ? v : [])
      .map((x) => (typeof x === 'string' ? x.trim() : ''))
      .filter(Boolean)
      .slice(0, max);
  const emails = strings(contact.emails, 5).filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
  const phones = strings(contact.phones, 5).filter((x) => /\d{6,}/.test(x.replace(/\D/g, '')));
  return {
    providerId: str(p.provider_id),
    publicIdentifier: str(p.public_identifier),
    firstName: str(p.first_name),
    lastName: str(p.last_name),
    headline: str(p.headline, 220),
    location: str(p.location, 120),
    about: str(p.summary, 600),
    pictureUrl: licdn(p.profile_picture_url_large) ?? licdn(p.profile_picture_url),
    distance,
    // how many connections the reader shares with them, as LinkedIn states it on the profile (the reader's alone)
    mutualCount: num(p.shared_connections_count),
    experience: list(p.work_experience)
      .slice(0, 20)
      .map((x) => ({
        title: str(x.position, 160),
        company: str(x.company, 160),
        companyId: str(x.company_id, 60),
        companySlug: companySlugFromUrl(x.company_url),
        logoUrl: licdn(x.company_picture_url),
        location: str(x.location, 120),
        current: x.current === true || (x.current !== false && !dateText(x.end)),
        start: dateText(x.start),
        end: dateText(x.end),
        // what they did there, in their own words, when LinkedIn gives it (the full experience section does): the
        // lines the Roles profile quotes for "shown in work" (plan 44 §3)
        description: str(x.description, POSITION_DESCRIPTION_MAX),
      }))
      .filter((x) => x.company || x.title),
    education: list(p.education)
      .slice(0, 10)
      .map((x) => ({
        school: str(x.school, 160),
        schoolId: str(x.school_id, 60),
        logoUrl: licdn(x.school_picture_url),
        degree: str(x.degree, 120),
        field: str(x.field_of_study, 120),
        start: dateText(x.start),
        end: dateText(x.end),
      }))
      .filter((x) => x.school),
    contact: emails.length || phones.length ? { emails, phones } : undefined,
    throttled: strings(p.throttled_sections, 12),
    followerCount: num(p.follower_count),
    connectionsCount: num(p.connections_count),
    recommendations: opts.recommendations ? mapRecommendations(p) : undefined,
    // the rest of a full read (the student's own profile asks for every section); absent when not asked for
    ...extraSections(p, str, list),
  };
}

/** Skills, languages, certifications, projects and volunteering, mapped tolerantly (a name or an object). */
function extraSections(
  p: Record<string, unknown>,
  str: (v: unknown, max?: number) => string | undefined,
  list: (v: unknown) => Record<string, unknown>[],
) {
  const named = (v: unknown) =>
    (Array.isArray(v) ? v : [])
      .map((x) =>
        typeof x === 'string' ? x : x && typeof x === 'object' ? (x as { name?: unknown }).name : undefined,
      )
      .map((x) => str(x, 80))
      .filter((x): x is string => !!x);
  const out: Record<string, unknown> = {};
  if (Array.isArray(p.skills)) out.skills = named(p.skills).slice(0, 50);
  if (Array.isArray(p.languages))
    out.languages = (p.languages as unknown[])
      .map((x) =>
        typeof x === 'string'
          ? { name: str(x, 60) }
          : x && typeof x === 'object'
            ? {
                name: str((x as { name?: unknown }).name, 60),
                proficiency: str((x as { proficiency?: unknown }).proficiency, 60),
              }
            : {},
      )
      .filter((x) => !!x.name)
      .slice(0, 12);
  if (Array.isArray(p.certifications))
    out.certifications = list(p.certifications)
      .map((x) => ({
        name: str(x.name, 160),
        authority: str(x.organization ?? x.authority, 120),
        year: dateText(x.start ?? x.date)?.slice(0, 4),
      }))
      .filter((x) => !!x.name)
      .slice(0, 20);
  if (Array.isArray(p.projects))
    out.projects = list(p.projects)
      .map((x) => ({
        name: str(x.name ?? x.title, 160),
        description: str(x.description, 300),
        start: dateText(x.start),
        end: dateText(x.end),
      }))
      .filter((x) => !!x.name)
      .slice(0, 12);
  if (Array.isArray(p.volunteering_experience))
    out.volunteering = list(p.volunteering_experience)
      .map((x) => ({
        role: str(x.role ?? x.position, 120),
        organization: str(x.company ?? x.organization, 160),
        cause: str(x.cause, 80),
        start: dateText(x.start),
        end: dateText(x.end),
      }))
      .filter((x) => !!(x.role || x.organization))
      .slice(0, 12);
  return out;
}

/**
 * A person's full LinkedIn profile from the student's account, by their member id or public profile name, with the
 * sections asked for (only the known ones). Not found, throttled and refused come back as reasons, not errors.
 */
async function unipileProfile(deps: ConnectorDeps, body: Record<string, unknown>, doFetch: typeof fetch) {
  const accountId = String(body.accountId ?? '');
  const identifier = text(body.identifier, 200);
  if (!identifier) return { ok: false, reason: 'bad_request', message: 'Say whose profile to read.' };
  const sections = (Array.isArray(body.sections) ? body.sections : [])
    .map(String)
    .filter((x) => PROFILE_SECTIONS.has(x));
  const recommendations = body.recommendations === true;
  // both sections: who recommended them and whom they recommended (mapped tolerantly, the text never kept)
  if (recommendations) sections.push('recommendations_received', 'recommendations_given');
  // notify=false: reading someone's profile never tells them the student looked
  const q = new URLSearchParams({ account_id: accountId, notify: 'false' });
  // one linkedin_sections parameter per section: Unipile refuses several joined with commas ("Expected kind
  // 'StringEnum'"), which failed every read that asked for more than one section
  for (const sec of new Set(sections)) q.append('linkedin_sections', sec);
  const res = await doFetch(`${deps.unipileBase}/api/v1/users/${encodeURIComponent(identifier)}?${q}`, {
    headers: uHeaders(deps),
  });
  const failed = await profileFailure(res);
  if (failed) return failed;
  const p = (await res.json()) as Record<string, unknown>;
  return {
    ok: true as const,
    profile: mapProfile(p, { recommendations }),
    pictures: [licdn(p.profile_picture_url_large), licdn(p.profile_picture_url)],
  };
}

/** Why a profile read brought nothing back, as a reason the app knows; undefined when it succeeded. */
async function profileFailure(res: Response) {
  if (res.status === 404 || res.status === 422)
    return { ok: false, reason: 'not_found', message: 'LinkedIn could not find that profile.' };
  if (res.status === 429)
    return {
      ok: false,
      reason: 'throttled',
      message: 'LinkedIn asked Orbit to slow down. It carries on later.',
    };
  if (res.status >= 400 && res.status < 500)
    return { ok: false, reason: 'refused', message: await unipileError(res) };
  if (!res.ok) throw new Error(`unipile ${res.status}`);
  return undefined;
}

/**
 * The plain profile with no sections: the lightest read there is. It says who they are on LinkedIn, what they look
 * like and how many connections the reader shares with them. /photo and /mutuals make it only when nothing kept
 * answers (plan 41), and everything it brings is kept (rememberRead).
 */
async function readPlain(deps: ConnectorDeps, accountId: string, identifier: string, doFetch: typeof fetch) {
  const q = new URLSearchParams({ account_id: accountId, notify: 'false' });
  const res = await doFetch(`${deps.unipileBase}/api/v1/users/${encodeURIComponent(identifier)}?${q}`, {
    headers: uHeaders(deps),
  });
  const failed = await profileFailure(res);
  if (failed) return failed;
  const p = (await res.json()) as Record<string, unknown>;
  return {
    ok: true as const,
    profile: mapProfile(p),
    pictures: [licdn(p.profile_picture_url_large), licdn(p.profile_picture_url)],
  };
}

/** A company's LinkedIn page, by LinkedIn's id or its public name: its name, public name, logo and website. */
async function unipileCompany(deps: ConnectorDeps, body: Record<string, unknown>, doFetch: typeof fetch) {
  const accountId = String(body.accountId ?? '');
  const u = { base: deps.unipileBase ?? '', key: deps.unipileKey ?? '' };
  let identifier = text(body.identifier, 200);
  const byName = !identifier ? text(body.name, 160) : undefined;
  if (byName) {
    const found = await companyByName(u, accountId, byName, doFetch);
    if (!('id' in found)) return found;
    identifier = found.id;
  }
  if (!identifier) return { ok: false, reason: 'bad_request', message: 'Say which company to read.' };
  return companyPage(u, accountId, identifier, doFetch);
}

/**
 * A web search for one person (Exa: POST /search with the page text): their name in quotes plus a company or school
 * to tell namesakes apart. Results are links with a short excerpt; the browser decides what is surely them.
 */
async function exaSearch(
  e: EnrichmentDeps,
  body: Record<string, unknown>,
  doFetch: typeof fetch,
  paid?: () => Promise<void>,
) {
  const name = text(body.name, 120);
  if (!name) return { ok: false, reason: 'bad_request', message: 'Say who to look up.' };
  const query = [`"${name.replace(/"/g, '')}"`, text(body.company), text(body.school)]
    .filter(Boolean)
    .join(' ');
  const res = await doFetch(`${(e.exaBase ?? 'https://api.exa.ai').replace(/\/+$/, '')}/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', 'x-api-key': e.exaKey! },
    body: JSON.stringify({ query, type: 'auto', numResults: 6, contents: { text: { maxCharacters: 600 } } }),
  });
  if (res.status >= 400 && res.status < 500)
    return { ok: false, reason: 'refused', message: `The web search refused it (${res.status}).` };
  if (!res.ok) throw new Error(`exa ${res.status}`);
  await paid?.();
  const b = (await res.json()) as { results?: Record<string, unknown>[] };
  return {
    ok: true,
    results: (b.results ?? [])
      .filter((r) => typeof r.url === 'string' && /^https:\/\//.test(r.url))
      .slice(0, 6)
      .map((r) => ({
        url: String(r.url).slice(0, 300),
        title: text(r.title, 200),
        snippet: text(r.text, 600),
      })),
  };
}

// ---- Village adapter (v2: token per user, then people/companies paths; see _shared/providers/village.ts) --------

function looksLikeDomain(s: string): boolean {
  return /^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(
    s
      .trim()
      .replace(/^https?:\/\//i, '')
      .replace(/^www\./i, ''),
  );
}

/**
 * The client's `/paths` contract, answered with Village v2: a LinkedIn URL asks `/v2/people/paths`; a company
 * domain (`domain`, or a `company` that is one) asks `/v2/companies/paths`. Village has no name-only lookup, so a
 * bare name or company name gets no paths (and costs no credits).
 */
async function villagePaths(
  village: Village,
  user: VillageUser,
  body: Record<string, unknown>,
  paid?: (kind: 'person' | 'company') => Promise<void>,
) {
  const linkedinUrl = typeof body.linkedin_url === 'string' ? body.linkedin_url.trim() : '';
  const company = typeof body.company === 'string' ? body.company.trim() : '';
  const domain =
    typeof body.domain === 'string' && body.domain.trim()
      ? body.domain.trim()
      : company && looksLikeDomain(company)
        ? company
        : '';
  // Village refusing the key (401) or failing is an answer, not a crash: the browser pauses Village for the day on
  // 'unauthorized' instead of asking again on every route, and nothing waits on a 502
  const refused = (r: { ok: false; kind?: string; status?: number; message: string }) =>
    r.kind === 'http'
      ? { paths: [], reason: r.status === 401 ? 'unauthorized' : 'error', message: r.message }
      : undefined;
  let intros: VillageIntro[];
  if (linkedinUrl) {
    const r = await village.personPaths(user, { linkedin_url: linkedinUrl });
    if (!r.ok)
      return (
        refused(r) ??
        (() => {
          throw new Error(r.message);
        })()
      );
    await paid?.('person');
    intros = personIntros(r.value);
  } else if (domain) {
    const clean = domain
      .replace(/^https?:\/\//i, '')
      .replace(/^www\./i, '')
      .replace(/\/.*$/, '')
      .toLowerCase();
    const r = await village.companyPaths(user, { domain: clean, limit: 25 });
    if (!r.ok)
      return (
        refused(r) ??
        (() => {
          throw new Error(r.message);
        })()
      );
    await paid?.('company');
    intros = companyIntros(r.value);
  } else return { paths: [] };
  const fallbackTarget = typeof body.name === 'string' && body.name ? body.name : company;
  return {
    paths: intros.slice(0, 10).map((i) => ({
      introducer: {
        name: i.introducer.name,
        headline: i.introducer.headline,
        linkedin_url: i.introducer.linkedinUrl,
      },
      warmth: i.warmth,
      hops: [
        'You',
        ...(i.degree >= 3 ? ['a teammate'] : []),
        i.introducer.name,
        i.target.name ?? fallbackTarget,
      ].filter((h): h is string => !!h),
      note: i.reasons[0] ?? i.scoreLabel,
    })),
  };
}

// ---- the usage ledger ------------------------------------------------------------------------------------------

/** Usage rows over PostgREST (orbit_usage_add, service role only; supabase/migrations/20261113_orbit_claude_usage.sql). */
export function postgrestUsage(url: string, serviceKey: string, doFetch: typeof fetch = fetch): UsageSink {
  return async (row) => {
    const r = await doFetch(`${url}/rest/v1/rpc/orbit_usage_add`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      },
      body: JSON.stringify({
        p_provider: row.provider,
        p_operation: row.operation,
        p_units: row.units,
        p_cost_usd: row.costUsd,
        p_account_id: row.accountId,
      }),
    });
    if (!r.ok) throw new Error(`usage store ${r.status}`);
  };
}

// ---- the shared counter store ------------------------------------------------------------------------------

/**
 * The request counters over PostgREST with the service role key: the same orbit_proxy_take function orbit-claude
 * uses (supabase/migrations/20261012_orbit_claude_proxy.sql), with keys prefixed `connectors:`.
 */
export function postgrestTake(
  url: string,
  serviceKey: string,
  doFetch: typeof fetch = fetch,
  clock: () => number = Date.now,
): Take {
  const headers = {
    'content-type': 'application/json',
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
  };
  const take: Take = async (bs) => {
    const r = await doFetch(`${url}/rest/v1/rpc/orbit_proxy_take`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        p_buckets: bs.map((b) => b.key),
        p_limits: bs.map((b) => b.limit),
        p_expires: bs.map((b) => b.expires),
      }),
    });
    if (!r.ok) throw new Error(`counter store ${r.status}`);
    const rows = (await r.json()) as { allowed: boolean; over_bucket: string | null }[];
    const row = rows[0];
    if (!row) throw new Error('counter store returned nothing');
    return { allowed: row.allowed, over: row.over_bucket ?? undefined };
  };
  // the counters table itself, read with the same key: a count that has expired is a count of nothing
  take.peek = async (keys) => {
    if (!keys.length) return [];
    const list = keys.map((k) => `"${k.replace(/["\\]/g, '')}"`).join(',');
    const r = await doFetch(
      `${url}/rest/v1/orbit_proxy_counters?select=bucket,count,expires_at&bucket=in.(${encodeURIComponent(list)})`,
      { headers },
    );
    if (!r.ok) throw new Error(`counter store ${r.status}`);
    const rows = (await r.json()) as { bucket: string; count: number; expires_at: string }[];
    const now = clock();
    const live = new Map(
      rows.filter((x) => Date.parse(x.expires_at) >= now).map((x) => [x.bucket, Number(x.count) || 0]),
    );
    return keys.map((k) => live.get(k) ?? 0);
  };
  return take;
}
