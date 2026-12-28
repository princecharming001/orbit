/**
 * Orbit's job queues (§9.1) over pgmq. `enqueue` goes through orbit.enqueue, which drops a message whose dedupeKey
 * is still queued or ran successfully in the last 24 hours; the raw pgmq calls are for the worker.
 */
import type { Db } from './db.ts';

/**
 * In priority order: a run drains its queues top to bottom. A run is given a lane, a few of these queues with their
 * own share of the runs at once (plan 50; the lanes are rows of orbit_private.worker_lanes, sent with each call), so a
 * student's first mail import never holds up an email, a reply being read or anyone's everyday sync.
 */
export const QUEUES = [
  'orbit_send',
  'orbit_classify',
  'orbit_sync',
  'orbit_cadence',
  // the first import of a mailbox: 30 to 200 jobs of about a minute each, on their own so nothing waits behind them
  'orbit_import',
  // what the Chrome extension sent: up to a hundred jobs a student, taken by student in turn (FAIR_QUEUES)
  'orbit_extension',
  'orbit_score',
  'orbit_enrich',
] as const;
export type QueueName = (typeof QUEUES)[number];

/**
 * Queues read one job at a time by student in turn: of the students with a job due, the one served longest ago, and
 * that student's oldest. A first come, first served read would keep everyone behind the student with the most jobs.
 */
export const FAIR_QUEUES: ReadonlySet<QueueName> = new Set<QueueName>(['orbit_extension']);

/** Which queue each job kind runs on. */
export const KIND_QUEUE: Record<string, QueueName> = {
  'send.draft': 'orbit_send',
  'classify.message': 'orbit_classify',
  'rapport.backfill': 'orbit_classify',
  'sync.gmail.backfill': 'orbit_import',
  'sync.gmail.incremental': 'orbit_sync',
  // the text of Gmail messages in networking threads stored without it (ingest/fillBodies.ts)
  'sync.gmail.fill_bodies': 'orbit_import',
  'sync.calendar': 'orbit_sync',
  'sync.contacts': 'orbit_sync',
  'sync.linkedin': 'orbit_sync',
  // connections the Chrome extension sent (at most 100 a job)
  'sync.linkedin.extension': 'orbit_extension',
  // plan 43: Instagram's first days and refreshes, the words of a chat that entered the pipeline
  'sync.instagram': 'orbit_sync',
  // plan 43 §5: the student's own X following list, read to the end once on connect
  'sync.x': 'orbit_sync',
  'social.words': 'orbit_sync',
  'cadence.user': 'orbit_cadence',
  // the safety net of something a press started behind its answer (actions.ts)
  'action.run': 'orbit_cadence',
  'funnel.reply': 'orbit_classify',
  'outcomes.roll': 'orbit_cadence',
  'voice.card': 'orbit_cadence',
  'voice.distill': 'orbit_cadence',
  'health.snapshot': 'orbit_cadence',
  'score.user': 'orbit_score',
  'score.page': 'orbit_score',
  'score.ties': 'orbit_score',
  'score.person': 'orbit_score',
  // the warm-connector pool built without a score: some people, or everyone a page a job (paths/connectorJob.ts)
  'connectors.build': 'orbit_score',
  // one company, one organization row (ingest/orgs.ts), then the ties and the pool again
  'orgs.settle': 'orbit_score',
  friend_shares_refresh: 'orbit_score',
  // plan 43: a source switched on, off or removed: rescore twice, the friend projection, the graph mark
  'sources.switch': 'orbit_score',
  'enrich.dossier': 'orbit_enrich',
  'source.search': 'orbit_enrich',
  hop_evidence: 'orbit_enrich',
  company_facts_sync: 'orbit_enrich',
  search_census: 'orbit_enrich',
  search_reading: 'orbit_enrich',
  // plan 35 B4: the weekly shared logo pass (userId null)
  'logos.sweep': 'orbit_enrich',
  // plan 37 follow-up: every company in one student's network, from their own LinkedIn account
  'logos.user': 'orbit_enrich',
  'cost.digest': 'orbit_enrich',
  'unipile.reconcile': 'orbit_enrich',
  'linkedin.park': 'orbit_enrich',
  'claude.batch.poll': 'orbit_enrich',
  // the photo of someone saved from a search or the chat, from one read of their LinkedIn profile on the student's own
  // account; and the one-time pass queuing it for people saved before (sourcing/photos.ts)
  'people.photo': 'orbit_enrich',
  'people.photo_backfill': 'orbit_enrich',
  // plan 43: accounts offered to matching, and who could introduce the student to a target
  'social.match': 'orbit_enrich',
  'social.lookup': 'orbit_enrich',
  // plan 44: the roles tick (boards, SimplifyJobs, discovery) every 10 minutes, and the nightly top-up per student
  'roles.tick': 'orbit_score',
  'roles.topup': 'orbit_score',
  // plan 46: Comments, the tick every 15 minutes, a look for one student, and one auto post
  'comments.tick': 'orbit_score',
  'comments.look': 'orbit_score',
  'comments.post': 'orbit_cadence',
  // the automated LinkedIn warm-up: one job per step whose time has come (orbit.enqueue_warmup_steps, every 5 min)
  'warmup.step': 'orbit_cadence',
  noop: 'orbit_enrich',
};

