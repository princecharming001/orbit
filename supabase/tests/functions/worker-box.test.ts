/**
 * Plan 51, the always-on worker ("the box"): the same handlers as the Edge worker as a process that stays up. It says
 * it is alive and is told its lanes; while a box that holds every setting the Edge worker does is alive, the Edge
 * worker is not called for those lanes, and when it goes quiet the calls go out again. A run in the box has no
 * isolate to spare, so heavy jobs follow each other in one run.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { QUEUES, type QueueName, sqlQueue } from '../../functions/_shared/queue.ts';
import {
  BOX_SLOTS_MAX,
  type BoxDeps,
  type BoxLane,
  LaneRunner,
  parseBeat,
  runBox,
  runThread,
} from '../../functions/orbit-worker/boxLoop.ts';
import { recordingEnv } from '../../functions/orbit-worker/wire.ts';
import { runTick, type TickSummary } from '../../functions/orbit-worker/worker.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});
const SLOTS = `update orbit_private.worker_lanes set slots = 1,
  fn = case lane when 'score' then 'orbit-worker-score' else 'orbit-worker' end,
  box_thread = (lane = 'score'),
  box_slots = case lane when 'fast' then 2 when 'sync' then 6 when 'import' then 3 when 'score' then 2
    when 'extension' then 1 else 5 end;`;
beforeEach(async () => {
  for (const q of QUEUES) await t.pg.exec(`delete from pgmq.q_${q}; delete from pgmq.a_${q};`);
  await t.pg.exec(`delete from orbit.job_runs; delete from orbit.dead_letters; delete from net.http_request_queue;
    delete from orbit_private.worker_ticks; delete from orbit_private.worker_boxes;
    update orbit_private.worker_lanes set woken_at = '-infinity'; ${SLOTS}`);
});

const send = (queue: string, msg: unknown, delay = 0) =>
  t.db.sql`select pgmq.send(${queue}, ${JSON.stringify(msg)}::jsonb, ${delay}::int)`;
const noop = (n: string) => ({ kind: 'noop', userId: null, payload: { n } });
/** the calls to the worker waiting to go out, as [function, reason, lane] */
const sent = async () =>
  (
    await t.db.sql<{ fn: string; reason: string; lane: string | null }>`
      select substring(url from '[^/]+$') as fn, body->>'reason' as reason, body->>'lane' as lane
        from net.http_request_queue order by id`
  ).map((c) => [c.fn, c.reason, c.lane]);
/**
 * The same without the call by the clock: a minute's run at :00 or :30 that calls for no lane sends the heartbeat
 * instead, by design, so a test of the lanes would fail when the suite happened to run in one of those two minutes.
 */
const sentForLanes = async () => (await sent()).filter((c) => !(c[1] === 'heartbeat' && c[2] === null));
const HELD = {
  UNIPILE_API_KEY: 'aaaa1111',
  ORBIT_GOOGLE_CLIENT_SECRET: 'bbbb2222',
  SUPABASE_DB_URL: 'cccc3333',
};
const edge = (settings: Record<string, string> = HELD) =>
  t.db.sql`select orbit.worker_edge_settings(${JSON.stringify(settings)}::jsonb)`;
const beat = async (id = 'box-1', settings: Record<string, string> = HELD, running = 0) =>
  parseBeat(
    (
      await t.db.sql<{ b: unknown }>`
        select orbit.worker_box_beat(${id}::text, 'abc123'::text, ${JSON.stringify(settings)}::jsonb, ${running}::int) as b`
    )[0]?.b,
  );
const alive = async () => (await t.db.sql<{ a: boolean }>`select orbit.worker_box_alive() as a`)[0]!.a;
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

