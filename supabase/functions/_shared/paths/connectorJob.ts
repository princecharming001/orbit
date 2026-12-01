/**
 * connectors.build: the warm-connector pool (paths/connectors.ts) built without scoring. For some people (a label the
 * student gave) or for everyone a page a job, when the pool was never built under the current rule or the student's
 * own jobs changed (score.user checks both nightly; /paths/find checks the first). The full build stamps
 * users.settings.connectors_rule with the rule's version and connectors_built_at with its time.
 */
import { CONNECTOR_RULE_VERSION } from '@orbit/core/graph/connectors';
import type { Db } from '../db.ts';
import { loadHistories } from '../ingest/score.ts';
import type { Queue } from '../queue.ts';
import { NO_SOURCES, type SourcesInUse } from '../sources/states.ts';
import { connectorRows, pitcherIds, writeConnectors } from './connectors.ts';

/** The users.settings key holding the rule version the whole pool was last built under. */
export const POOL_STAMP = 'connectors_rule';
/** People per connectors.build job: the histories are the work, with no scoring after them. */
export const CONNECTOR_PAGE = 250;

/**
 * Build the entries of some people (or everyone, for a small network) without scoring them: their histories, the
 * student's jobs and the pitcher flag, then core's rule. Returns how many people were looked at, are in the pool and
 * changed.
 */
export async function buildConnectors(
  db: Db,
  userId: string,
  now: Date,
  opts: { personIds?: string[]; sources?: SourcesInUse } = {},
): Promise<{ looked: number; pool: number; changed: number }> {
  // the neighbours' scores are not read: the rule never looks at them
  const { people, histories, stints, studentJobs } = await loadHistories(
    db,
    userId,
    now,
    opts.personIds,
    opts.sources ?? NO_SOURCES,
    false,
  );
  const pitchers = await pitcherIds(
    db,
    userId,
    people.map((p) => p.id),
  );
  const rows = connectorRows(people, histories, stints, studentJobs, pitchers, now);
  const changed = await writeConnectors(db, userId, rows);
  return { looked: rows.length, pool: rows.filter((r) => r.reason).length, changed };
}

/** Whether the user's whole pool was built under the current rule. */
export async function poolBuilt(db: Db, userId: string): Promise<boolean> {
  const [u] = await db.sql<{ v: string | null }>`
    select settings ->> ${POOL_STAMP} as v from orbit.users where id = ${userId}::uuid`;
  return Number(u?.v) === CONNECTOR_RULE_VERSION;
}

/**
 * The whole pool is built: under which rule, and when (by the database's clock, which the affiliations' updated_at is
 * on: the student's jobs changing after it means build again).
 */
export async function markPoolBuilt(db: Db, userId: string): Promise<void> {
  await db.sql`
    update orbit.users
       set settings = settings || jsonb_build_object(${POOL_STAMP}::text, ${CONNECTOR_RULE_VERSION}::int,
                                                     'connectors_built_at', now()::text)
     where id = ${userId}::uuid`;
}

/**
 * Whether the student's own jobs changed since the pool was last built in full: everyone's coworker test then reads
 * differently, which a person's own delta never notices.
 */
export async function studentJobsChanged(db: Db, userId: string): Promise<boolean> {
  const [r] = await db.sql<{ changed: boolean | null }>`
    select exists (
      select 1 from orbit.affiliations a join orbit.people p on p.id = a.person_id and p.is_self
       where a.user_id = ${userId}::uuid and a.kind = 'employment'
         and a.updated_at > coalesce((select (settings ->> 'connectors_built_at')::timestamptz
                                        from orbit.users where id = ${userId}::uuid), '-infinity'::timestamptz)
    ) as changed`;
  return r?.changed === true;
}

/** Queue the full build (once an hour at most). */
export async function queueFullBuild(queue: Queue, userId: string, now: Date, why: string): Promise<void> {
  await queue.enqueue({
    kind: 'connectors.build',
    userId,
    payload: { full: true, why },
    dedupeKey: `connectors.build:${userId}:full:${now.toISOString().slice(0, 13)}`,
  });
}

/**
 * One connectors.build job. With `personIds`, those people (the first CONNECTOR_PAGE; the rest as the next job). With
 * `full` and no ids, everyone, listed once and built a page a job; the job that builds the last page stamps the user.
 */
export async function runConnectorBuild(
  db: Db,
  queue: Queue,
  userId: string,
  payload: Record<string, unknown>,
  now: Date,
  sources: SourcesInUse,
): Promise<void> {
  const full = payload.full === true;
  let ids = Array.isArray(payload.personIds)
    ? payload.personIds.filter((x): x is string => typeof x === 'string')
    : undefined;
  if (!ids && full)
    ids = (
      await db.sql<{ id: string }>`
        select id from orbit.people
         where user_id = ${userId}::uuid and deleted_at is null and merged_into is null and not is_self
         order by id`
    ).map((r) => r.id);
  if (!ids) return;
  const [page, rest] = [ids.slice(0, CONNECTOR_PAGE), ids.slice(CONNECTOR_PAGE)];
  if (page.length) await buildConnectors(db, userId, now, { personIds: page, sources });
  if (rest.length) {
    await queue.enqueue({
      kind: 'connectors.build',
      userId,
      payload: { personIds: rest, ...(full ? { full: true } : {}) },
      dedupeKey: `connectors.build:${userId}:${rest[0]}:${rest.length}:${now.toISOString().slice(0, 13)}`,
    });
    return;
  }
  if (full) await markPoolBuilt(db, userId);
}
