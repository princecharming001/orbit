/**
 * School census: the student's 1st-degree LinkedIn connections, searched one school at a time (LinkedIn's own school
 * filter), so the people who went there get that school without a profile read each. A profile read names one
 * person's schools; one search page names ten people at a school. The schools are the school groups' (UC Berkeley,
 * Stanford) and the student's own.
 *
 * It runs inside search_census and spends the same ledger share (CENSUS_SHARE of the day's searches), before the main
 * sweep, until each school's pass is done; a finished pass is walked again after PASS_AGAIN_DAYS. LinkedIn stops a
 * search at 1,000 people, which is more than a student's connections at one school.
 *
 * What it writes: people.school where Orbit had none (a school the student typed, or one a profile read found, is
 * kept) and is_alumni when it is the student's own school. Nobody outside Orbit's own people is stored.
 */

import { sameSchool } from '@orbit/core/text/school';
import { SCHOOL_GROUPS, schoolGroupFor } from '@orbit/core/text/schoolGroups';
import type { Db } from '../db.ts';
import {
  CENSUS_JOB_MS,
  type CensusDeps,
  censusPeople,
  LINKEDIN_TIMEOUT_MS,
  PASS_AGAIN_DAYS,
  spendCensus,
  timedOut,
} from './census.ts';

/** How each school group's school is searched on LinkedIn. */
const GROUP_QUERIES: Record<string, string> = {
  berkeley: 'University of California, Berkeley',
  stanford: 'Stanford University',
};

/** How long a school LinkedIn has no id for is not asked about again. */
const ID_RETRY_DAYS = 30;

export interface SchoolCensusStep {
  pages: number;
  seen: number;
  matched: number;
  /** every school's pass is done and fresh: the main sweep may have the share */
  allDone: boolean;
  stopped?: 'ledger' | 'time' | 'refused' | 'timeout';
}

/** The schools to walk for a student: the groups' and their own, once each. */
export function censusSchools(own: string | null | undefined): string[] {
  const out = SCHOOL_GROUPS.filter((g) => !g.open).map((g) => GROUP_QUERIES[g.slug] ?? g.name);
  const mine = own?.trim();
  if (mine && !out.some((s) => sameSchool(s, mine) || schoolGroupFor(mine)?.slug === schoolGroupFor(s)?.slug))
    out.push(mine);
  return out;
}

/** The best of LinkedIn's matches for a school name: one that names the same school, else none. */
export function bestSchool(
  query: string,
  items: { id: string; name: string }[],
): { id: string; name: string } | undefined {
  const group = schoolGroupFor(query)?.slug;
  return (
    items.find((x) => sameSchool(x.name, query)) ??
    (group ? items.find((x) => schoolGroupFor(x.name)?.slug === group) : undefined)
  );
}

async function schoolId(
  db: Db,
  deps: CensusDeps,
  accountId: string,
  query: string,
  now: Date,
): Promise<{ id: string; name: string } | null | 'ledger' | 'refused'> {
  const key = query.toLowerCase();
  const [kept] = await db.sql<{ li_id: string | null; name: string | null; fresh: boolean }>`
    select li_id, name, fetched_at > ${now.toISOString()}::timestamptz - make_interval(days => ${ID_RETRY_DAYS}) as fresh
      from orbit.linkedin_ids where kind = 'SCHOOL' and query = ${key}`;
  if (kept?.li_id) return { id: kept.li_id, name: kept.name ?? query };
  if (kept && kept.fresh) return null;
  if (!(await spendCensus(db, accountId, now))) return 'ledger';
  const base = deps.baseUrl.replace(/\/+$/, '');
  const q = new URLSearchParams({
    account_id: accountId,
    type: 'SCHOOL',
    keywords: query.slice(0, 80),
    limit: '5',
  });
  const res = await deps.fetch(`${base}/api/v1/linkedin/search/parameters?${q}`, {
    headers: { 'X-API-KEY': deps.apiKey, accept: 'application/json' },
    signal: AbortSignal.timeout(LINKEDIN_TIMEOUT_MS),
  });
  if (res.status >= 400 && res.status < 500) return 'refused';
  if (!res.ok) throw new Error(`unipile ${res.status}`);
  const body = (await res.json()) as { items?: { id?: unknown; title?: unknown; name?: unknown }[] };
  const items = (body.items ?? [])
    .filter((x) => x.id != null && typeof (x.title ?? x.name) === 'string')
    .map((x) => ({ id: String(x.id), name: String(x.title ?? x.name) }));
  const best = bestSchool(query, items);
  await db.sql`
    insert into orbit.linkedin_ids (kind, query, li_id, name, fetched_at)
    values ('SCHOOL', ${key}, ${best?.id ?? null}, ${best?.name ?? null}, ${now.toISOString()}::timestamptz)
    on conflict (kind, query) do update set li_id = excluded.li_id, name = excluded.name, fetched_at = excluded.fetched_at`;
  return best ?? null;
}

/** Files one page: the school on the people Orbit has who had none. Returns how many it knew. */
export async function fileSchoolPage(
  db: Db,
  userId: string,
  memberIds: string[],
  school: string,
  alum: boolean,
): Promise<number> {
  if (!memberIds.length) return 0;
  const known = await db.sql<{ id: string }>`
    select p.id from orbit.people p
     where p.user_id = ${userId}::uuid and p.deleted_at is null and p.merged_into is null
       and p.linkedin_member_id = any(${memberIds}::text[])
    union
    select i.person_id as id from orbit.person_identities i
      join orbit.people p on p.id = i.person_id and p.deleted_at is null and p.merged_into is null
     where i.user_id = ${userId}::uuid and i.kind = 'linkedin_member' and i.value_norm = any(${memberIds}::text[])`;
  const ids = [...new Set(known.map((k) => k.id))];
  if (!ids.length) return 0;
  await db.sql`
    update orbit.people set school = case when school is null or school = '' then ${school} else school end,
           is_alumni = case when ${alum} then true else is_alumni end, updated_at = now()
     where user_id = ${userId}::uuid and id = any(${ids}::uuid[])
       and (school is null or school = '' or (${alum} and is_alumni is not true))`;
  return ids.length;
}

