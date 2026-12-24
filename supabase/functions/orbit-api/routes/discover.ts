/**
 * Discover's Refresh in account mode:
 *
 *   POST /discover/refresh {queries, exclude?, want?} → DiscoverRefreshResponse
 *
 * A fresh batch of new people for the student, never anyone they were shown in the last 14 days, anyone the browser
 * names in `exclude` (shown, moved out by a Refresh, turned down or acted on there), or anyone already in Orbit (their
 * network and their pipeline). People come from two places, in order:
 *
 * 1. The pool: people an earlier search found and saved here but nobody was shown yet (a search page holds ten, a
 *    Refresh shows a few), so a second Refresh, or the student's other device, gets them without searching again.
 * 2. LinkedIn: the searches the browser built from the student's goals (core discoverQueries: their target companies,
 *    roles, school and places), one page each, in the order given, through the student's own LinkedIn account on the
 *    server (the same Unipile people search as /linkedin/search). Second and third degree only: people they know are
 *    their network, which the browser ranks itself.
 *
 * Everyone a search finds is saved as an orbit.recommendations row (source 'discover', no person yet: the student's
 * own action on a card makes them a person), so what was found stays in production whatever the browser does next.
 *
 * Limits, never exceeded: DISCOVER_SEARCHES_PER_DAY searches a day for Discover, inside the LINKEDIN_SEARCHES_PER_DAY
 * every typed search shares (both counted in the audit log over the last 24 hours), and at most
 * MAX_SEARCHES_PER_REFRESH per call. A search is not a look at one person, so the swarm limit (linkedinTargets.ts) has
 * nothing to ask; no profile is read here.
 */

import { unnamedProfile } from '../../../../packages/core/src/recommend/quality.ts';
import { started } from '../../_shared/behind.ts';
import { badRequest, json } from '../../_shared/http.ts';
import { linkedInSlugOf } from '../../_shared/providers/unipileResearch.ts';
import { createUnipileSync, type UnipileFound } from '../../_shared/providers/unipileSync.ts';
import type { Ctx, Route } from '../api.ts';
import { body } from './body.ts';
import { LINKEDIN_SEARCHES_PER_DAY } from './integrations.ts';

/** Discover's LinkedIn searches a day per student (the browser holds the same number, DISCOVER_SEARCHES_PER_DAY). */
export const DISCOVER_SEARCHES_PER_DAY = 15;
/** One Refresh runs at most this many searches. */
export const MAX_SEARCHES_PER_REFRESH = 4;
/**
 * People one refresh takes from one search at most, so what goes back is a mix (several companies, several roles)
 * and never one search's whole answer. The rest of a search's people stay in the pool for the next refresh; when the
 * mix comes up short and nothing else can be searched, the pool's others fill it.
 */
export const PER_QUERY_PER_REFRESH = 3;

/**
 * What a search's people count under for the mix: its company when it searched one (two searches at Stripe are one
 * company on the page), else the search itself. A pool row kept before this remembers only its search's key, which
 * the browser writes as `title=…&company=…&school=…`.
 */
export function mixGroup(queryKey: string, company?: string): string {
  const co = (company ?? /(?:^|&)company=([^&]*)/.exec(queryKey)?.[1] ?? '').toLowerCase().trim();
  return co ? `company:${co}` : `query:${queryKey}`;
}
/** Someone shown is not shown again for this long. */
export const SHOWN_FOR_DAYS = 14;
/** People found but not shown wait in the pool this long; after that a search finds them again if they still fit. */
export const POOL_DAYS = 30;
/** The audit log's mark on a Discover search (its action is the one every LinkedIn people search counts under). */
export const DISCOVER_SEARCH_TABLE = 'discover';

export interface DiscoverQueryIn {
  key: string;
  keywords?: string;
  title?: string;
  company?: string;
  school?: string;
  location?: string;
  why?: string;
  cursor?: string;
}

export interface DiscoverFoundOut extends UnipileFound {
  /** the search that found them, and what it was for ("Cornell alumni at Stripe") */
  queryKey: string;
  why?: string;
}

export type DiscoverRefreshResponse =
  | {
      ok: true;
      people: DiscoverFoundOut[];
      /** LinkedIn searches this call ran (the browser counts them against its own day too) */
      searches: number;
      /** where each search that ran stopped: its next page, or done when it has no more */
      progress: Record<string, { cursor?: string; done: boolean }>;
      /** Discover's searches left today */
      left: number;
      /** why no more searches ran when fewer people came than were asked for */
      stopped?: 'budget' | 'limit' | 'not_connected' | 'unconfigured' | 'error';
    }
  | { ok: false; reason: 'not_connected' | 'unconfigured' | 'budget' | 'limit' | 'error' };