describe('with no box', () => {
  it('nothing changes: each lane is called on its function, the minute, a queued job and the next run', async () => {
    expect(await alive()).toBe(false);
    await send('orbit_sync', noop('a'));
    await send('orbit_score', noop('b'));
    await t.db.sql`select orbit.cron_call_worker()`;
    await sqlQueue(t.db).enqueue({ kind: 'send.draft', userId: null, payload: {} });
    await t.db.sql`select orbit.worker_chain('sync')`;
    expect(await sent()).toEqual([
      ['orbit-worker', 'queue', 'sync'],
      ['orbit-worker-score', 'queue', 'score'],
      ['orbit-worker', 'enqueue', 'fast'],
      ['orbit-worker', 'chain', 'sync'],
    ]);
  });

  it('the lanes hold what a box would run: jobs side by side a lane, and scoring on threads', async () => {
    const rows = await t.db.sql<{ lane: string; box_slots: number; box_thread: boolean }>`
      select lane, box_slots, box_thread from orbit_private.worker_lanes order by pos`;
    expect(rows.map((r) => [r.lane, r.box_slots, r.box_thread])).toEqual([
      ['fast', 2, false],
      ['sync', 6, false],
      ['import', 3, false],
      ['score', 2, true],
      ['enrich', 5, false],
      ['extension', 1, false],
    ]);
    await expect(
      t.pg.exec(`update orbit_private.worker_lanes set box_slots = 17 where lane = 'sync'`),
    ).rejects.toThrow();
  });
});

describe('a box says it is alive', () => {
  it('and is told its lanes once the Edge worker has said what it holds and the box holds the same', async () => {
    // the Edge worker is older than this: nothing to check against, so the box runs nothing
    const before = await beat();
    expect(before.ok).toBe(false);
    expect(before.lanes).toEqual([]);
    expect(before.missing.join(' ')).toMatch(/deploy orbit-worker/);
    expect(await alive()).toBe(false);

    await edge();
    const b = await beat();
    expect(b.ok).toBe(true);
    expect(b.missing).toEqual([]);
    expect(b.lanes).toEqual([
      { lane: 'fast', queues: ['orbit_send', 'orbit_classify', 'orbit_cadence'], slots: 2, thread: false },
      { lane: 'sync', queues: ['orbit_sync'], slots: 6, thread: false },
      { lane: 'import', queues: ['orbit_import'], slots: 3, thread: false },
      { lane: 'score', queues: ['orbit_score'], slots: 2, thread: true },
      { lane: 'enrich', queues: ['orbit_enrich'], slots: 5, thread: false },
      { lane: 'extension', queues: ['orbit_extension'], slots: 1, thread: false },
    ]);
    expect(await alive()).toBe(true);
    const [row] = await t.db.sql<{ build: string; running: number }>`
      select build, running from orbit_private.worker_boxes where id = 'box-1'`;
    expect(row).toEqual({ build: 'abc123', running: 0 });
  });

  it('a box that lacks a setting, or holds another value, is told which and runs nothing', async () => {
    await edge({ ...HELD, ORBIT_CRON_SECRET: 'dddd4444', SUPABASE_URL: 'eeee5555' });
    // the scheduler's secret is the Edge worker's alone; the database's address may differ, but must be there
    const ok = await beat('box-1', {
      ...HELD,
      SUPABASE_DB_URL: 'another0',
      SUPABASE_URL: 'eeee5555',
      EXTRA: '1',
    });
    expect(ok.ok).toBe(true);

    const lacks = await beat('box-1', {
      UNIPILE_API_KEY: 'aaaa1111',
      SUPABASE_DB_URL: 'x',
      SUPABASE_URL: 'y',
    });
    expect(lacks).toEqual({ ok: false, missing: ['ORBIT_GOOGLE_CLIENT_SECRET'], lanes: [] });
    expect(await alive()).toBe(false);

    const differs = await beat('box-1', { ...HELD, SUPABASE_URL: 'y', UNIPILE_API_KEY: 'typo0000' });
    expect(differs.missing).toEqual(['UNIPILE_API_KEY']);
    const gone = await beat('box-1', { ...HELD, UNIPILE_API_KEY: 'aaaa1111' });
    expect(gone.missing).toEqual(['SUPABASE_URL']);
    const [row] = await t.db.sql<{ missing: string[] }>`
      select missing from orbit_private.worker_boxes where id = 'box-1'`;
    expect(row!.missing).toEqual(['SUPABASE_URL']);
  });

  it('only a box may: the row of the Edge worker is never taken, and a name that is not one is turned away', async () => {
    await edge();
    expect((await beat('edge')).ok).toBe(false);
    expect((await beat('Box 1; drop')).ok).toBe(false);
    const rows = await t.db.sql<{ id: string }>`select id from orbit_private.worker_boxes order by id`;
    expect(rows.map((r) => r.id)).toEqual(['edge']);
    await t.db.sql`select orbit.worker_box_bye('edge')`;
    expect((await t.db.sql`select 1 from orbit_private.worker_boxes where id = 'edge'`).length).toBe(1);
  });

  it('the Edge worker writes what it holds only when it differs', async () => {
    await edge();
    await t.pg.exec(
      `update orbit_private.worker_boxes set seen_at = now() - interval '10 minutes' where id = 'edge'`,
    );
    const seen = async () =>
      (
        await t.db.sql<{ old: boolean }>`
        select seen_at < now() - interval '5 minutes' as old from orbit_private.worker_boxes where id = 'edge'`
      )[0]!.old;
    await edge();
    expect(await seen()).toBe(true);
    await edge({ ...HELD, EXA_API_KEY: 'ffff6666' });
    expect(await seen()).toBe(false);
    // and once an hour all the same, so the row shows the Edge worker is there
    await t.pg.exec(
      `update orbit_private.worker_boxes set seen_at = now() - interval '61 minutes' where id = 'edge'`,
    );
    await edge({ ...HELD, EXA_API_KEY: 'ffff6666' });
    expect(await seen()).toBe(false);
  });
});

