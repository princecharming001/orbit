/**
 * Plan 50, worker lanes: a run is called for a lane (a few queues with their own count of runs at once), the first mail
 * import has its own queue, a run that stops with work still due in its lane starts the next one at once, and a queued
 * job wakes its own lane. A call without a lane reads every queue, as before. A lane names the function it is called
 * on: scoring has the worker's bundle under a second name, so its isolates are its own.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { KIND_QUEUE, knownQueues, QUEUES, type QueueName, sqlQueue } from '../../functions/_shared/queue.ts';
import { IMPORT_QUEUES } from '../../functions/orbit-notify/notify.ts';
import {
  LANE_SLOTS_MAX,
  type Lane,
  LINGER_LOOKS,
  laneOf,
  makeWorkerHandler,
  runTick,
  type TickSummary,
} from '../../functions/orbit-worker/worker.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});
beforeEach(async () => {
  for (const q of QUEUES) await t.pg.exec(`delete from pgmq.q_${q}; delete from pgmq.a_${q};`);
  await t.pg.exec(`delete from orbit.job_runs; delete from orbit.dead_letters; delete from net.http_request_queue;
    delete from orbit_private.worker_ticks;
    update orbit_private.worker_lanes set woken_at = '-infinity';
    update orbit_private.worker_lanes set slots = 1,
      fn = case lane when 'score' then 'orbit-worker-score' else 'orbit-worker' end;`);
});

const send = (queue: string, msg: unknown, delay = 0) =>
  t.db.sql`select pgmq.send(${queue}, ${JSON.stringify(msg)}::jsonb, ${delay}::int)`;
const noop = (n: string) => ({ kind: 'noop', userId: null, payload: { n } });
const left = async (queue: string) =>
  (await t.db.query<{ n: number }>(`select count(*)::int as n from pgmq.q_${queue}`))[0]!.n;
/** the calls to the worker waiting to go out, oldest first */
const calls = () =>
  t.db.sql<{ reason: string; lane: string | null; queues: string[] | null; slots: number | null }>`
    select body->>'reason' as reason, body->>'lane' as lane,
           case when body ? 'queues' then array(select jsonb_array_elements_text(body->'queues')) end as queues,
           (body->>'slots')::int as slots
      from net.http_request_queue where url like '%/orbit-worker%' order by id`;
/** the same calls as [function, reason, lane] */
const sent = async () =>
  (
    await t.db.sql<{ fn: string; reason: string; lane: string | null }>`
      select substring(url from '[^/]+$') as fn, body->>'reason' as reason, body->>'lane' as lane
        from net.http_request_queue order by id`
  ).map((c) => [c.fn, c.reason, c.lane]);
const lanes = async () =>
  Object.fromEntries(
    (
      await t.db.sql<{ lane: string; queues: string[]; slots: number; woken: boolean }>`
        select lane, queues, slots, woken_at > '-infinity' as woken from orbit_private.worker_lanes order by pos`
    ).map((r) => [r.lane, r]),
  );
const summary = (over: Partial<TickSummary> = {}): TickSummary => ({
  processed: 0,
  ok: 0,
  failed: 0,
  skipped: 0,
  deadLettered: 0,
  byQueue: {},
  stoppedBy: 'empty',
  ...over,
});
const call = (h: (req: Request) => Promise<Response>, body: unknown) =>
  h(
    new Request('https://ref.supabase.co/functions/v1/orbit-worker', {
      method: 'POST',
      headers: { 'x-orbit-cron': 'cron-placeholder' },
      body: JSON.stringify(body),
    }),
  );