const clean = (v: unknown, max = 120): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/\s+/g, ' ').trim().slice(0, max);
  return s || undefined;
};

/** The searches as sent: at most 8, each a stable key and at least one thing to look for. */
export function queriesOf(v: unknown): DiscoverQueryIn[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 8) throw badRequest('queries must be a list of at most 8');
  const out: DiscoverQueryIn[] = [];
  for (const x of v) {
    const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const key = clean(o.key, 400);
    if (!key) throw badRequest('each query needs a key');
    const q: DiscoverQueryIn = {
      key,
      keywords: clean(o.keywords),
      title: clean(o.title),
      company: clean(o.company),
      school: clean(o.school),
      location: clean(o.location),
      why: clean(o.why, 200),
      cursor: clean(o.cursor, 2000),
    };
    if (!q.keywords && !q.title && !q.company && !q.school && !q.location)
      throw badRequest('each query needs something to look for');
    out.push(q);
  }
  return out;
}

/** LinkedIn member ids the browser already has: at most 2,000 short ids. */
export function excludeOf(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 2000 || !v.every((x) => typeof x === 'string' && x.length <= 120))
    throw badRequest('exclude must be a list of at most 2000 ids');
  return v as string[];
}

type PoolRow = {
  id: string;
  external_id: string;
  candidate: Record<string, unknown>;
};

/** A pool row as the browser takes it. */
function foundOf(r: PoolRow): DiscoverFoundOut {
  const c = r.candidate;
  const str = (k: string) => (typeof c[k] === 'string' && c[k] ? (c[k] as string) : undefined);
  const num = (k: string) => (typeof c[k] === 'number' ? (c[k] as number) : undefined);
  return {
    memberId: r.external_id,
    name: str('name') ?? '',
    headline: str('headline'),
    location: str('location'),
    profileUrl: str('linkedinUrl'),
    pictureUrl: str('pictureUrl'),
    distance: num('distance'),
    mutualCount: num('mutualCount'),
    queryKey: str('queryKey') ?? '',
    why: str('why'),
  };
}

