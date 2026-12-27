# Plan 51: the always-on worker, so background work keeps up at 1,000 students

Status: **built 2026-12-24, not running yet.** The code and the host file are on `main`, and the Edge worker is
deployed with the shared wiring. Two owner steps are left (section 6): apply the migration, then start a box.
Nothing changes until a box is started.
Paths: `S/` = `supabase/functions/`, `M/` = `supabase/migrations/`, `T/` = `supabase/tests/functions/`.

## 1. What was measured (live, the week to 2026-12-24, 4 students)

Minutes of background work a student a day, real runs only (jobs that died with an isolate are left out: they were
bookkeeping, not work):

| Job | A day | Seconds each | Minutes a day | Lane |
|---|---|---|---|---|
| Company logos (`logos.user`) | 5.7 | 44 (mostly paced waits on LinkedIn) | 4.2 | enrich |
| LinkedIn sync | 27 | 8.1 | 3.7 | sync |
| Mail check | 71 | 1.0 | 1.2 | sync |
| Scoring, comments | about 60 | under 2, a few longer | 1.6 | score |
| Everything else | about 45 | short | under 1 | all |
| **All** | **about 210 jobs** | | **about 11.5** | |

At 1,000 students: about 210,000 jobs and 11,500 minutes a day, which is 8 runs busy around the clock (sync 3.5,
enrich 3.3, score 1.1), more in the busy hours, plus first mail imports.

## 2. Why the lanes of plan 50 stop short

Supabase's limit, from its own page on Edge Function limits: "Maximum CPU time 2s: the amount of actual time spent on
the CPU per worker." Per worker, not per job: every call an isolate is serving draws on the same 2 seconds, and when
they are gone everything in it dies (2026-12-24 07:12 UTC, a mail import beside back-to-back scoring). So a function
is safe with one run at a time. One run of `sync` is 1,440 minutes a day against 5.1 a student: about 280 students
with a function of its own, about 39 beside busy lanes as it is today. A thousand would need a function a slot,
some twenty of them, each a deploy. That is the wrong tool.

## 3. The design

The same worker code as a process that stays up ("the box"): `S/orbit-worker/box.ts`, bundled to `dist/box.js`, run
by Deno in a small container. No CPU allowance, no wall clock limit, many jobs side by side in one process.

- **One wiring.** `S/orbit-worker/wire.ts` turns the environment and the database into the handlers. The Edge entry
  (`main.ts`) and the box both start there, so a job is given the same things in both.
- **Lanes, again.** The box runs each lane of `orbit_private.worker_lanes` with `box_slots` jobs side by side
  (`fast` 2, `sync` 6, `import` 3, `score` 2, `enrich` 5: the averages of section 1 and about as many again).
  `score` is CPU, so each of its slots is a thread of its own (`box_thread`); the others wait on providers and share
  the main thread.
- **A run in the box** (`runTick({ box: true })`) has no isolate to protect: heavy jobs and LinkedIn syncs follow
  each other in one run, and messages are read one at a time so the runs of a lane share its jobs evenly.
- **Looking for work.** Each lane is looked at every 2 seconds (1 second for the lane that sends) with one small
  query, only while it has a free slot. Work due starts one more run a look, up to the lane's number; a run that
  finds nothing ends. An idle box costs about three small queries a second.
- **Who is in charge.** The box calls `orbit.worker_box_beat` every 15 seconds. While a box has been heard in the
  last minute, `orbit.call_worker` makes no call for a lane with `box_slots > 0`: not the minute's, not a queued
  job's, not a run's hand-over. When none has been heard the calls go out again. The Edge worker is the fallback
  with nothing to switch, and stopping the box is the rollback.
- **The same settings, checked.** A provider whose key is missing ends its jobs as skipped, so a box with a secret
  missing or mistyped would quietly drop work. Each worker records the name of every setting it read and 8 hex
  digits of `sha256(name:value)`; the Edge worker writes its list when an isolate starts
  (`orbit.worker_edge_settings`), and a box that lacks a name or holds another digest is told which and runs
  nothing. `SUPABASE_*` are compared by presence (the box reaches the database through the pooler), and the
  scheduler's secret is the Edge worker's alone. No value leaves either worker.
