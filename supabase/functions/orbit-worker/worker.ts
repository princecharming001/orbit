/**
 * orbit-worker (§9.1): drains Orbit's pgmq queues, called every minute by pg_cron and at once by a job due now
 * (orbit.wake_worker, 20270116_orbit_speed_worker_wake.sql).
 *
 * For each queue in priority order it reads up to 10 messages (visibility 120 s; one at a time from the queue of the
 * CPU-heavy kinds, of which a tick runs one), runs each message's handler by `kind`, and starts again from the top
 * after every batch, until the queues are empty or the time budget (110 s by default) is spent. A message whose
 * dedupeKey ran successfully in the last 24 hours is dropped. Success deletes the message; failure hides it for
 * 30·2^(attempt−1) s (30 s, 1, 2, 4, 8 min); a sixth failed attempt archives it and copies it to orbit.dead_letters.
 * An attempt is a run that started (a row in orbit.job_runs), not a read: a message read and handed back unrun (no
 * time left, or the tick's heavy job already ran) has lost nothing. Kinds that later phases implement throw
 * NotImplemented, and a handler whose provider is not configured or connected throws JobSkipped: those messages are
 * dropped as `skipped`, never retried. A student's job is dropped as `skipped` (`not_member`) before it runs when the
 * student is not a member (_shared/membership.ts), unless its kind is in WITHOUT_MEMBERSHIP. Every run is a row in
 * orbit.job_runs.
 */

import { isUuid, timingSafeEqual } from '../_shared/crypto.ts';
import type { Db } from '../_shared/db.ts';
import { HttpError, json, type Logger, silentLogger, unconfigured } from '../_shared/http.ts';
import { isOwnerId } from '../_shared/membership.ts';
import { isPaidError } from '../_shared/paid.ts';
import {
  FAIR_QUEUES,
  KIND_QUEUE,
  knownQueues,
  QUEUES,
  type Queue,
  type QueueName,
  sqlQueue,
} from '../_shared/queue.ts';
import type { AgentConfig } from '../_shared/services.ts';
import { agentHandlers } from './handlers/agents.ts';
import { calendarHandlers } from './handlers/calendar.ts';
import { classifyHandlers } from './handlers/classify.ts';
import { contactsHandlers } from './handlers/contacts.ts';
import { costHandlers } from './handlers/cost.ts';
import { type HandlerDeps, JobSkipped } from './handlers/deps.ts';
import { friendHandlers } from './handlers/friends.ts';
import { gmailHandlers, markBackfillStopped } from './handlers/gmail.ts';
import { linkedinHandlers } from './handlers/linkedin.ts';
import { linkedinExtensionHandlers } from './handlers/linkedinExtension.ts';
import { photoHandlers } from './handlers/photos.ts';
import { rolesHandlers } from './handlers/roles.ts';
import { rolesTopupHandlers } from './handlers/rolesTopup.ts';
import { scoreHandlers } from './handlers/score.ts';
import { searchHandlers } from './handlers/search.ts';
import { socialHandlers } from './handlers/social.ts';
import { sourceHandlers } from './handlers/sources.ts';
import { unipileHandlers } from './handlers/unipile.ts';
import { xHandlers } from './handlers/x.ts';

export class NotImplemented extends Error {
  constructor(kind: string) {
    super(`${kind} is not implemented yet`);
    this.name = 'NotImplemented';
  }
}

export interface Job {
  queue: QueueName;
  msgId: number;
  readCt: number;
  kind: string;
  userId: string | null;
  payload: Record<string, unknown>;
  dedupeKey?: string;
}

export interface JobContext {
  db: Db;
  queue: Queue;
  now: () => Date;
}

export type JobHandler = (job: Job, ctx: JobContext) => Promise<void>;

/** Kinds with no handler yet; every planned kind is implemented, so the list is empty. */
export const PLACEHOLDER_KINDS: readonly string[] = [];