async function refresh(ctx: Ctx): Promise<Response> {
  const b = await body(ctx, true);
  const queries = queriesOf(b.queries);
  const exclude = new Set(excludeOf(b.exclude));
  const want = typeof b.want === 'number' && b.want >= 1 ? Math.min(30, Math.floor(b.want)) : 12;
  const userId = ctx.userId!;
  const db = ctx.db;
  const now = ctx.now();
  const shownBefore = new Date(now.getTime() - SHOWN_FOR_DAYS * 86_400_000);
  const dayAgo = new Date(now.getTime() - 86_400_000);

  // everyone the student has (their network, the pipeline, anyone saved), by LinkedIn member id and profile slug
  const knownOf = async (members: string[], slugs: string[]) => {
    if (!members.length && !slugs.length) return new Set<string>();
    const rows = await db.sql<{ m: string | null; s: string | null }>`
      select linkedin_member_id as m, lower(linkedin_slug) as s from orbit.people
       where user_id = ${userId}::uuid and deleted_at is null
         and (linkedin_member_id = any(${members}::text[]) or lower(linkedin_slug) = any(${slugs}::text[]))`;
    const out = new Set<string>();
    for (const r of rows) {
      if (r.m) out.add(`m:${r.m}`);
      if (r.s) out.add(`s:${r.s}`);
    }
    return out;
  };
  const isKnown = (known: Set<string>, memberId: string, url?: string) => {
    const slug = linkedInSlugOf(url);
    return known.has(`m:${memberId}`) || (!!slug && known.has(`s:${slug}`));
  };

  // what a LinkedIn search will need, asked for beside the pool
  const allowance = started(
    db.sql<{ total: number; discover: number }>`
      select count(*)::int as total,
             count(*) filter (where target_table = ${DISCOVER_SEARCH_TABLE})::int as discover
        from orbit.audit_log
       where user_id = ${userId}::uuid and action = 'linkedin.search' and created_at > ${dayAgo}::timestamptz`,
  );
  const account = started(
    db.sql<{ status: string; external_account_id: string | null }>`
      select status, external_account_id from orbit.integration_accounts
       where user_id = ${userId}::uuid and provider = 'linkedin'`,
  );

  // 1. the pool: found before, not shown in the last two weeks
  const pool = await db.sql<PoolRow>`
    select id, external_id, candidate from orbit.recommendations
     where user_id = ${userId}::uuid and source = 'discover' and status = 'new' and person_id is null
       and external_id is not null
       and created_at > ${new Date(now.getTime() - POOL_DAYS * 86_400_000)}::timestamptz
       and (candidate->>'shownAt' is null or (candidate->>'shownAt')::timestamptz < ${shownBefore}::timestamptz)
     order by created_at, rank desc, id
     limit 300`;
  const poolKnown = await knownOf(
    pool.map((r) => r.external_id),
    pool
      .map((r) => linkedInSlugOf(r.candidate.linkedinUrl as string | undefined))
      .filter((s): s is string => !!s),
  );
  const picked: PoolRow[] = [];
  const taken = new Set<string>();
  // how many of the picked came from each company or search (a pool row remembers its search in candidate.queryKey
  // and, since this was added, its search's company)
  const perQuery = new Map<string, number>();
  const queryOf = (r: PoolRow) =>
    mixGroup(
      typeof r.candidate.queryKey === 'string' ? r.candidate.queryKey : '',
      typeof r.candidate.queryCompany === 'string' ? r.candidate.queryCompany : undefined,
    );
  const room = (key: string) => (perQuery.get(key) ?? 0) < PER_QUERY_PER_REFRESH;
  const take = (r: PoolRow, key: string) => {
    taken.add(r.external_id);
    perQuery.set(key, (perQuery.get(key) ?? 0) + 1);
    picked.push(r);
  };
  // the pool's people who may go back, and the ones left waiting because their search already gave its share
  const waiting: PoolRow[] = [];
  for (const r of pool) {
    if (exclude.has(r.external_id) || taken.has(r.external_id)) continue;
    if (isKnown(poolKnown, r.external_id, r.candidate.linkedinUrl as string | undefined)) continue;
    const key = queryOf(r);
    if (picked.length < want && room(key)) take(r, key);
    else waiting.push(r);
  }

  // 2. LinkedIn, for the rest
  let searches = 0;
  let stopped: Extract<DiscoverRefreshResponse, { ok: true }>['stopped'];
  const progress: Record<string, { cursor?: string; done: boolean }> = {};
  const [counts] = await allowance;
  let all = counts?.total ?? 0;
  let mine = counts?.discover ?? 0;
  if (picked.length < want && queries.length) {
    const [a] = await account;
    const unipile = createUnipileSync({
      fetch: ctx.fetch,
      apiKey: ctx.env.unipileKey,
      baseUrl: ctx.env.unipileBase,
    });
    if (!a?.external_account_id || a.status !== 'active') stopped = 'not_connected';
    else if (!unipile.configured) stopped = 'unconfigured';
    else {
      const batchId = crypto.randomUUID();
      const accountId = a.external_account_id;
      const left = [...queries];
      while (left.length && picked.length < want && searches < MAX_SEARCHES_PER_REFRESH && !stopped) {
        // the searches this refresh cannot do without (each gives PER_QUERY_PER_REFRESH people at most) run together,
        // one per company, so no more is spent than one after another would have
        const wave: DiscoverQueryIn[] = [];
        const needed = Math.min(
          Math.ceil((want - picked.length) / PER_QUERY_PER_REFRESH),
          MAX_SEARCHES_PER_REFRESH - searches,
        );
        const groups = new Set<string>();
        for (const q of [...left]) {
          if (wave.length >= needed) break;
          const group = mixGroup(q.key, q.company);
          // this company already gave its share: another search there adds nobody to the mix, so it is not spent
          if (!room(group)) {
            left.splice(left.indexOf(q), 1);
            continue;
          }
          if (groups.has(group)) continue;
          if (mine + wave.length >= DISCOVER_SEARCHES_PER_DAY) stopped = 'budget';
          else if (all + wave.length >= LINKEDIN_SEARCHES_PER_DAY) stopped = 'limit';
          if (stopped) break;
          groups.add(group);
          wave.push(q);
          left.splice(left.indexOf(q), 1);
        }
        if (!wave.length) break;
        // counted before they are made: a search that fails still went to LinkedIn
        await db.sql`
          insert into orbit.audit_log (user_id, actor, action, target_table, created_at)
          select ${userId}::uuid, 'user', 'linkedin.search', ${DISCOVER_SEARCH_TABLE}, ${now}::timestamptz
            from generate_series(1, ${wave.length}::int)`;
        all += wave.length;
        mine += wave.length;
        searches += wave.length;
        const answers = await Promise.all(
          wave.map((q) =>
            unipile.searchPeople(
              accountId,
              // a place has no LinkedIn field without an id lookup: it is searched as words
              [q.keywords, q.location].filter(Boolean).join(' '),
              {
                limit: 10,
                cursor: q.cursor,
                company: q.company,
                title: q.title,
                school: q.school,
                distance: [2, 3],
              },
            ),
          ),
        );
        const seen: { q: DiscoverQueryIn; p: UnipileFound; i: number }[] = [];
        for (const [n, r] of answers.entries()) {
          const q = wave[n]!;
          if (!r.ok) {
            stopped = r.status === 429 ? 'limit' : (stopped ?? 'error');
            continue;
          }
          const people = r.value.people;
          progress[q.key] = {
            ...(r.value.cursor ? { cursor: r.value.cursor } : {}),
            done: !r.value.cursor || !people.length,
          };
          for (const [i, p] of people.entries()) seen.push({ q, p, i });
        }
        if (!seen.length) continue;
        // found before (in the pool, shown lately, or acted on): one row per person
        const [known, before] = await Promise.all([
          knownOf(
            seen.map((x) => x.p.memberId),
            seen.map((x) => linkedInSlugOf(x.p.profileUrl)).filter((x): x is string => !!x),
          ),
          db.sql<{ external_id: string }>`
            select external_id from orbit.recommendations
             where user_id = ${userId}::uuid and source = 'discover'
               and external_id = any(${seen.map((x) => x.p.memberId)}::text[])`,
        ]);
        const had = new Set(before.map((x) => x.external_id));
        const fresh: {
          external_id: string;
          candidate: Record<string, unknown>;
          rank: number;
          why: string[];
        }[] = [];
        for (const { q, p, i } of seen) {
          if (had.has(p.memberId) || taken.has(p.memberId) || exclude.has(p.memberId)) continue;
          if (isKnown(known, p.memberId, p.profileUrl)) continue;
          // LinkedIn Member and other unnamed profiles: nothing to write to, and the address does not open
          if (unnamedProfile(p.name)) continue;
          had.add(p.memberId);
          fresh.push({
            external_id: p.memberId,
            rank: 1 - i / 100,
            why: q.why ? [q.why] : [],
            candidate: {
              name: p.name,
              memberId: p.memberId,
              ...(p.headline ? { headline: p.headline } : {}),
              ...(p.location ? { location: p.location } : {}),
              ...(p.profileUrl ? { linkedinUrl: p.profileUrl } : {}),
              ...(p.pictureUrl ? { pictureUrl: p.pictureUrl } : {}),
              ...(p.distance !== undefined ? { distance: p.distance } : {}),
              ...(p.mutualCount !== undefined ? { mutualCount: p.mutualCount } : {}),
              queryKey: q.key,
              ...(q.company ? { queryCompany: q.company } : {}),
              ...(q.why ? { why: q.why } : {}),
            },
          });
        }
        if (!fresh.length) continue;
        const kept = await db.sql<{ id: string; external_id: string }>`
          insert into orbit.recommendations (user_id, candidate, source, external_id, rank, reasons, status, batch_id,
                                             created_at, updated_at)
          select ${userId}::uuid, x.candidate, 'discover', x.external_id, x.rank, x.why, 'new', ${batchId}::uuid,
                 ${now}::timestamptz, ${now}::timestamptz
            from jsonb_to_recordset(${JSON.stringify(fresh)}::jsonb)
                   as x(external_id text, candidate jsonb, rank real, why text[])
          returning id, external_id`;
        const idOf = new Map(kept.map((k) => [k.external_id, k.id]));
        for (const x of fresh) {
          const found = { id: idOf.get(x.external_id)!, external_id: x.external_id, candidate: x.candidate };
          const group = queryOf(found);
          if (picked.length < want && room(group)) take(found, group);
          else waiting.push(found);
        }
      }
    }
  }
  // still short of a mix (few searches left to run, or one company is all there is): the pool's others fill it
  for (const r of waiting) {
    if (picked.length >= want) break;
    if (taken.has(r.external_id)) continue;
    take(r, queryOf(r));
  }

  // nobody, and no search could run: say why
  if (!picked.length && !searches && stopped)
    return json(200, { ok: false, reason: stopped } satisfies DiscoverRefreshResponse);

  // what goes back is shown: not again for two weeks
  if (picked.length)
    await db.sql`
      update orbit.recommendations
         set candidate = candidate || jsonb_build_object('shownAt', ${now.toISOString()}::text), updated_at = now()
       where user_id = ${userId}::uuid and id = any(${picked.map((p) => p.id)}::uuid[])`;
  return json(200, {
    ok: true,
    people: picked.map(foundOf),
    searches,
    progress,
    left: Math.max(0, DISCOVER_SEARCHES_PER_DAY - mine),
    ...(stopped ? { stopped } : {}),
  } satisfies DiscoverRefreshResponse);
}

export const discoverRoutes: Record<string, Route> = {
  '/discover/refresh': { method: 'POST', auth: true, run: refresh },
};