describe('the lanes', () => {
  it('hold every queue once, and the database and the worker name the same queues in the same order', async () => {
    const [names] = await t.db.sql<{ names: string[] }>`select orbit.queue_names() as names`;
    expect(names!.names).toEqual([...QUEUES]);
    const all = Object.values(await lanes()).flatMap((l) => l.queues);
    expect([...all].sort()).toEqual([...QUEUES].sort());
    expect(new Set(all).size).toBe(all.length);
    expect(Object.keys(await lanes())).toEqual(['fast', 'sync', 'import', 'score', 'enrich', 'extension']);
  });

  it('the first import of a mailbox has its own queue, which the ready notice counts as import work', () => {
    expect(KIND_QUEUE['sync.gmail.backfill']).toBe('orbit_import');
    expect(KIND_QUEUE['sync.gmail.fill_bodies']).toBe('orbit_import');
    expect(KIND_QUEUE['sync.gmail.incremental']).toBe('orbit_sync');
    expect(KIND_QUEUE['sync.linkedin']).toBe('orbit_sync');
    // what the Chrome extension sends holds up neither
    expect(KIND_QUEUE['sync.linkedin.extension']).toBe('orbit_extension');
    expect(IMPORT_QUEUES).toContain('orbit_import');
  });

  it('reads a call: its lane, the queues this worker knows in the order given, and at most a few runs at once', () => {
    expect(laneOf({ reason: 'queue' })).toBeUndefined();
    expect(laneOf(undefined)).toBeUndefined();
    expect(laneOf({ lane: 'sync', queues: ['orbit_sync'], slots: 1 })).toEqual({
      name: 'sync',
      queues: ['orbit_sync'],
      slots: 1,
    });
    expect(
      laneOf({
        lane: 'back',
        queues: ['orbit_enrich', 'orbit_later', 'orbit_score', 'orbit_enrich'],
        slots: 99,
      }),
    ).toEqual({ name: 'back', queues: ['orbit_enrich', 'orbit_score'], slots: LANE_SLOTS_MAX });
    expect(laneOf({ lane: 'sync', queues: ['orbit_sync'] })).toMatchObject({ slots: 1 });
    // a lane this worker has no queue of, or a name that is not one
    expect(laneOf({ lane: 'later', queues: ['orbit_later'] })).toBe(false);
    expect(laneOf({ lane: 'sync' })).toBe(false);
    expect(laneOf({ lane: 'Sync; drop', queues: ['orbit_sync'] })).toBe(false);
    expect(knownQueues('orbit_sync')).toEqual([]);
  });
});

describe('a run in a lane', () => {
  it('reads its own queues and leaves the others where they are', async () => {
    for (const q of QUEUES) await send(q, noop(q));
    const ran: string[] = [];
    const s = await runTick({
      db: t.db,
      handlers: { noop: async (j) => void ran.push(String(j.payload.n)) },
      queues: ['orbit_classify', 'orbit_send'],
    });
    // in the order the lane gives
    expect(ran).toEqual(['orbit_classify', 'orbit_send']);
    expect(s.byQueue).toEqual({ orbit_classify: 1, orbit_send: 1 });
    for (const q of QUEUES) expect(await left(q)).toBe(q === 'orbit_classify' || q === 'orbit_send' ? 0 : 1);
  });

  it('without a lane reads every queue, the import queue too, in priority order', async () => {
    for (const q of [...QUEUES].reverse()) await send(q, noop(q));
    const ran: string[] = [];
    await runTick({ db: t.db, handlers: { noop: async (j) => void ran.push(String(j.payload.n)) } });
    expect(ran).toEqual([...QUEUES]);
  });

  it('an import job still waiting in the sync queue runs there: handlers go by kind, not by queue', async () => {
    await send('orbit_sync', { kind: 'sync.gmail.backfill', userId: null, payload: { n: 'old' } });
    const ran: string[] = [];
    await runTick({
      db: t.db,
      handlers: { 'sync.gmail.backfill': async (j) => void ran.push(`${j.queue}:${j.payload.n}`) },
      queues: ['orbit_sync'],
    });
    expect(ran).toEqual(['orbit_sync:old']);
  });

  it('waits for a job due soon in its own queues, not for another lane’s', async () => {
    // due in 5 s on the import queue: the sync lane's run does not sit waiting for it
    await send('orbit_import', noop('theirs'), 5);
    const naps: number[] = [];
    await runTick({
      db: t.db,
      handlers: { noop: async () => undefined },
      queues: ['orbit_sync'],
      sleep: async (ms) => void naps.push(ms),
    });
    expect(naps).toHaveLength(LINGER_LOOKS);
    expect(Math.max(...naps)).toBeLessThan(2_000);

    // the same job seen from its own lane is waited for
    const mine: number[] = [];
    await runTick({
      db: t.db,
      handlers: { noop: async () => undefined },
      queues: ['orbit_import'],
      sleep: async (ms) => {
        mine.push(ms);
        await t.pg.exec('update pgmq.q_orbit_import set vt = now()');
      },
    });
    expect(mine[0]).toBeGreaterThan(2_000);
    expect(await left('orbit_import')).toBe(0);
  });
});