/**
 * The ingestion handlers take HandlerDeps; the agent handlers (research, sourcing, sending, cadence) take an
 * AgentConfig, which always carries `env`. Either can be passed alone, or the ingestion deps with `agents`.
 * classify.message takes both: the classifier runs on the ingestion deps, the reply it leads to on the AgentConfig.
 */
export function defaultHandlers(
  opts: (HandlerDeps & { agents?: AgentConfig }) | AgentConfig = {},
): Record<string, JobHandler> {
  const agents: AgentConfig | undefined = 'env' in opts ? opts : opts.agents;
  const deps: HandlerDeps =
    'env' in opts
      ? { fetch: opts.fetch, sleep: opts.sleep, random: opts.random, embed: opts.embed }
      : { ...opts, embed: opts.embed ?? opts.agents?.embed };
  // plan 43 §3.1: the owner's list reaches every handler, whichever way it was passed in
  deps.offered ??= agents?.env.extraSources ?? [];
  const handlers: Record<string, JobHandler> = {
    noop: async () => {},
    'health.snapshot': async (_job, ctx) => {
      await ctx.db.sql`select orbit.health_snapshot()`;
    },
    ...gmailHandlers(deps),
    ...calendarHandlers(deps),
    ...contactsHandlers(deps),
    ...linkedinHandlers(deps),
    ...linkedinExtensionHandlers(),
    ...scoreHandlers(deps),
    ...friendHandlers(deps),
    ...sourceHandlers(deps),
    ...searchHandlers(deps),
    ...costHandlers(deps.cost),
    ...unipileHandlers(deps),
    // photos for people saved from a search or the chat (sourcing/photos.ts)
    ...photoHandlers(deps),
    ...socialHandlers(deps),
    ...classifyHandlers(deps, agents),
    ...agentHandlers(agents),
    ...xHandlers(deps),
    // plan 44: the nightly top-up of one student's roles
    ...rolesTopupHandlers(agents),
    ...rolesHandlers(deps),
  };
  for (const kind of PLACEHOLDER_KINDS)
    handlers[kind] = async () => {
      throw new NotImplemented(kind);
    };
  return handlers;
}

export const VT_SEC = 120;
export const BATCH = 10;
export const MAX_READS = 5;
/**
 * A message whose runs started this many times never reached a clean finish: they keep dying with the isolate (a time
 * or memory limit), which skips the dead-letter path in runOne. It is set aside before it runs again. Runs are counted
 * from orbit.job_runs, never from pgmq's read_ct: a batch's unrun tail is handed back with read_ct already raised, and
 * counting those reads dead-lettered heavy jobs that had not run once (136 of them by 2026-11-24).
 */
export const MAX_READS_UNFINISHED = MAX_READS + 5;
export const DEFAULT_BUDGET_MS = 110_000;
/**
 * Kinds whose work is JavaScript CPU (tie scoring) rather than waiting on a provider. The isolate's CPU allowance is
 * shared by every job a tick runs, so a tick runs a few of these and only while it is fresh; the rest wait for the
 * next tick, a minute away, in a new isolate.
 */
export const HEAVY_KINDS: ReadonlySet<string> = new Set([
  'score.user',
  'score.ties',
  'score.page',
  'score.person',
  'sources.switch',
  'connectors.build',
]);
/**
 * One a tick (plan 34 A7): with three, score.page runs shared one isolate's 2 s CPU allowance and 38 of them died
 * with the isolate on 2026-11-08.
 */
export const HEAVY_PER_TICK = 1;
/**
 * The queues the heavy kinds are on (orbit_score). A tick reads these only as many at a time as it may run: read ten
 * at once, nine were handed straight back every tick.
 */
export const HEAVY_QUEUES: ReadonlySet<QueueName> = new Set(
  [...HEAVY_KINDS].map((k) => KIND_QUEUE[k]).filter((q): q is QueueName => !!q),
);
/**
 * Kinds of which one job runs a worker run, alone in its CPU budget: filing pages of connections is CPU, whether they
 * come from a connected LinkedIn or from the Chrome extension.
 */
