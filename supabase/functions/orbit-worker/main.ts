/**
 * orbit-worker entry: called by pg_cron every minute and by a job due now (orbit.call_worker), with the x-orbit-cron header.
 * Bundled into dist/index.js by scripts/build-functions.mjs. Deploy with verify_jwt off.
 */

import { wireWorker } from './wire.ts';
import { makeWorkerHandler, runTick } from './worker.ts';

const runtime = typeof EdgeRuntime !== 'undefined' ? EdgeRuntime : undefined;
// two database connections a run (plan 50): the lanes together decide Orbit's share of them
const w = await wireWorker((name) => Deno.env.get(name) || undefined, 2);
// Plan 51: what this worker holds, by name and a short digest, so an always-on worker is checked against it before
// it may take a lane. Written only when it differs from what is there; a failure here never stops the worker.
if (w.db) {
  const db = w.db;
  w.settings()
    .then((s) => db.sql`select orbit.worker_edge_settings(${JSON.stringify(s)}::jsonb)`)
    .catch(() => undefined);
}

Deno.serve(
  makeWorkerHandler({
    cronSecret: w.cronSecret,
    db: w.db,
    tick: (db, lane) =>
      runTick({
        db,
        log: w.log,
        handlers: w.handlers,
        // plan 50: a call that names a lane reads that lane's queues only
        queues: lane?.queues,
        budgetMs: w.budgetMs,
        // a student's jobs run only while they are a member; the owner always is
        ownerId: w.ownerId,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      }),
    limitTicks: true,
    waitUntil: runtime ? (p) => runtime.waitUntil(p) : undefined,
    log: w.log,
  }),
);