- **Late work.** A lane the box runs whose work has been due ten minutes is also given a run a minute on the Edge
  worker (`reason: late`), whatever the box is doing.
- **Stopping.** On SIGTERM the box starts no further job, waits for the ones at work (100 seconds), says goodbye
  (`orbit.worker_box_bye`, so the Edge worker takes over at once) and leaves. A job cut short is run again, as after
  an isolate's death today.

## 4. Changes by file

| File | Change |
|---|---|
| `S/orbit-worker/wire.ts` (new) | the wiring that was `main.ts`, and `recordingEnv` |
| `S/orbit-worker/main.ts` | starts from `wire.ts`; writes the Edge worker's settings list |
| `S/orbit-worker/worker.ts` | `runTick` takes `box` and `stop`; nothing else changes |
| `S/orbit-worker/boxLoop.ts` (new) | the loop: beat, lanes, runs, threads; no Deno in it, so it is tested under Node |
| `S/orbit-worker/box.ts` (new) | the Deno entry: environment, signals, threads, the port |
| `S/orbit-worker/Dockerfile`, `render.yaml` (new) | the container and the host file |
| `scripts/build-functions.mjs` | builds `dist/box.js` beside `dist/index.js` |
| `M/20270125_orbit_worker_box.sql` (additive) | `box_slots`, `box_thread`, `orbit_private.worker_boxes`, the four functions, and `call_worker` and `cron_call_worker` standing aside for a live box |
| `T/worker-box.test.ts` (new) | 25 tests: the switch in SQL, a run in the box, the loop, the settings check |
| `docs/runbook-launch.md` | section 2, "The always-on worker" |

## 5. What it costs

One small always-on machine (Render's `standard` worker in `render.yaml`; a smaller one carries today's load). No
new provider calls. Database connections: 18 for the box and two a scoring thread, through the transaction pooler.
Deploys: the host rebuilds the box when `dist/box.js` changes on `main`; the two Edge deploys stay as they are.

## 6. Turning it on (owner, once)

1. Apply `M/20270125_orbit_worker_box.sql` (additive; Supabase asks its owner to confirm it). Until then the Edge
   worker's report of its settings finds no function and is dropped, which changes nothing else. A minute or two
   after, the first query of step 3 returns names.
2. Render: New, Blueprint, this repository. It reads `render.yaml`.
3. Give it `SUPABASE_DB_URL` (Supabase, Connect, Transaction pooler, port 6543), `SUPABASE_URL`,
   `SUPABASE_SERVICE_ROLE_KEY`, and each setting the Edge worker holds:
   `select jsonb_object_keys(settings) from orbit_private.worker_boxes where id = 'edge' order by 1;`
4. Check: `select id, now() - seen_at, running, missing from orbit_private.worker_boxes where id <> 'edge';`
   `missing` empty means it has taken its lanes. A name there means that setting is absent or differs.

Not verified before a host exists: the box running real jobs against the real database. Its start, its log, its
port, its clean stop and its thread mechanism were run under Deno on a laptop; the loop and the SQL are under test.
The first start should be watched: job runs in `orbit.job_runs` staying `ok`, and no rise in dead letters.

## 7. Before 1,000 students, besides the box (owner)

- **Database size.** Micro today (60 connections, 30 in use at rest). About 36 MB a student today suggests roughly
  36 GB at 1,000 (an estimate from 4 students). A larger size before a few hundred students.
- **Orbit in a project of its own.** It shares one Supabase project with other apps: a size change restarts all of
  them, and one app's load is the others' problem.
- **The API's connections.** Done December 27 2026: every function goes through the dedicated pooler, at an address
  worked out from `SUPABASE_DB_URL` (`_shared/db.ts`). `scripts/loadtest` runs 500 students against a private copy.
- Not servers, but gates all the same: Google's verification for reading Gmail (plan 12, F2), and Unipile's price a
  connected LinkedIn account (plan 34).

## 8. Not in this plan

Moving the database, sign-in or the API off Supabase: none of them is near a limit, and the box removes the one
that was. Retiring `orbit-worker-score` and the lanes' Edge runs: they are the fallback.