export const ONCE_PER_TICK: ReadonlySet<string> = new Set(['sync.linkedin', 'sync.linkedin.extension']);
/** a heavy job is not started once the tick has already run this many jobs of any kind */
export const HEAVY_AFTER_JOBS = 6;
/** wall clock a kind needs to finish cleanly: it is not started with less than this left in the budget */
export const RESERVE_MS: Readonly<Record<string, number>> = {
  'sync.linkedin': 65_000,
  // 100 connections filed; no calls to wait for
  'sync.linkedin.extension': 60_000,
  'sync.gmail.backfill': 58_000,
  // up to 20 full thread reads at the pacer's 90 units a second (about 9 s), with room for Google's retries
  'sync.gmail.fill_bodies': 30_000,
  'score.user': 20_000,
  'score.page': 20_000,
  'score.ties': 20_000,
  'sources.switch': 20_000,
  'connectors.build': 20_000,
  'orgs.settle': 20_000,
  search_census: 58_000,
  search_reading: 58_000,
  company_facts_sync: 30_000,
  'logos.sweep': 50_000,
  'logos.user': 50_000,
  'claude.batch.poll': 40_000,
  // one LinkedIn read of up to 15 s and a copy of the picture into storage
  'people.photo': 30_000,
  // deep research: the investigator loop (up to 55 s) and the brief's writer (about 40 s)
  'enrich.dossier': 100_000,
  // plan 44: four close reads of five roles
  'roles.topup': 40_000,
  // plan 44: the roles tick works for up to 40 s (TICK_MS) and stops itself before
  'roles.tick': 50_000,
  // plan 46: a look is up to three searches (20 s each at worst) and a few model calls; a post is two calls
  'comments.look': 100_000,
  'comments.post': 45_000,
  // one LinkedIn action, or a look for a comment and then the comment: two calls of up to 20 s each. Never started
  // with less, so a like or a comment is not cut off between the request and its answer
  'warmup.step': 45_000,
};
export const DEFAULT_RESERVE_MS = 8_000;

/**
 * What a kind's dead letter leaves behind besides the row in orbit.dead_letters: a Gmail backfill marks its account
 * stopped, so readiness says so (and offers to try again) instead of "still finishing" forever.
 */
export const DEAD_LETTER_HOOKS: Readonly<
  Record<string, (db: Db, job: Pick<Job, 'userId' | 'payload'>, error: string, now: Date) => Promise<void>>
> = {
  'sync.gmail.backfill': markBackfillStopped,
};

export const backoffSec = (attempt: number) => 30 * 2 ** Math.max(0, attempt - 1);

/**
 * Plan 34 A6: a handler that threw after a paid call (Claude, Hunter, Exa) marks its error `paid: true`. Such a job
 * is run again at most this many times after a paid failure, then dead-lettered, so one answer is not bought five
 * times over.
 */
export const ATTEMPTS_AFTER_SPEND = 1;
/** the prefix a paid failure's error carries in orbit.job_runs, so later reads can count them */
export const PAID_ERROR_PREFIX = '[paid] ';
export { isPaidError };

export interface WorkerDeps {
  db: Db;
  queue?: Queue;
  handlers?: Record<string, JobHandler>;
  budgetMs?: number;
  /** wall clock in ms, for the budget (tests drive it) */
  clock?: () => number;
  now?: () => Date;
  log?: Logger;
  /** ORBIT_OWNER_ID: the owner is always a member, with or without a membership row */
  ownerId?: string;
  /**
   * Waits this many ms. When given, a tick that has emptied the queues looks again before it stops (LINGER_*): a job
   * queued a moment after it was called, or an email still in its undo window, runs now and not at the next minute.
   */
  sleep?: (ms: number) => Promise<void>;
  /** The lane's queues, in order: the run reads these and no other. Without it, every queue (QUEUES). */
  queues?: readonly QueueName[];
  /**
   * Plan 51, a run in the always-on worker. There is no isolate whose CPU allowance the jobs share, so the rules made
   * for one do not apply: heavy kinds and the LinkedIn sync follow each other in one run. Messages are read one at a
   * time, so the runs side by side in a lane share its jobs evenly and none waits behind a slow one in another
   * run's batch.
   */
  box?: boolean;
  /** true once the process is stopping: the run starts no further job */
  stop?: () => boolean;
}