describe('while a box is alive', () => {
  beforeEach(async () => {
    await edge();
    await beat();
  });

  it('the Edge worker is not called for the lanes the box runs: not by the minute, a queued job or a run', async () => {
    for (const q of QUEUES) await send(q, noop(q));
    await t.db.sql`select orbit.cron_call_worker()`;
    await sqlQueue(t.db).enqueue({ kind: 'send.draft', userId: null, payload: {} });
    await t.db.sql`select orbit.worker_chain('sync')`;
    await t.db.sql`select orbit.worker_chain('score')`;
    expect(await sentForLanes()).toEqual([]);
  });

  it('a lane left to the Edge worker is still called, and going back is one update', async () => {
    await t.pg.exec(`update orbit_private.worker_lanes set box_slots = 0 where lane = 'score'`);
    expect((await beat()).lanes.map((l) => l.lane)).toEqual([
      'fast',
      'sync',
      'import',
      'enrich',
      'extension',
    ]);
    for (const q of QUEUES) await send(q, noop(q));
    await t.db.sql`select orbit.cron_call_worker()`;
    expect(await sent()).toEqual([['orbit-worker-score', 'queue', 'score']]);

    await t.pg.exec(
      `delete from net.http_request_queue; update orbit_private.worker_lanes set box_slots = 0;`,
    );
    expect((await beat()).lanes).toEqual([]);
    await t.db.sql`select orbit.cron_call_worker()`;
    expect((await sent()).map((c) => c[2])).toEqual([
      'fast',
      'sync',
      'import',
      'score',
      'enrich',
      'extension',
    ]);
  });

  it('a call without a lane still goes out: the half-hourly heartbeat reads every queue', async () => {
    await t.db.sql`select orbit.call_worker('heartbeat', null)`;
    expect(await sent()).toEqual([['orbit-worker', 'heartbeat', null]]);
  });

  it('work the box has left due for ten minutes is given a run on the Edge worker as well', async () => {
    await send('orbit_sync', noop('stuck'));
    await send('orbit_score', noop('stuck'));
    await t.pg.exec(`update pgmq.q_orbit_sync set vt = now() - interval '9 minutes';
      update pgmq.q_orbit_score set vt = now() - interval '9 minutes';`);
    await t.db.sql`select orbit.cron_call_worker()`;
    expect(await sentForLanes()).toEqual([]);
    await t.pg.exec(`update pgmq.q_orbit_sync set vt = now() - interval '11 minutes';
      update pgmq.q_orbit_score set vt = now() - interval '11 minutes';`);
    await t.db.sql`select orbit.cron_call_worker()`;
    expect(await sentForLanes()).toEqual([
      ['orbit-worker', 'late', 'sync'],
      ['orbit-worker-score', 'late', 'score'],
      ['orbit-worker', 'late', 'score'],
    ]);
    // the run that call starts hands nothing on: the lane is still the box's
    await t.pg.exec(`delete from net.http_request_queue`);
    await t.db.sql`select orbit.worker_chain('sync')`;
    expect(await sentForLanes()).toEqual([]);
  });

  it('a box gone quiet for a minute gives its lanes back, and one that says goodbye gives them back at once', async () => {
    await send('orbit_sync', noop('a'));
    await t.pg.exec(
      `update orbit_private.worker_boxes set seen_at = now() - interval '50 seconds' where id = 'box-1'`,
    );
    await t.db.sql`select orbit.cron_call_worker()`;
    expect(await sentForLanes()).toEqual([]);
    await t.pg.exec(
      `update orbit_private.worker_boxes set seen_at = now() - interval '61 seconds' where id = 'box-1'`,
    );
    expect(await alive()).toBe(false);
    await t.db.sql`select orbit.cron_call_worker()`;
    expect(await sentForLanes()).toEqual([['orbit-worker', 'queue', 'sync']]);

    await t.pg.exec(`delete from net.http_request_queue`);
    await beat();
    expect(await alive()).toBe(true);
    await t.db.sql`select orbit.worker_box_bye('box-1')`;
    expect(await alive()).toBe(false);
    await t.db.sql`select orbit.cron_call_worker()`;
    expect(await sentForLanes()).toEqual([['orbit-worker', 'queue', 'sync']]);
  });

  it('a second box counts too, and one not heard for a day is forgotten', async () => {
    await beat('box-2');
    await t.pg.exec(
      `update orbit_private.worker_boxes set seen_at = now() - interval '2 days' where id = 'box-1'`,
    );
    expect(await alive()).toBe(true);
    await beat('box-2');
    const rows = await t.db.sql<{ id: string }>`select id from orbit_private.worker_boxes order by id`;
    expect(rows.map((r) => r.id)).toEqual(['box-2', 'edge']);
  });
});