describe('runs at once', () => {
  const held = () => {
    const ends: (() => void)[] = [];
    const seen: (Lane | undefined)[] = [];
    const tick = vi.fn((_db: unknown, lane?: Lane) => {
      seen.push(lane);
      return new Promise<TickSummary>((r) => ends.push(() => r(summary())));
    });
    const h = makeWorkerHandler({
      cronSecret: 'cron-placeholder',
      db: t.db,
      tick,
      limitTicks: true,
      waitUntil: () => {},
    });
    return { h, tick, ends, seen };
  };
  const ticks = () =>
    t.db.sql<{ lane: string; n: number }>`
      select lane, count(*)::int as n from orbit_private.worker_ticks group by lane order by lane`;

  it('are counted a lane: a busy import lane turns its own next call away and no one else’s', async () => {
    const { h, tick, ends, seen } = held();
    const imp = { reason: 'queue', lane: 'import', queues: ['orbit_import'], slots: 1 };
    const fast = { reason: 'enqueue', lane: 'fast', queues: ['orbit_send', 'orbit_classify'], slots: 1 };
    expect(await (await call(h, imp)).json()).toEqual({ started: true });
    expect(await (await call(h, imp)).json()).toEqual({ started: false });
    expect(await (await call(h, fast)).json()).toEqual({ started: true });
    expect(tick).toHaveBeenCalledTimes(2);
    expect(seen.map((l) => l?.name)).toEqual(['import', 'fast']);
    expect(seen[1]?.queues).toEqual(['orbit_send', 'orbit_classify']);
    expect(await ticks()).toEqual([
      { lane: 'fast', n: 1 },
      { lane: 'import', n: 1 },
    ]);
    // the import run ends: its lane is free again
    ends[0]!();
    await vi.waitFor(async () => expect(await ticks()).toEqual([{ lane: 'fast', n: 1 }]));
    expect(await (await call(h, imp)).json()).toEqual({ started: true });
    for (const e of ends) e();
  });

  it('a lane with two slots runs two', async () => {
    const { h, tick, ends } = held();
    const imp = { reason: 'chain', lane: 'import', queues: ['orbit_import'], slots: 2 };
    await call(h, imp);
    await call(h, imp);
    expect(await (await call(h, imp)).json()).toEqual({ started: false });
    expect(tick).toHaveBeenCalledTimes(2);
    for (const e of ends) e();
  });

  it('a call without a lane counts every run, as before, and is given no lane', async () => {
    const { h, tick, ends, seen } = held();
    await call(h, { reason: 'queue', lane: 'sync', queues: ['orbit_sync'], slots: 1 });
    await call(h, { reason: 'queue', lane: 'score', queues: ['orbit_score'], slots: 1 });
    // two runs are at work: a call woken by a job (two at most) is turned away, the minute's own (three) starts
    expect(await (await call(h, { reason: 'enqueue' })).json()).toEqual({ started: false });
    expect(await (await call(h, { reason: 'heartbeat' })).json()).toEqual({ started: true });
    expect(seen[2]).toBeUndefined();
    expect(tick).toHaveBeenCalledTimes(3);
    expect(await ticks()).toEqual([
      { lane: 'all', n: 1 },
      { lane: 'score', n: 1 },
      { lane: 'sync', n: 1 },
    ]);
    for (const e of ends) e();
  });

  it('a lane none of whose queues this worker knows starts nothing', async () => {
    const { h, tick } = held();
    expect(
      await (await call(h, { reason: 'queue', lane: 'later', queues: ['orbit_later'], slots: 1 })).json(),
    ).toEqual({ started: false });
    expect(tick).not.toHaveBeenCalled();
    expect(await ticks()).toEqual([]);
  });
});