/** A tick with nothing left looks this many times more, this far apart: longer than orbit.wake_worker's 2 s between calls. */
export const LINGER_LOOKS = 2;
export const LINGER_MS = 1_500;
/** A job due within this long is waited for (the undo window is 10 s). */
export const LINGER_DUE_SEC = 30;
/**
 * Ticks at once when a call names no lane (the half-hourly heartbeat, or the calls of before plan 50): two called by
 * queued jobs, and one more for the minute's own (orbit.worker_tick_start).
 */
export const TICKS_WOKEN = 2;
export const TICKS_MAX = 3;

/**
 * Plan 50. A call names its lane, the lane's queues and how many runs the lane may have at once (a row of
 * orbit_private.worker_lanes, so the numbers change with an update, not a deploy). Each run is its own isolate with
 * at most two database connections (main.ts), so the lanes together decide Orbit's share of them.
 */
export interface Lane {
  name: string;
  queues: QueueName[];
  slots: number;
}
/** no lane may ask for more runs at once than this, whatever its row says */
export const LANE_SLOTS_MAX = 4;

/** The lane a call names; undefined when it names none, `false` when it names one this worker has no queue of. */
export function laneOf(called: unknown): Lane | false | undefined {
  const c = (called && typeof called === 'object' ? called : {}) as Record<string, unknown>;
  if (c.lane === undefined || c.lane === null) return undefined;
  if (typeof c.lane !== 'string' || !/^[a-z][a-z_]{0,23}$/.test(c.lane)) return false;
  const queues = knownQueues(c.queues);
  if (!queues.length) return false;
  const slots = Number.isInteger(c.slots) ? Math.min(LANE_SLOTS_MAX, Math.max(1, c.slots as number)) : 1;
  return { name: c.lane, queues, slots };
}

/**
 * The student-scoped kinds that still run for someone without a membership. Only clean-up that takes data away and
 * costs nothing: what a friend shares with them recomputed after a friendship ends (/friends/end is free), and a
 * source switched off (PUT /sources/:source is free). And the connections the Chrome extension sent, which cost nothing
 * to file. Everything else of a student's is paid work and is skipped.
 */
export const WITHOUT_MEMBERSHIP: ReadonlySet<string> = new Set([
  'friend_shares_refresh',
  'sources.switch',
  'sync.linkedin.extension',
]);
/**
 * The scoring that import leads to: arithmetic over Orbit's own tables, no model and no outside call. It runs without a
 * membership for a student whose network came through the extension, and for nobody else without one.
 */
export const WITH_EXTENSION: ReadonlySet<string> = new Set([
  'score.person',
  'score.user',
  'score.page',
  'score.ties',
  'connectors.build',
]);

export interface TickSummary {
  processed: number;
  ok: number;
  failed: number;
  skipped: number;
  deadLettered: number;
  byQueue: Partial<Record<QueueName, number>>;
  /** `cpu`: a heavy job was left for the next tick's fresh isolate */
  stoppedBy: 'empty' | 'budget' | 'cpu';
  /** runs of earlier ticks found still 'running' and closed as died with the isolate */
  swept?: number;
}