describe('a run in the box', () => {
  const heavy = (n: string) => ({ kind: 'score.person', userId: null, payload: { n } });
  const linkedin = (n: string) => ({ kind: 'sync.linkedin', userId: null, payload: { n } });

  it('does heavy jobs and LinkedIn syncs one after another: there is no isolate whose CPU they share', async () => {
    const q = sqlQueue(t.db);
    for (const n of ['a', 'b', 'c']) await q.enqueue(heavy(n));
    for (const n of ['d', 'e']) await q.enqueue(linkedin(n));
    const ran: string[] = [];
    const handlers = {
      'score.person': async (j: { payload: Record<string, unknown> }) => void ran.push(String(j.payload.n)),
      'sync.linkedin': async (j: { payload: Record<string, unknown> }) => void ran.push(String(j.payload.n)),
    };
    // the Edge worker's run: one of each, the rest left for a fresh isolate
    const one = await runTick({ db: t.db, handlers, queues: ['orbit_sync', 'orbit_score'] });
    expect(ran).toEqual(['d', 'a']);
    expect(one.stoppedBy).toBe('cpu');
    const rest = await runTick({ db: t.db, handlers, queues: ['orbit_sync', 'orbit_score'], box: true });
    expect(ran).toEqual(['d', 'a', 'e', 'b', 'c']);
    expect(rest).toMatchObject({ processed: 3, ok: 3, stoppedBy: 'empty' });
  });

  it('takes one job at a time, so two runs side by side share a lane and neither holds the other’s jobs', async () => {
    const q = sqlQueue(t.db);
    for (const n of ['a', 'b', 'c', 'd'])
      await q.enqueue({ kind: 'logos.user', userId: null, payload: { n } });
    const held: number[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const ran: string[] = [];
    const slow = runTick({
      db: t.db,
      queues: ['orbit_enrich'],
      box: true,
      handlers: {
        'logos.user': async (j) => {
          // what this run is holding beside the job it is on: nothing
          const [n] = await t.db.sql<{ n: number }>`
            select count(*)::int as n from pgmq.q_orbit_enrich where vt > now() + interval '30 seconds'`;
          held.push(n!.n);
          ran.push(`slow:${j.payload.n}`);
          await gate;
        },
      },
    });
    while (!ran.length) await new Promise((r) => setTimeout(r, 5));
    const quick = await runTick({
      db: t.db,
      queues: ['orbit_enrich'],
      box: true,
      handlers: { 'logos.user': async (j) => void ran.push(`quick:${j.payload.n}`) },
    });
    expect(quick.processed).toBe(3);
    release();
    expect((await slow).processed).toBe(1);
    expect(ran).toEqual(['slow:a', 'quick:b', 'quick:c', 'quick:d']);
    expect(held).toEqual([1]);
  });

  it('told to stop, finishes the job it is on and starts no other', async () => {
    const q = sqlQueue(t.db);
    for (const n of ['a', 'b', 'c']) await q.enqueue(heavy(n));
    let stop = false;
    const ran: string[] = [];
    const s = await runTick({
      db: t.db,
      queues: ['orbit_score'],
      box: true,
      stop: () => stop,
      handlers: {
        'score.person': async (j) => {
          ran.push(String(j.payload.n));
          stop = true;
        },
      },
    });
    expect(ran).toEqual(['a']);
    expect(s.processed).toBe(1);
    const [left] = await t.db.sql<{
      n: number;
    }>`select count(*)::int as n from pgmq.q_orbit_score where vt <= now()`;
    expect(left!.n).toBe(2);
  });
});

describe('the box’s loop', () => {
  const lane = (over: Partial<BoxLane> = {}): BoxLane => ({
    lane: 'sync',
    queues: ['orbit_sync'],
    slots: 3,
    thread: false,
    ...over,
  });
  /** a loop on a clock the test turns: each sleep ends when the test says */
  function rig(beats: unknown[]) {
    let stopped = false;
    const sleeps: Array<() => void> = [];
    const lines: Record<string, unknown>[] = [];
    const ticks: Array<{
      queues: readonly QueueName[];
      done: (s: TickSummary) => void;
      fail: (e: Error) => void;
    }> = [];
    const threads: Array<{ lane: string; stopped: boolean }> = [];
    let waiting = false;
    const said: number[] = [];
    const deps: BoxDeps = {
      beat: async (running) => {
        said.push(running);
        return beats.length > 1 ? beats.shift() : beats[0];
      },
      waiting: async () => waiting,
      tick: (queues) =>
        new Promise<TickSummary>((done, fail) => {
          ticks.push({ queues, done, fail });
        }),
      thread: (l) => {
        const one = { lane: l.lane, stopped: false };
        threads.push(one);
        return {
          stop: async () => {
            one.stopped = true;
          },
        };
      },
      sleep: () =>
        new Promise<void>((r) => {
          if (stopped) return r();
          sleeps.push(r);
        }),
      log: (l) => void lines.push(l),
      stopped: () => stopped,
    };
    const turn = async (n = 1) => {
      for (let i = 0; i < n; i++) {
        for (const s of sleeps.splice(0)) s();
        for (let k = 0; k < 20; k++) await Promise.resolve();
      }
    };
    return {
      deps,
      ticks,
      threads,
      lines,
      said,
      turn,
      setWaiting: (w: boolean) => {
        waiting = w;
      },
      stop: () => {
        stopped = true;
        for (const s of sleeps.splice(0)) s();
      },
    };
  }

  it('gives a lane with work due one more run each time it looks, up to its number, and none while nothing is due', async () => {
    const r = rig([{ ok: true, missing: [], lanes: [lane()] }]);
    const box = runBox(r.deps);
    await r.turn(3);
    expect(r.ticks.length).toBe(0);
    r.setWaiting(true);
    await r.turn();
    expect(r.ticks.length).toBe(1);
    await r.turn(4);
    expect(r.ticks.length).toBe(3);
    expect(r.ticks.every((k) => k.queues.join() === 'orbit_sync')).toBe(true);
    // a run that did something goes again at once; one that found nothing ends
    r.setWaiting(false);
    r.ticks[0]!.done(summary({ processed: 4 }));
    await r.turn();
    expect(r.ticks.length).toBe(4);
    for (const k of r.ticks.slice(1)) k.done(summary());
    await r.turn(2);
    expect(r.ticks.length).toBe(4);
    expect(Math.max(...r.said)).toBe(3);
    r.stop();
    await box;
  });

  it('runs nothing while a setting is missing, says which once, and starts when it is there', async () => {
    const r = rig([
      { ok: false, missing: ['UNIPILE_API_KEY'], lanes: [] },
      { ok: false, missing: ['UNIPILE_API_KEY'], lanes: [] },
      { ok: true, missing: [], lanes: [lane({ slots: 1 })] },
    ]);
    r.setWaiting(true);
    const box = runBox(r.deps);
    await r.turn(2);
    expect(r.ticks.length).toBe(0);
    expect(r.lines).toEqual([{ step: 'box_settings', status: 'missing', missing: ['UNIPILE_API_KEY'] }]);
    await r.turn(3);
    expect(r.ticks.length).toBe(1);
    expect(r.lines.at(-1)).toEqual({ step: 'box_settings', status: 'ok', lanes: ['sync:1'] });
    r.ticks[0]!.done(summary());
    r.stop();
    await box;
  });

  it('a lane whose work is CPU gets a thread a slot, and loses them when its number falls or it is taken away', async () => {
    const score = lane({ lane: 'score', queues: ['orbit_score'], slots: 2, thread: true });
    const r = rig([
      { ok: true, missing: [], lanes: [score] },
      { ok: true, missing: [], lanes: [{ ...score, slots: 1 }] },
      { ok: true, missing: [], lanes: [] },
    ]);
    r.setWaiting(true);
    const box = runBox(r.deps);
    await r.turn();
    expect(r.threads.map((x) => [x.lane, x.stopped])).toEqual([
      ['score', false],
      ['score', false],
    ]);
    expect(r.ticks.length).toBe(0);
    await r.turn();
    expect(r.threads.filter((x) => x.stopped).length).toBe(1);
    await r.turn();
    expect(r.threads.every((x) => x.stopped)).toBe(true);
    r.stop();
    await box;
  });

  it('a lane taken away starts no further run, and a database that is away for a beat changes nothing', async () => {
    const r = rig([{ ok: true, missing: [], lanes: [lane({ slots: 1 })] }]);
    r.setWaiting(true);
    const box = runBox(r.deps);
    await r.turn(2);
    expect(r.ticks.length).toBe(1);
    // the beat fails: the lane stays
    r.deps.beat = async () => {
      throw new Error('away');
    };
    await r.turn(2);
    expect(r.lines.some((l) => l.step === 'box_beat')).toBe(true);
    r.ticks[0]!.done(summary({ processed: 1 }));
    await r.turn();
    expect(r.ticks.length).toBe(2);
    // the lane is taken away: its run ends and no other starts
    r.deps.beat = async () => ({ ok: true, missing: [], lanes: [] });
    await r.turn(2);
    r.ticks[1]!.done(summary({ processed: 1 }));
    await r.turn(3);
    expect(r.ticks.length).toBe(2);
    r.stop();
    await box;
  });

  it('a run that throws is waited out and the lane goes on; told to stop, the box waits for its jobs', async () => {
    const r = rig([{ ok: true, missing: [], lanes: [lane({ slots: 1 })] }]);
    r.setWaiting(true);
    const box = runBox(r.deps);
    await r.turn(2);
    r.ticks[0]!.fail(new Error('connection lost'));
    await r.turn(3);
    expect(r.lines.some((l) => l.step === 'box_run' && l.lane === 'sync')).toBe(true);
    expect(r.ticks.length).toBe(2);
    let ended = false;
    void box.then(() => {
      ended = true;
    });
    r.stop();
    await r.turn(2);
    expect(ended).toBe(false);
    r.ticks[1]!.done(summary({ processed: 1 }));
    await box;
    expect(r.ticks.length).toBe(2);
  });

  it('a thread is one slot of its lane, and a runner never goes past its number', async () => {
    const r = rig([{}]);
    r.setWaiting(true);
    const th = runThread(r.deps, lane({ lane: 'score', queues: ['orbit_score'], slots: 4, thread: true }));
    await r.turn(4);
    expect(r.ticks.length).toBe(1);
    expect(r.ticks[0]!.queues).toEqual(['orbit_score']);
    r.ticks[0]!.done(summary());
    r.stop();
    await th;

    const two = rig([{}]);
    two.setWaiting(true);
    const runner = new LaneRunner(two.deps, lane({ slots: 2 }));
    await two.turn(6);
    expect(runner.active).toBe(2);
    for (const k of two.ticks) k.done(summary());
    two.stop();
    await runner.end();
    expect(runner.active).toBe(0);
  });

  it('reads what the database answers: only lanes with queues it knows, a sane number, and nothing unless all is held', () => {
    const lanes = [
      { lane: 'sync', queues: ['orbit_sync', 'orbit_later'], slots: 99, thread: false },
      { lane: 'later', queues: ['orbit_later'], slots: 2, thread: false },
      { lane: 'Sync; drop', queues: ['orbit_sync'], slots: 2 },
      { lane: 'fast', queues: ['orbit_send'], slots: 0 },
      { lane: 'score', queues: ['orbit_score'], slots: 2, thread: true },
    ];
    expect(parseBeat({ ok: true, missing: [], lanes })).toEqual({
      ok: true,
      missing: [],
      lanes: [
        { lane: 'sync', queues: ['orbit_sync'], slots: BOX_SLOTS_MAX, thread: false },
        { lane: 'score', queues: ['orbit_score'], slots: 2, thread: true },
      ],
    });
    expect(parseBeat(JSON.stringify({ ok: true, missing: [], lanes })).lanes.length).toBe(2);
    expect(parseBeat({ ok: true, missing: ['X'], lanes })).toEqual({ ok: false, missing: ['X'], lanes: [] });
    for (const bad of [undefined, null, 'not json', 7, { lanes }]) expect(parseBeat(bad).lanes).toEqual([]);
  });
});

describe('what a worker holds', () => {
  it('is its settings by name with a short digest: the same value gives the same digest, and no value is in it', async () => {
    const values: Record<string, string> = { A_KEY: 'secret-value-one', B_KEY: 'two', EMPTY: '' };
    const a = recordingEnv((n) => values[n]);
    expect(a.env('A_KEY')).toBe('secret-value-one');
    expect(a.env('EMPTY')).toBeUndefined();
    expect(a.env('NOT_SET')).toBeUndefined();
    const held = await a.settings();
    expect(Object.keys(held)).toEqual(['A_KEY']);
    expect(held.A_KEY).toMatch(/^[0-9a-f]{8}$/);
    expect(JSON.stringify(held)).not.toContain('secret-value-one');

    const b = recordingEnv((n) => ({ ...values, B_KEY: 'two' })[n]);
    b.env('B_KEY');
    b.env('A_KEY');
    expect(await b.settings()).toEqual({ A_KEY: held.A_KEY, B_KEY: expect.stringMatching(/^[0-9a-f]{8}$/) });
    const c = recordingEnv(() => 'secret-value-two');
    c.env('A_KEY');
    expect((await c.settings()).A_KEY).not.toBe(held.A_KEY);
  });
});

describe('the box as it is shipped', () => {
  const root = join(__dirname, '../../..');
  const fn = join(root, 'supabase/functions/orbit-worker');

  it('is the worker’s own code: one bundle beside the Edge one, built by the same script', () => {
    expect(existsSync(join(fn, 'dist/box.js'))).toBe(true);
    const box = readFileSync(join(fn, 'box.ts'), 'utf8');
    expect(box).toContain("from './wire.ts'");
    expect(box).toContain('box: true');
    expect(readFileSync(join(fn, 'main.ts'), 'utf8')).toContain("from './wire.ts'");
    expect(readFileSync(join(root, 'scripts/build-functions.mjs'), 'utf8')).toContain('dist/box.js');
  });

  it('has a container that runs that bundle and a host file that rebuilds it only when the bundle changes', () => {
    const docker = readFileSync(join(fn, 'Dockerfile'), 'utf8');
    expect(docker).toContain('supabase/functions/orbit-worker/dist/box.js');
    const host = readFileSync(join(root, 'render.yaml'), 'utf8');
    expect(host).toContain('type: worker');
    expect(host).toContain('supabase/functions/orbit-worker/Dockerfile');
    expect(host).toContain('supabase/functions/orbit-worker/dist/box.js');
    // no value of a secret is ever in the host file: only numbers, versions and yes or no
    for (const line of host.split('\n').filter((l) => /^\s+value:/.test(l)))
      expect(line).toMatch(/value: ("?\d+(\.\d+)*"?|true|false)$/);
  });
});