describe('the next run', () => {
  const handler = (s: TickSummary) =>
    makeWorkerHandler({ cronSecret: 'cron-placeholder', db: t.db, tick: async () => s, limitTicks: true });
  const sync = { reason: 'queue', lane: 'sync', queues: ['orbit_sync'], slots: 1 };

  it('is called at once when a run that did something leaves work due in its lane', async () => {
    await send('orbit_sync', noop('second linkedin sync'));
    await call(handler(summary({ processed: 1, ok: 1, stoppedBy: 'cpu' })), sync);
    expect(await calls()).toEqual([{ reason: 'chain', lane: 'sync', queues: ['orbit_sync'], slots: 1 }]);
    // and its slot was given back first, so the call it made can start
    const [n] = await t.db.sql<{ n: number }>`select count(*)::int as n from orbit_private.worker_ticks`;
    expect(n!.n).toBe(0);
  });

  it('is not called by a run that did nothing, by an empty lane, for work due later, or for another lane’s work', async () => {
    await send('orbit_sync', noop('cannot start'));
    await call(handler(summary({ processed: 0 })), sync);
    expect(await calls()).toEqual([]);

    await t.pg.exec('delete from pgmq.q_orbit_sync');
    await call(handler(summary({ processed: 3, ok: 3 })), sync);
    expect(await calls()).toEqual([]);

    await send('orbit_sync', noop('in a minute'), 60);
    await send('orbit_enrich', noop('another lane'));
    await call(handler(summary({ processed: 3, ok: 3 })), sync);
    expect(await calls()).toEqual([]);
  });

  it('of a lane whose work is CPU waits for the minute while another lane is at work, so their isolate is not used up', async () => {
    const [cpu] = await t.db.sql<{ lanes: string[] }>`
      select array_agg(lane order by pos) as lanes from orbit_private.worker_lanes where cpu`;
    expect(cpu!.lanes).toEqual(['sync', 'score', 'extension']);
    await send('orbit_sync', noop('next linkedin sync'));
    // a mail import is running
    await t.pg.exec(`insert into orbit_private.worker_ticks (lane) values ('import')`);
    await call(handler(summary({ processed: 1, ok: 1, stoppedBy: 'cpu' })), sync);
    expect(await calls()).toEqual([]);
    // the minute's call still comes
    await t.db.sql`select orbit.cron_call_worker()`;
    expect((await calls()).map((c) => [c.reason, c.lane])).toEqual([['queue', 'sync']]);

    // a call without a lane is on the same worker too
    await t.pg.exec(`delete from orbit_private.worker_ticks; delete from net.http_request_queue;
      insert into orbit_private.worker_ticks (lane) values ('all');`);
    await call(handler(summary({ processed: 1, ok: 1, stoppedBy: 'cpu' })), sync);
    expect(await calls()).toEqual([]);

    // nothing else at work: back to back
    await t.pg.exec('delete from orbit_private.worker_ticks; delete from net.http_request_queue;');
    await call(handler(summary({ processed: 1, ok: 1, stoppedBy: 'cpu' })), sync);
    expect((await calls()).map((c) => [c.reason, c.lane])).toEqual([['chain', 'sync']]);
  });

  it('of a lane that waits on providers is not held back by the others', async () => {
    await send('orbit_import', noop('next page'));
    await t.pg.exec(`insert into orbit_private.worker_ticks (lane) values ('score'), ('sync')`);
    await call(handler(summary({ processed: 1, ok: 1, stoppedBy: 'budget' })), {
      reason: 'queue',
      lane: 'import',
      queues: ['orbit_import'],
      slots: 1,
    });
    expect((await calls()).map((c) => [c.reason, c.lane])).toEqual([['chain', 'import']]);
  });

  it('is not called after a call without a lane', async () => {
    await send('orbit_sync', noop('waiting'));
    await call(handler(summary({ processed: 1, ok: 1, stoppedBy: 'cpu' })), { reason: 'queue' });
    expect(await calls()).toEqual([]);
  });

  it('runs back to back: three jobs that each need a fresh run are done by three runs, none waiting for the minute', async () => {
    const q = sqlQueue(t.db);
    await t.pg.exec(`update orbit_private.worker_lanes set woken_at = now() + interval '1 hour'`);
    for (const n of ['a', 'b', 'c']) await q.enqueue({ kind: 'sync.linkedin', userId: null, payload: { n } });
    const ran: string[] = [];
    const h = makeWorkerHandler({
      cronSecret: 'cron-placeholder',
      db: t.db,
      limitTicks: true,
      tick: (db, lane) =>
        runTick({
          db,
          queues: lane?.queues,
          handlers: { 'sync.linkedin': async (j) => void ran.push(String(j.payload.n)) },
        }),
    });
    // the minute's call, then each call the run before it made
    await t.db.sql`select orbit.cron_call_worker()`;
    for (let i = 0; i < 5; i++) {
      const [next] = await t.db.sql<{ id: number; body: unknown }>`
        select id, body from net.http_request_queue order by id limit 1`;
      if (!next) break;
      await t.db.sql`delete from net.http_request_queue where id = ${next.id}::bigint`;
      await call(h, next.body);
    }
    expect(ran).toEqual(['a', 'b', 'c']);
    expect(await calls()).toEqual([]);
    const runs = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.job_runs where kind = 'sync.linkedin' and status = 'ok'`;
    expect(runs[0]!.n).toBe(3);
  });
});

describe('waking a lane', () => {
  it('a queued job calls its own lane, with the lane’s queues and slots, and no other', async () => {
    const q = sqlQueue(t.db);
    await q.enqueue({ kind: 'sync.gmail.backfill', userId: null, payload: {} });
    expect(await calls()).toEqual([
      { reason: 'enqueue', lane: 'import', queues: ['orbit_import'], slots: 1 },
    ]);
    const l = await lanes();
    expect(
      Object.values(l)
        .filter((x) => x.woken)
        .map((x) => x.lane),
    ).toEqual(['import']);

    // another lane is called on its own clock
    await q.enqueue({ kind: 'send.draft', userId: null, payload: {} });
    expect((await calls()).map((c) => c.lane)).toEqual(['import', 'fast']);
    expect((await calls())[1]!.queues).toEqual(['orbit_send', 'orbit_classify', 'orbit_cadence']);
  });

  it('at most once in two seconds a lane, not for a job due later, and not while the lane’s runs are all at work', async () => {
    const q = sqlQueue(t.db);
    await q.enqueue({ kind: 'noop', userId: null, payload: {} }, { delaySec: 600 });
    expect(await calls()).toEqual([]);
    await q.enqueue({ kind: 'noop', userId: null, payload: {} });
    await q.enqueue({ kind: 'noop', userId: null, payload: {} });
    expect((await calls()).map((c) => c.lane)).toEqual(['enrich']);

    await t.pg.exec(`update orbit_private.worker_lanes set woken_at = '-infinity';
      delete from net.http_request_queue;
      insert into orbit_private.worker_ticks (lane) values ('enrich');`);
    await q.enqueue({ kind: 'noop', userId: null, payload: {} });
    expect(await calls()).toEqual([]);
    // a busy enrich lane does not stop the score lane being called
    await q.enqueue({ kind: 'score.person', userId: null, payload: {} });
    expect((await calls()).map((c) => c.lane)).toEqual(['score']);
  });
});

describe('the minute’s call', () => {
  it('calls each lane that has a job due, once, and no lane that has none', async () => {
    await send('orbit_send', noop('1'));
    await send('orbit_cadence', noop('2'));
    await send('orbit_score', noop('3'));
    await send('orbit_import', noop('later'), 600);
    await t.db.sql`select orbit.cron_call_worker()`;
    expect(await calls()).toEqual([
      { reason: 'queue', lane: 'fast', queues: ['orbit_send', 'orbit_classify', 'orbit_cadence'], slots: 1 },
      { reason: 'queue', lane: 'score', queues: ['orbit_score'], slots: 1 },
    ]);
  });

  it('sends the slots a lane’s row holds, so a lane is widened with an update', async () => {
    await t.db.sql`update orbit_private.worker_lanes set slots = 2 where lane = 'import'`;
    await send('orbit_import', noop('1'));
    await t.db.sql`select orbit.cron_call_worker()`;
    expect(await calls()).toEqual([{ reason: 'queue', lane: 'import', queues: ['orbit_import'], slots: 2 }]);
  });

  it('going back is one update: with every lane parked, the calls name no lane, as before', async () => {
    await t.db.sql`update orbit_private.worker_lanes set slots = 0`;
    await send('orbit_sync', noop('1'));
    await t.db.sql`select orbit.cron_call_worker()`;
    expect(await calls()).toEqual([{ reason: 'queue', lane: null, queues: null, slots: null }]);

    await t.pg.exec(
      `delete from net.http_request_queue; update orbit_private.worker_wakes set at = '-infinity';`,
    );
    await sqlQueue(t.db).enqueue({ kind: 'send.draft', userId: null, payload: {} });
    expect(await calls()).toEqual([{ reason: 'enqueue', lane: null, queues: null, slots: null }]);
  });

  it('one parked lane’s queue is still read: by a call without a lane', async () => {
    await t.db.sql`update orbit_private.worker_lanes set slots = 0 where lane = 'enrich'`;
    await send('orbit_enrich', noop('1'));
    await send('orbit_sync', noop('2'));
    await t.db.sql`select orbit.cron_call_worker()`;
    expect((await calls()).map((c) => [c.reason, c.lane])).toEqual([
      ['queue', 'sync'],
      ['queue', null],
    ]);
  });
});

describe('a lane in a function of its own', () => {
  const handler = (s: TickSummary) =>
    makeWorkerHandler({ cronSecret: 'cron-placeholder', db: t.db, tick: async () => s, limitTicks: true });
  const score = { reason: 'queue', lane: 'score', queues: ['orbit_score'], slots: 1 };
  const sync = { reason: 'queue', lane: 'sync', queues: ['orbit_sync'], slots: 1 };
  const did = summary({ processed: 1, ok: 1, stoppedBy: 'cpu' });

  it('scoring is called on its own function and every other lane on the worker: the minute, a queued job and the next run', async () => {
    const fns = await t.db.sql<{ lane: string; fn: string }>`
      select lane, fn from orbit_private.worker_lanes order by pos`;
    expect(Object.fromEntries(fns.map((r) => [r.lane, r.fn]))).toEqual({
      fast: 'orbit-worker',
      sync: 'orbit-worker',
      import: 'orbit-worker',
      score: 'orbit-worker-score',
      enrich: 'orbit-worker',
      extension: 'orbit-worker',
    });
    await send('orbit_send', noop('1'));
    await send('orbit_score', noop('2'));
    await send('orbit_import', noop('3'));
    await t.db.sql`select orbit.cron_call_worker()`;
    expect(await sent()).toEqual([
      ['orbit-worker', 'queue', 'fast'],
      ['orbit-worker', 'queue', 'import'],
      ['orbit-worker-score', 'queue', 'score'],
    ]);

    await t.pg.exec('delete from net.http_request_queue; delete from pgmq.q_orbit_score;');
    await sqlQueue(t.db).enqueue({ kind: 'score.user', userId: null, payload: {} });
    expect(await sent()).toEqual([['orbit-worker-score', 'enqueue', 'score']]);

    await t.pg.exec('delete from net.http_request_queue;');
    await call(handler(did), score);
    expect(await sent()).toEqual([['orbit-worker-score', 'chain', 'score']]);
  });

  it('a call without a lane goes to the worker', async () => {
    await t.db.sql`select orbit.call_worker('heartbeat')`;
    expect(await sent()).toEqual([['orbit-worker', 'heartbeat', null]]);
  });

  it('scoring runs back to back whatever the other lanes do, and no longer holds the LinkedIn sync back', async () => {
    await send('orbit_score', noop('next heavy job'));
    await send('orbit_sync', noop('next linkedin sync'));
    // an import, research and a call without a lane are all at work on the worker
    await t.pg.exec(`insert into orbit_private.worker_ticks (lane) values ('import'), ('enrich'), ('all')`);
    await call(handler(did), score);
    expect(await sent()).toEqual([['orbit-worker-score', 'chain', 'score']]);

    // scoring at work is in other isolates than the sync's
    await t.pg.exec(`delete from net.http_request_queue; delete from orbit_private.worker_ticks;
      insert into orbit_private.worker_ticks (lane) values ('score');`);
    await call(handler(did), sync);
    expect(await sent()).toEqual([['orbit-worker', 'chain', 'sync']]);
  });

  it('going back is one update: scoring is called on the worker again and waits for the other lanes again', async () => {
    await t.db.sql`update orbit_private.worker_lanes set fn = 'orbit-worker' where lane = 'score'`;
    await send('orbit_score', noop('1'));
    await t.db.sql`select orbit.cron_call_worker()`;
    expect(await sent()).toEqual([['orbit-worker', 'queue', 'score']]);

    await t.pg.exec(`delete from net.http_request_queue;
      insert into orbit_private.worker_ticks (lane) values ('import');`);
    await call(handler(did), score);
    expect(await sent()).toEqual([]);
  });

  it('a lane whose own function does not answer is not left waiting: after ten minutes the worker is called for it too', async () => {
    await send('orbit_score', noop('waiting'));
    await t.pg.exec(`update pgmq.q_orbit_score set vt = now() - interval '9 minutes'`);
    await t.db.sql`select orbit.cron_call_worker()`;
    expect(await sent()).toEqual([['orbit-worker-score', 'queue', 'score']]);

    await t.pg.exec(`delete from net.http_request_queue;
      update pgmq.q_orbit_score set vt = now() - interval '11 minutes';`);
    const [due] = await t.db.sql<{ sec: number }>`select orbit.queue_due_sec(array['orbit_score']) as sec`;
    expect(Math.round(due!.sec / 60)).toBe(11);
    await t.db.sql`select orbit.cron_call_worker()`;
    expect(await sent()).toEqual([
      ['orbit-worker-score', 'queue', 'score'],
      ['orbit-worker', 'late', 'score'],
    ]);
    // both calls name the lane, so its slots still decide: only one of them runs
    const h = handler(summary());
    const started = async () => ((await (await call(h, score)).json()) as { started?: boolean }).started;
    await t.pg.exec(`insert into orbit_private.worker_ticks (lane) values ('score')`);
    expect(await started()).toBe(false);

    // a lane on the worker itself is never called twice, however long it has waited
    await t.pg.exec(`delete from net.http_request_queue; delete from pgmq.q_orbit_score;`);
    await send('orbit_sync', noop('waiting'));
    await t.pg.exec(`update pgmq.q_orbit_sync set vt = now() - interval '2 hours'`);
    await t.db.sql`select orbit.cron_call_worker()`;
    expect(await sent()).toEqual([['orbit-worker', 'queue', 'sync']]);
    // and a job due later has not waited
    const [none] = await t.db.sql<{ sec: number }>`select orbit.queue_due_sec(array['orbit_import']) as sec`;
    expect(none!.sec).toBe(0);
  });

  it('a lane can only name a copy of the worker', async () => {
    for (const fn of ['orbit-api', 'evil.example/x', 'orbit-worker/../other', ''])
      await expect(
        t.db.sql`update orbit_private.worker_lanes set fn = ${fn} where lane = 'score'`,
      ).rejects.toThrow();
    await t.db.sql`select orbit.call_worker('queue', 'score', 'orbit-api')`;
    expect(await sent()).toEqual([]);
  });

  it('the scoring function is the worker’s bundle and nothing else, with the same check turned off', () => {
    const fnDir = join(import.meta.dirname, '../../functions');
    const entry = readFileSync(join(fnDir, 'orbit-worker-score/index.ts'), 'utf8');
    expect(entry.split('\n').filter((l) => l.trim() && !l.startsWith('//'))).toEqual([
      "import '../orbit-worker/dist/index.js';",
    ]);
    const config = readFileSync(join(fnDir, '../config.toml'), 'utf8');
    expect(config).toMatch(/\[functions\.orbit-worker-score\]\nverify_jwt = false/);
  });
});

describe('a day at 100 students', () => {
  // The two kinds a run does one of (plan 50 §2): 37 LinkedIn syncs and 37 heavy scoring jobs a student a day is 2.6
  // of each a minute. One certain run a minute did 1; runs that follow each other do them all. This is each lane
  // while no other lane is at work (the calls here go one at a time): a CPU lane beside a busy one waits for the
  // minute, as the test above says.
  it('ten minutes of LinkedIn syncs and of heavy scoring are done well inside ten minutes, each job in its own run', async () => {
    const q = sqlQueue(t.db);
    await t.pg.exec(`update orbit_private.worker_lanes set woken_at = now() + interval '1 hour'`);
    const each = 26;
    for (let i = 0; i < each; i++) {
      await q.enqueue({ kind: 'sync.linkedin', userId: null, payload: { i } });
      await q.enqueue({ kind: 'score.person', userId: null, payload: { i } });
    }
    // a virtual clock: a LinkedIn sync takes 8 s, a scoring job 1 s, and a run's calls go out when it ends
    let clock = 0;
    const perRun: Record<string, number[]> = { sync: [], score: [] };
    const h = makeWorkerHandler({
      cronSecret: 'cron-placeholder',
      db: t.db,
      limitTicks: true,
      tick: async (db, lane) => {
        const s = await runTick({
          db,
          queues: lane?.queues as QueueName[],
          clock: () => clock,
          handlers: {
            'sync.linkedin': async () => void (clock += 8_000),
            'score.person': async () => void (clock += 1_000),
          },
        });
        perRun[lane!.name]!.push(s.processed);
        return s;
      },
    });
    const ends: Record<string, number> = { sync: 0, score: 0 };
    await t.db.sql`select orbit.cron_call_worker()`;
    for (let i = 0; i < 200; i++) {
      const [next] = await t.db.sql<{ id: number; body: { lane: string } }>`
        select id, body from net.http_request_queue order by id limit 1`;
      if (!next) break;
      await t.db.sql`delete from net.http_request_queue where id = ${next.id}::bigint`;
      // each lane has its own run at a time, so its clock is its own
      clock = ends[next.body.lane]!;
      await call(h, next.body);
      ends[next.body.lane] = clock;
    }
    expect(await left('orbit_sync')).toBe(0);
    expect(await left('orbit_score')).toBe(0);
    // one of each a run, and the lanes side by side: well inside the ten minutes
    expect(perRun.sync).toEqual(Array(each).fill(1));
    expect(perRun.score).toEqual(Array(each).fill(1));
    expect(ends.sync).toBeLessThan(600_000);
    expect(ends.score).toBeLessThan(600_000);
  });
});