function parse(message: unknown): Omit<Job, 'queue' | 'msgId' | 'readCt'> | undefined {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return undefined;
  const m = message as Record<string, unknown>;
  if (typeof m.kind !== 'string' || !m.kind) return undefined;
  // a userId that is not a uuid would fail every query below, so the message is malformed
  if (m.userId != null && !isUuid(m.userId)) return undefined;
  const userId = (m.userId as string | undefined) ?? null;
  const payload = m.payload && typeof m.payload === 'object' && !Array.isArray(m.payload) ? m.payload : {};
  return {
    kind: m.kind,
    userId,
    payload: payload as Record<string, unknown>,
    dedupeKey: typeof m.dedupeKey === 'string' ? m.dedupeKey : undefined,
  };
}

const short = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).slice(0, 500);

export async function runTick(deps: WorkerDeps): Promise<TickSummary> {
  const db = deps.db;
  const queue = deps.queue ?? sqlQueue(db);
  const handlers = deps.handlers ?? defaultHandlers();
  const clock = deps.clock ?? Date.now;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? silentLogger;
  const deadline = clock() + (deps.budgetMs ?? DEFAULT_BUDGET_MS);
  const s: TickSummary = {
    processed: 0,
    ok: 0,
    failed: 0,
    skipped: 0,
    deadLettered: 0,
    byQueue: {},
    stoppedBy: 'empty',
  };

  // runs an earlier tick never finished (the isolate died under them: a CPU or memory limit) are closed, so the log
  // is honest and health() counts them
  const swept = await db.sql<{ id: number }>`
    update orbit.job_runs
       set status = 'error', error = 'died with the isolate', finished_at = ${now()}::timestamptz,
           duration_ms = (extract(epoch from (${now()}::timestamptz - started_at)) * 1000)::int
     where status = 'running' and started_at < ${now()}::timestamptz - interval '10 minutes'
     returning id`;
  if (swept.length) s.swept = swept.length;

  let heavy = 0;
  let looks = 0;
  const once = new Set<string>();
  const closed = new Set<QueueName>();
  const order: readonly QueueName[] = deps.queues?.length ? deps.queues : QUEUES;
  const stopping = () => deps.stop?.() === true;
  outer: while (clock() < deadline && !stopping()) {
    for (const q of order) {
      if (closed.has(q)) continue;
      const single = deps.box || HEAVY_QUEUES.has(q) || FAIR_QUEUES.has(q);
      const batch = await queue.read(q, VT_SEC, single ? 1 : BATCH);
      if (!batch.length) continue;
      const readAt = clock();
      // hand messages back right away instead of waiting out their visibility timeout (their read_ct stays raised,
      // which is why attempts are counted from the runs that started)
      const handBack = async (rest: typeof batch) => {
        await Promise.all(rest.map((r) => queue.setVt(q, r.msgId, 0)));
      };
      for (let i = 0; i < batch.length; i++) {
        const msg = batch[i]!;
        const kind = parse(msg.message)?.kind;
        // out of time for this kind: it is not started with less than it needs, so it never dies at the wall clock
        const need = (kind ? RESERVE_MS[kind] : undefined) ?? DEFAULT_RESERVE_MS;
        if (clock() + need > deadline) {
          await handBack(batch.slice(i));
          s.stoppedBy = 'budget';
          break outer;
        }
        if (!deps.box && kind && ONCE_PER_TICK.has(kind)) {
          if (once.size) {
            await handBack(batch.slice(i));
            closed.add(q);
            s.stoppedBy = 'cpu';
            continue outer;
          }
          once.add(kind);
        }
        if (!deps.box && kind && HEAVY_KINDS.has(kind)) {
          if (heavy >= HEAVY_PER_TICK || s.processed >= HEAVY_AFTER_JOBS) {
            // CPU-heavy work waits for a fresh isolate: the rest of this queue is left for the next tick
            await handBack(batch.slice(i));
            closed.add(q);
            s.stoppedBy = 'cpu';
            continue outer;
          }
          heavy++;
        }
        // a message waiting behind slow ones is hidden again before it runs, so the next tick cannot pick it up
        // too and run it twice
        if (clock() - readAt > (VT_SEC * 1000) / 2) await queue.setVt(q, msg.msgId, VT_SEC);
        await runOne(q, msg.msgId, msg.readCt, msg.message);
        s.processed++;
        s.byQueue[q] = (s.byQueue[q] ?? 0) + 1;
      }
      looks = 0;
      continue outer;
    }
    // a queue left for a fresh isolate would read as due for ever, so a tick that closed one stops here
    if (!deps.sleep || closed.size || looks >= LINGER_LOOKS || stopping()) return s;
    // the next job due in this run's own queues: another lane's is that lane's to wait for
    const [next] = deps.queues?.length
      ? await db.sql<{
          sec: number | null;
        }>`select orbit.queue_next_sec(${LINGER_DUE_SEC}::int, ${[...deps.queues]}::text[]) as sec`
      : await db.sql<{ sec: number | null }>`select orbit.queue_next_sec(${LINGER_DUE_SEC}::int) as sec`;
    const due = next?.sec == null ? null : Number(next.sec) * 1000 + 50;
    if (due === null) looks++;
    const wait = due ?? LINGER_MS;
    if (clock() + wait + DEFAULT_RESERVE_MS > deadline) return s;
    await deps.sleep(wait);
  }
  if (clock() >= deadline) s.stoppedBy = 'budget';
  return s;

  async function deadLetter(q: QueueName, msgId: number, message: unknown, error: string) {
    await queue.archive(q, msgId);
    await db.sql`insert into orbit.dead_letters (queue, msg_id, message, error)
      values (${q}, ${msgId}::bigint, ${JSON.stringify(message ?? null)}::jsonb, ${error})`;
    s.deadLettered++;
    const m = parse(message);
    const hook = m ? DEAD_LETTER_HOOKS[m.kind] : undefined;
    if (m && hook) await hook(db, m, error, now()).catch(() => undefined);
  }

  async function finish(runId: number, status: 'ok' | 'error' | 'skipped', started: number, error?: string) {
    await db.sql`update orbit.job_runs set status = ${status}, error = ${error ?? null},
      duration_ms = ${Math.round(clock() - started)}::int, finished_at = ${now()}::timestamptz
      where id = ${runId}::bigint`;
  }

  async function runOne(q: QueueName, msgId: number, readCt: number, message: unknown) {
    const started = clock();
    // the runs of this message that started before: failed ones, and ones still 'running' because the isolate died
    // under them (the sweep above closes those as errors later). A read that was handed back unrun left no row.
    // With it, in the same round trip: whether this work was done in the last 24 hours, and who the student is.
    const m = parse(message);
    const [before] = await db.sql<{
      n: number | string;
      done: boolean;
      here: boolean;
      member: boolean;
      brought: boolean;
    }>`
      select (select count(*) from orbit.job_runs
               where queue = ${q} and msg_id = ${msgId}::bigint and status in ('error', 'running')) as n,
             (${m?.dedupeKey ?? null}::text is not null and exists (
               select 1 from orbit.job_runs where dedupe_key = ${m?.dedupeKey ?? null}::text and status = 'ok'
                  and finished_at > ${now()}::timestamptz - interval '24 hours')) as done,
             exists (select 1 from orbit.users u
                      where u.id = ${m?.userId ?? null}::uuid and u.deleted_at is null) as here,
             exists (select 1 from orbit.memberships ms
                      where ms.user_id = ${m?.userId ?? null}::uuid and ms.revoked_at is null) as member,
             exists (select 1 from orbit.integration_accounts ia
                      where ia.user_id = ${m?.userId ?? null}::uuid and ia.provider = 'linkedin_extension'
                        and ia.status = 'active') as brought`;
    const attempt = Number(before?.n ?? 0) + 1;
    if (!m) {
      await db.sql`insert into orbit.job_runs (queue, msg_id, kind, status, attempt, error, finished_at, duration_ms)
        values (${q}, ${msgId}::bigint, 'invalid', 'error', ${attempt}::int, 'malformed message', ${now()}::timestamptz, 0)`;
      await deadLetter(q, msgId, message, 'malformed message');
      s.failed++;
      return;
    }
    const job: Job = { ...m, queue: q, msgId, readCt };
    if (attempt > MAX_READS_UNFINISHED) {
      await record('error', 'never finished');
      await deadLetter(q, msgId, message, `started ${attempt - 1} times without finishing`);
      s.failed++;
      return;
    }

    if (before?.done) {
      await queue.delete(q, msgId);
      await record('skipped', 'duplicate');
      s.skipped++;
      return;
    }
    if (m.userId) {
      // the student is still here, and a member: someone who has not paid (or whose payment was taken back) gets no
      // background work, whatever queued it (a cron, an older sign-in). Dropped as skipped, never retried or
      // dead-lettered; a job queued again once they are a member runs as usual (only 'ok' runs dedupe).
      if (!before?.here) {
        await queue.delete(q, msgId);
        await record('skipped', 'user_gone');
        s.skipped++;
        return;
      }
      const free = WITHOUT_MEMBERSHIP.has(m.kind) || (before.brought && WITH_EXTENSION.has(m.kind));
      if (!before.member && !isOwnerId(deps.ownerId, m.userId) && !free) {
        await queue.delete(q, msgId);
        await record('skipped', 'not_member');
        s.skipped++;
        return;
      }
    }
    const handler = handlers[m.kind];
    if (!handler) {
      await record('error', 'unknown kind');
      await deadLetter(q, msgId, message, `unknown kind ${m.kind}`);
      s.failed++;
      return;
    }

    const [run] = await db.sql<{ id: number | string }>`
      insert into orbit.job_runs (queue, msg_id, user_id, kind, dedupe_key, status, attempt, started_at)
      values (${q}, ${msgId}::bigint, ${m.userId}::uuid, ${m.kind}, ${m.dedupeKey ?? null}, 'running', ${attempt}::int,
              ${now()}::timestamptz)
      returning id`;
    const runId = Number(run!.id);
    try {
      await handler(job, { db, queue, now });
      await queue.delete(q, msgId);
      await finish(runId, 'ok', started);
      s.ok++;
      await log.log({
        fn: 'orbit-worker',
        kind: m.kind,
        status: 'ok',
        duration_ms: clock() - started,
        userId: m.userId,
      });
    } catch (e) {
      if (e instanceof NotImplemented || e instanceof JobSkipped) {
        await queue.delete(q, msgId);
        await finish(runId, 'skipped', started, e instanceof JobSkipped ? e.reason : 'not_implemented');
        s.skipped++;
        await log.log({
          fn: 'orbit-worker',
          kind: m.kind,
          status: 'skipped',
          duration_ms: 0,
          userId: m.userId,
        });
        return;
      }
      const paid = isPaidError(e);
      const err = short(e);
      await finish(runId, 'error', started, paid ? `${PAID_ERROR_PREFIX}${err}`.slice(0, 500) : err);
      s.failed++;
      // paid failures of this message so far, this one included
      const paidFailures = paid
        ? Number(
            (
              await db.sql<{ n: number | string }>`
                select count(*)::int as n from orbit.job_runs
                 where queue = ${q} and msg_id = ${msgId}::bigint and status = 'error'
                   and error like ${`${PAID_ERROR_PREFIX}%`}`
            )[0]?.n ?? 0,
          )
        : 0;
      if (attempt > MAX_READS || paidFailures > ATTEMPTS_AFTER_SPEND)
        await deadLetter(q, msgId, message, err);
      else await queue.setVt(q, msgId, backoffSec(attempt));
      await log.log({
        fn: 'orbit-worker',
        kind: m.kind,
        status: 'error',
        duration_ms: clock() - started,
        userId: m.userId,
        error: e instanceof Error ? e.name : 'error',
      });
    }

    async function record(status: 'skipped' | 'error', error: string) {
      await db.sql`insert into orbit.job_runs (queue, msg_id, user_id, kind, dedupe_key, status, attempt, error,
          finished_at, duration_ms)
        values (${q}, ${msgId}::bigint, ${m!.userId}::uuid, ${m!.kind}, ${m!.dedupeKey ?? null}, ${status},
                ${attempt}::int, ${error}, ${now()}::timestamptz, 0)`;
    }
  }
}