type Row = {
  school: string;
  cursor: string | null;
  seen: number;
  matched: number;
  pass_done_at: string | null;
};

/** One job's worth: each school's pass in turn, until the share, the time or the passes run out. */
export async function runSchoolCensusStep(
  db: Db,
  deps: CensusDeps,
  userId: string,
  accountId: string,
  now: Date,
  started = deps.clock(),
): Promise<SchoolCensusStep> {
  const [me] = await db.sql<{
    school: string | null;
  }>`select school from orbit.users where id = ${userId}::uuid`;
  const rows = await db.sql<Row>`
    select school, cursor, seen, matched, pass_done_at::text from orbit.search_census_schools
     where user_id = ${userId}::uuid`;
  const byName = new Map(rows.map((r) => [r.school, r]));
  const step: SchoolCensusStep = { pages: 0, seen: 0, matched: 0, allDone: true };
  const base = deps.baseUrl.replace(/\/+$/, '');
  const schools = censusSchools(me?.school);
  // every pass has a row before it starts: orbit.enqueue_search_census reads from them that there is work left
  for (const school of schools)
    if (!byName.has(school))
      await db.sql`
        insert into orbit.search_census_schools (user_id, school) values (${userId}::uuid, ${school})
        on conflict (user_id, school) do nothing`;
  for (const query of schools) {
    const row = byName.get(query);
    if (
      row?.pass_done_at &&
      !row.cursor &&
      now.getTime() - Date.parse(row.pass_done_at) < PASS_AGAIN_DAYS * 86_400_000
    )
      continue;
    step.allDone = false;
    if (step.stopped) break;
    const id = await schoolId(db, deps, accountId, query, now);
    if (id === 'ledger' || id === 'refused') {
      step.stopped = id;
      break;
    }
    const group = schoolGroupFor(query)?.slug;
    const alum = sameSchool(query, me?.school) || (!!group && schoolGroupFor(me?.school)?.slug === group);
    const resuming = !!row?.cursor;
    let cursor: string | null = resuming ? row!.cursor : null;
    let seen = resuming ? row!.seen : 0;
    let matched = resuming ? row!.matched : 0;
    let done = false;
    let lastError: string | null = null;
    if (!id) {
      // LinkedIn has no id for it: the pass is done (nothing to search), tried again in a month
      done = true;
      lastError = 'no_school_id';
    }
    while (!done) {
      if (deps.clock() - started > CENSUS_JOB_MS) {
        step.stopped = 'time';
        break;
      }
      if (!(await spendCensus(db, accountId, now))) {
        step.stopped = 'ledger';
        break;
      }
      if (step.pages > 0) await deps.sleep(1500 + Math.floor(deps.random() * 2500));
      const q = new URLSearchParams({ account_id: accountId, limit: '10' });
      if (cursor) q.set('cursor', cursor);
      let body: { items?: unknown; cursor?: string | null };
      try {
        const res = await deps.fetch(`${base}/api/v1/linkedin/search?${q}`, {
          method: 'POST',
          headers: {
            'X-API-KEY': deps.apiKey,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify({
            api: 'classic',
            category: 'people',
            network_distance: [1],
            school: [id!.id],
          }),
          signal: AbortSignal.timeout(LINKEDIN_TIMEOUT_MS),
        });
        if (res.status >= 400 && res.status < 500) {
          lastError = `refused ${res.status}`;
          step.stopped = 'refused';
          break;
        }
        if (!res.ok) throw new Error(`unipile ${res.status}`);
        body = (await res.json()) as { items?: unknown; cursor?: string | null };
      } catch (e) {
        if (!timedOut(e)) throw e;
        lastError = 'timeout';
        step.stopped = 'timeout';
        break;
      }
      const people = censusPeople(body.items);
      const knew = await fileSchoolPage(
        db,
        userId,
        people.map((p) => p.memberId),
        id!.name,
        alum,
      );
      step.pages++;
      step.seen += people.length;
      step.matched += knew;
      seen += people.length;
      matched += knew;
      cursor = typeof body.cursor === 'string' && body.cursor ? body.cursor : null;
      if (!cursor || !people.length) {
        cursor = null;
        done = true;
      }
    }
    await db.sql`
      insert into orbit.search_census_schools (user_id, school, li_id, cursor, seen, matched, pass_started_at,
        pass_done_at, last_error, updated_at)
      values (${userId}::uuid, ${query}, ${id ? id.id : null}, ${cursor}, ${seen}, ${matched},
              ${resuming ? null : now.toISOString()}::timestamptz,
              ${done ? now.toISOString() : (row?.pass_done_at ?? null)}::timestamptz, ${lastError}, now())
      on conflict (user_id, school) do update set li_id = excluded.li_id, cursor = excluded.cursor,
        seen = excluded.seen, matched = excluded.matched,
        pass_started_at = coalesce(excluded.pass_started_at, search_census_schools.pass_started_at),
        pass_done_at = excluded.pass_done_at, last_error = excluded.last_error, updated_at = now()`;
  }
  return step;
}
