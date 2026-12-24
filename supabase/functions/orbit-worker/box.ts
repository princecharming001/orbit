/**
 * The always-on worker (plan 51): the same handlers as the Edge worker, as a process that stays up. Run with Deno:
 *
 *   deno run --allow-net --allow-env --allow-read --allow-sys dist/box.js
 *
 * It needs the settings the Edge worker has (docs/runbook-launch.md lists them), with SUPABASE_DB_URL set to the
 * transaction pooler's address (port 6543). It asks the database which lanes to run (orbit.worker_box_beat) and
 * runs nothing while a setting is missing. Stopping it (SIGTERM) lets the jobs at work finish and hands the lanes
 * back to the Edge worker. Bundled into dist/box.js by scripts/build-functions.mjs.
 */
import type { QueueName } from '../_shared/queue.ts';
import { type BoxDeps, type BoxLane, type BoxThread, runBox, runThread, why } from './boxLoop.ts';
import { wireWorker } from './wire.ts';
import { runTick } from './worker.ts';

const getEnv = (name: string) => Deno.env.get(name) || undefined;
const out = (line: Record<string, unknown>) =>
  console.log(JSON.stringify({ ts: new Date().toISOString(), fn: 'orbit-box', ...line }));

// a thread of this same file runs one slot of a CPU lane; the main thread tells it which
const scope = globalThis as unknown as {
  name?: unknown;
  postMessage?: (m: unknown) => void;
  close?: () => void;
  onmessage?: ((e: MessageEvent) => void) | null;
};
const isThread = typeof scope.name === 'string' && scope.name.startsWith('orbit-lane:');

let stopping = false;
let exitCode = 0;
const sleepers = new Set<() => void>();
const stopNow = () => {
  stopping = true;
  for (const done of [...sleepers]) done();
};
/** waits, and returns early once the process is stopping */
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    if (stopping) return resolve();
    const done = () => {
      clearTimeout(timer);
      sleepers.delete(done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    sleepers.add(done);
  });

const number = (name: string, fallback: number, max: number) => {
  const v = Number(getEnv(name));
  return Number.isInteger(v) && v > 0 ? Math.min(max, v) : fallback;
};

/** What the loop needs, on `connections` database connections. */
async function deps(connections: number) {
  const w = await wireWorker(getEnv, connections);
  if (!w.db) {
    out({ step: 'box_start', status: 'unconfigured', missing: ['SUPABASE_DB_URL'] });
    Deno.exit(1);
  }
  const db = w.db;
  const base: Omit<BoxDeps, 'beat'> = {
    waiting: async (queues) =>
      (await db.sql<{ w: boolean }>`select orbit.queue_waiting(${[...queues]}::text[]) as w`)[0]?.w === true,
    tick: (queues: readonly QueueName[], stop) =>
      runTick({
        db,
        log: w.log,
        handlers: w.handlers,
        queues,
        budgetMs: w.budgetMs,
        ownerId: w.ownerId,
        box: true,
        stop,
      }),
    sleep,
    log: out,
    stopped: () => stopping,
  };
  return { w, db, base };
}

if (isThread) {
  // one slot of a CPU lane: started with its lane, stopped by a message
  scope.onmessage = (e: MessageEvent) => {
    const m = (e.data ?? {}) as { type?: string; lane?: BoxLane };
    if (m.type === 'stop') stopNow();
    if (m.type === 'start' && m.lane) {
      const lane = m.lane;
      deps(2)
        .then(({ base }) => runThread({ ...base, beat: async () => ({}) }, lane))
        .catch((err) => out({ step: 'box_thread', lane: lane.lane, error: why(err) }))
        .finally(() => {
          scope.postMessage?.({ type: 'done' });
          scope.close?.();
        });
    }
  };
} else {
  const id = (
    getEnv('ORBIT_BOX_ID') ??
    getEnv('RENDER_INSTANCE_ID') ??
    `box-${crypto.randomUUID().slice(0, 8)}`
  )
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 64);
  const build = (getEnv('ORBIT_BOX_BUILD') ?? getEnv('RENDER_GIT_COMMIT') ?? '').slice(0, 12) || undefined;
  // one connection a job at work in this thread, and two to spare for the beat and the looks
  const { w, db, base } = await deps(number('ORBIT_BOX_DB_CONNECTIONS', 18, 40));
  const settings = await w.settings();
  // how long a stopping box waits for its jobs before it leaves them to be run again
  const drainMs = number('ORBIT_BOX_DRAIN_SECONDS', 100, 280) * 1000;

  const thread = (lane: BoxLane): BoxThread => {
    const t = new Worker(import.meta.url, { type: 'module', name: `orbit-lane:${lane.lane}` });
    let ended: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      ended = resolve;
    });
    t.onmessage = (e: MessageEvent) => {
      if ((e.data as { type?: string } | undefined)?.type === 'done') ended();
    };
    t.onerror = (e) => {
      // a thread that died: the box finishes what it has and leaves, and the host starts it again whole
      e.preventDefault?.();
      out({ step: 'box_thread', lane: lane.lane, status: 'died' });
      exitCode = 1;
      ended();
      stopNow();
    };
    t.postMessage({ type: 'start', lane });
    return {
      stop: async () => {
        t.postMessage({ type: 'stop' });
        await Promise.race([done, new Promise<void>((r) => setTimeout(r, drainMs))]);
        t.terminate();
      },
    };
  };

  for (const sig of ['SIGTERM', 'SIGINT'] as const) Deno.addSignalListener(sig, stopNow);
  // some hosts want a port answered; an uptime check can use it too
  const port = Number(getEnv('PORT'));
  if (Number.isInteger(port) && port > 0) Deno.serve({ port }, () => new Response('ok'));

  out({ step: 'box_start', status: 'ok', id, build, settings: Object.keys(settings).length });
  const leave = async (code: number) => {
    await db.sql`select orbit.worker_box_bye(${id}::text)`.catch(() => undefined);
    out({ step: 'box_stop', id });
    Deno.exit(code);
  };
  // a box told to stop that is still at work after the drain time leaves anyway: its jobs are run again elsewhere
  const forced = (async () => {
    while (!stopping) await sleep(60_000);
    await new Promise<void>((r) => setTimeout(r, drainMs + 5_000));
    await leave(1);
  })();
  await Promise.race([
    runBox({
      ...base,
      thread,
      beat: async (running) =>
        (
          await db.sql<{ b: unknown }>`select orbit.worker_box_beat(${id}::text, ${build ?? null}::text,
            ${JSON.stringify(settings)}::jsonb, ${running}::int) as b`
        )[0]?.b,
    }),
    forced,
  ]);
  await leave(exitCode);
}