export interface WorkerHttpDeps {
  cronSecret: string | undefined;
  db: Db | undefined;
  /** runs one tick (bound to the database and handlers), on the lane's queues when the call named a lane */
  tick: (db: Db, lane?: Lane) => Promise<TickSummary>;
  /** hold the number of ticks running at once (orbit.worker_tick_start); off in tests */
  limitTicks?: boolean;
  /** EdgeRuntime.waitUntil when available: answer at once and keep draining in the background */
  waitUntil?: (p: Promise<unknown>) => void;
  log?: Logger;
}

/** POST from pg_cron with `x-orbit-cron: <ORBIT_CRON_SECRET>`. */
export function makeWorkerHandler(deps: WorkerHttpDeps): (req: Request) => Promise<Response> {
  const log = deps.log ?? silentLogger;
  return async (req) => {
    const started = Date.now();
    try {
      if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'POST only');
      if (!deps.cronSecret || !deps.db)
        return unconfigured({}, [
          ...(deps.cronSecret ? [] : ['ORBIT_CRON_SECRET']),
          ...(deps.db ? [] : ['SUPABASE_DB_URL']),
        ]);
      if (!(await timingSafeEqual(req.headers.get('x-orbit-cron'), deps.cronSecret)))
        throw new HttpError(401, 'unauthorized', 'not the scheduler');
      const called = deps.limitTicks ? await req.json().catch(() => ({})) : undefined;
      if (!called) await req.body?.cancel();
      const db = deps.db;
      let slot: number | undefined;
      const lane = called ? laneOf(called) : undefined;
      // a lane none of whose queues this worker knows (a newer database than this bundle): nothing here can run it
      if (lane === false) return json(202, { started: false });
      if (called) {
        const max = (called as { reason?: unknown }).reason === 'enqueue' ? TICKS_WOKEN : TICKS_MAX;
        const [got] = lane
          ? await db.sql<{
              id: number | string | null;
            }>`select orbit.worker_tick_start(${lane.slots}::int, ${lane.name}::text) as id`
          : await db.sql<{ id: number | string | null }>`select orbit.worker_tick_start(${max}::int) as id`;
        // enough ticks are at work, and each looks again before it stops: they take the job
        if (got?.id == null) return json(202, { started: false });
        slot = Number(got.id);
      }
      const release = async () => {
        if (slot !== undefined)
          await db.sql`select orbit.worker_tick_end(${slot}::bigint)`.catch(() => undefined);
      };
      const run = deps
        .tick(db, lane)
        .finally(release)
        .then(async (summary) => {
          // Work still due in this lane (the run stopped for a job that needs a fresh isolate, or ran out of time):
          // the next run starts now, not at the next minute. Only after a run that did something, so a job that
          // cannot start never spins; the slot is given back first, so the lane's count still decides.
          if (lane && summary.processed > 0)
            await db.sql`select orbit.worker_chain(${lane.name}::text)`.catch(() => undefined);
          await log.log({
            fn: 'orbit-worker',
            route: lane ? `tick:${lane.name}` : 'tick',
            status: summary.stoppedBy,
            duration_ms: Date.now() - started,
          });
          return summary;
        });
      if (deps.waitUntil) {
        deps.waitUntil(run.catch(() => undefined));
        return json(202, { started: true });
      }
      return json(200, await run);
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { error: { code: e.code, message: e.message } });
      await log.log({
        fn: 'orbit-worker',
        route: 'tick',
        status: 'exception',
        duration_ms: Date.now() - started,
      });
      return json(500, { error: { code: 'internal', message: 'tick failed' } });
    }
  };
}