export interface JobMessage {
  kind: string;
  userId: string | null;
  payload: Record<string, unknown>;
  dedupeKey?: string;
}

export interface QueuedMessage {
  msgId: number;
  readCt: number;
  enqueuedAt: Date;
  message: unknown;
}

export interface Queue {
  /** Through orbit.enqueue: null when the dedupe key dropped it. The queue follows the kind unless given. */
  enqueue(msg: JobMessage, opts?: { delaySec?: number; queue?: QueueName }): Promise<number | null>;
  read(queue: QueueName, vtSec: number, qty: number): Promise<QueuedMessage[]>;
  delete(queue: QueueName, msgId: number): Promise<void>;
  archive(queue: QueueName, msgId: number): Promise<void>;
  setVt(queue: QueueName, msgId: number, vtSec: number): Promise<void>;
}

/** The queues among `names` that exist, in the order given, each once. */
export function knownQueues(names: unknown): QueueName[] {
  if (!Array.isArray(names)) return [];
  const known = new Set<string>(QUEUES);
  return [...new Set(names)].filter((q): q is QueueName => typeof q === 'string' && known.has(q));
}

export function queueFor(kind: string): QueueName {
  const q = KIND_QUEUE[kind];
  if (!q) throw new Error(`no queue for job kind ${kind}`);
  return q;
}

export function sqlQueue(db: Db): Queue {
  return {
    async enqueue(msg, opts = {}) {
      const queue = opts.queue ?? queueFor(msg.kind);
      const [row] = await db.sql<{ id: number | string | null }>`
        select orbit.enqueue(${queue}, ${msg}::jsonb, ${Math.max(0, Math.floor(opts.delaySec ?? 0))}::int) as id`;
      return row?.id == null ? null : Number(row.id);
    },
    async read(queue, vtSec, qty) {
      type Read = { msg_id: number | string; read_ct: number; enqueued_at: Date; message: unknown };
      const rows = FAIR_QUEUES.has(queue)
        ? await db.query<Read>(
            // the name is one of QUEUES, never a caller's words
            `with first as (
               select distinct on (m.message->>'userId') m.msg_id, m.message->>'userId' as who
                 from pgmq.q_${queue} m where m.vt <= clock_timestamp()
                order by m.message->>'userId', m.msg_id),
             next as (
               select f.msg_id from first f
                order by (select max(r.started_at) from orbit.job_runs r
                           where r.user_id = case when f.who ~ '^[0-9a-fA-F-]{36}$' then f.who::uuid end and r.queue = $1) nulls first, f.msg_id
                limit $3::int),
             held as (
               select q.msg_id from pgmq.q_${queue} q join next using (msg_id)
                where q.vt <= clock_timestamp() for update of q skip locked)
             update pgmq.q_${queue} q
                set vt = clock_timestamp() + make_interval(secs => $2::int), read_ct = q.read_ct + 1
               from held where q.msg_id = held.msg_id
             returning q.msg_id, q.read_ct, q.enqueued_at, q.message`,
            [queue, vtSec, qty],
          )
        : await db.sql<Read>`
            select msg_id, read_ct, enqueued_at, message from pgmq.read(${queue}, ${vtSec}::int, ${qty}::int)`;
      return rows.map((r) => ({
        msgId: Number(r.msg_id),
        readCt: Number(r.read_ct),
        enqueuedAt: new Date(r.enqueued_at),
        message: r.message,
      }));
    },
    async delete(queue, msgId) {
      await db.sql`select pgmq.delete(${queue}, ${msgId}::bigint)`;
    },
    async archive(queue, msgId) {
      await db.sql`select pgmq.archive(${queue}, ${msgId}::bigint)`;
    },
    async setVt(queue, msgId, vtSec) {
      await db.sql`select msg_id from pgmq.set_vt(${queue}, ${msgId}::bigint, ${Math.floor(vtSec)}::int)`;
    },
  };
}

// own keys only: a word like "constructor" or "toString" in someone's data must not find a built-in
for (const table of [KIND_QUEUE]) Object.setPrototypeOf(table, null);
