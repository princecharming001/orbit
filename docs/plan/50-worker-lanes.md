# Plan 50: worker lanes, so background work keeps up at 100 students

Status: **built 2026-12-24** (sections 3.1 to 3.3 and 3.5). Not built: the spread of the 10-minute syncs (3.4).
What the build changed from this draft is in section 11; where the two differ, section 11 and the code are right.
Paths: `S/` = `supabase/functions/`, `M/` = `supabase/migrations/`, `T/` = `supabase/tests/functions/`.

## 1. What is true today (measured on the live backend, 2026-12-17 to 12-24, 4 students)

A correction first: the worker is **not** one lane. Since the speed plan (`M/20270116_orbit_speed_worker_wake.sql`) up
to **three runs** can work side by side: one started by the minute timer, two woken when a job is queued
(`TICKS_MAX = 3`, `TICKS_WOKEN = 2`, `S/orbit-worker/worker.ts`). What is missing is lanes: all three runs read the same
six queues in the same order, and each run still does only one of some kinds of job.

| Measure | Value |
|---|---|
| Jobs a day | 620 to 1,390 |
| Time the worker is busy | about 42 minutes a day (3% of one run slot) |
| Jobs that ran beside another job | 23 of 6,231 (never more than two at once) |
| Database connections | 34 of 60 in use at rest; each run may hold 4 (`connectDb(url, max = 4)`) |

Per student per day, the jobs that matter for scale:

| Job | A day | Seconds each | Limit today |
|---|---|---|---|
| LinkedIn sync (`sync.linkedin`) | 37 | 8.0 | one per run; a second one closes the whole sync queue for that run |
| Scoring, CPU-heavy (`score.person/page/ties/user`, `connectors.build`, `sources.switch`) | 37 | under 1 (a full `score.user`: 142) | one per run |
| Mail check (`sync.gmail.incremental`) | 71 | 1.0 | none |
| Calendar sync | 27 | 9.7 | none |
| Company logos (`logos.user`) | 8 | 44.6 | none |
| First mail import (`sync.gmail.backfill`) | once, 30 to 200 jobs | 55 to 105 | none |

## 2. Where it breaks at 100 students

1. **One-per-run jobs.** 100 students need about 3,700 LinkedIn syncs and 3,700 heavy scoring jobs a day, 2.6 a minute
   each. A run does one of each and then stops; the next run is only certain a minute later (1,440 a day). Both fall
   behind, and mail and calendar checks wait with LinkedIn because they share its queue.
2. **Total time.** Sync alone is about 10.5 minutes a student a day: 1,050 minutes at 100, 73% of one slot before any
   first import. Logos add about 650 minutes. Three shared slots carry it only if nothing long is in the way.
3. **First imports.** One import is 30 to 200 jobs of about a minute. Twenty-five signups in a day is roughly 40 to 75
   hours of import work in the same queue as everyone's everyday mail check.
4. **Something a student is waiting on** (a send, a reply being classified) can sit behind long jobs: only two runs
   are ever woken by a queued job, and both may be inside a 100-second job.
5. **Everyone at once.** `orbit-incremental` queues every student's syncs in the same second, every 10 minutes.

## 3. The design

### 3.1 Lanes

A lane is a set of queues with its own run slots. A run is told its lane and reads only that lane's queues.

| Lane | Queues | Slots with today's database | Slots after the database is one size up |
|---|---|---|---|
| `fast` | `orbit_send`, `orbit_classify`, `orbit_cadence` | 1 | 1 |
| `sync` | `orbit_sync` | 1 (with `import`) | 1 |
| `import` | `orbit_import` (new) | shares `sync`'s slot | 2 |
| `score` | `orbit_score` | 1 (with `enrich`) | 1 |
| `enrich` | `orbit_enrich` | shares `score`'s slot | 1 |

- Today's database: 3 slots, the same number of connections as now. After the upgrade: 6 slots, at most 24 connections.
- `orbit_import` is a new queue for `sync.gmail.backfill`, `sync.gmail.fill_bodies` and `sync.contacts`, so a first
  import never delays anyone's everyday mail check. Jobs already waiting in `orbit_sync` still run: handlers go by kind.
- Queue order inside a lane stays as it is in `QUEUES`.

### 3.2 The next run starts at once, not a minute later

A run that ends while its lane still has a job due now (it stopped for a one-per-run rule, the heavy rule or its time
budget) calls the worker again for its lane as its last act, after giving its slot back. The slot count still decides
whether that call starts. Each LinkedIn sync and each heavy scoring job keeps its own fresh run, but they go back to
back: one slot then does thousands a day, not 1,440.

Two guards: a run that finished no job does not call again (the minute timer stays the safety net, so a job that
cannot start never spins), and the existing rules that set a failing job aside are untouched.

### 3.3 Waking the right lane

- `orbit.enqueue` already knows the queue: it wakes that queue's lane. The two-second wait between wakes and the
  "is a run already there" check become per lane.
- The minute timer calls every lane that has a job due (one call each); the half-hourly heartbeat stays one call.

### 3.4 Spreading the 10-minute syncs

`orbit.enqueue_incremental_syncs` gives each student a fixed delay inside the 10 minutes (from their id), so 100
students arrive evenly, not in one second. Delays over 30 seconds do not wake a run; the minute timer takes them.

### 3.5 Seeing it

`orbit.queue_lag()` returns, per queue, how many jobs are due and how long the oldest has waited. The hourly health
snapshot stores it, each run logs its lane's number at start, and the admin health view shows it. Lines to watch:
`fast` over 60 seconds, `sync` over 15 minutes, `import`, `score` and `enrich` over an hour.

## 4. Changes by file

| File | Change |
|---|---|
| `S/_shared/queue.ts` | `orbit_import` in `QUEUES`; the three kinds moved to it; `LANES` (lane to queues) and `laneOf(queue)` |
| `S/orbit-worker/worker.ts` | `runTick({ queues })` reads only those; `makeWorkerHandler` reads `lane` from the call, asks `worker_tick_start(max, lane)`, and makes the call of 3.2; slot counts from `LANE_SLOTS`, overridable by the secret `ORBIT_WORKER_SLOTS` (`fast:1,sync:1,import:2,score:1,enrich:1`) so raising them is not a deploy; `RESERVE_MS` unchanged |
| `M/20270121_orbit_worker_lanes.sql` (additive) | `pgmq.create('orbit_import')` and `orbit.queue_names()`; `worker_ticks.lane text default 'all'`; `worker_tick_start(p_max, p_lane default 'all')`; `worker_wakes` one row per lane; `call_worker(p_reason, p_lane default null)`; `wake_worker(p_queue)`; `enqueue` passes its queue; `cron_call_worker` per lane; `queue_waiting`, `queue_next_sec` take a queue list; `queue_lag()`; the spread of 3.4 |
| `S/orbit-api/health*`, admin view | the lag numbers |
| `docs/runbook-launch.md` | lanes, the slots secret, how to go back to one call |

Every new argument has a default that means "all queues, as today", so the old worker and the new SQL, or the new
worker and the old SQL, both keep working during the rollout.

## 5. Cost and speed rules

1. No new paid calls: no model, no provider. The only new work is one small HTTP call when a run hands over.
2. No new connections with today's database: 3 slots stay 3. More slots only after the upgrade.
3. A lane with nothing due is not called. An empty system costs what it costs now.
4. A run still stops at 110 seconds and still gives heavy jobs a fresh isolate (2 seconds of CPU).
5. Not in this plan, but cheaper before wider: `logos.user` (45 seconds, 8 a student a day) and the calendar sync
   (9.7 seconds, 27 a day) are the two largest costs per student and each deserves its own look.

## 6. Rollout and rollback

1. Worker first (accepts `lane`, behaves as today without it). Check a day of runs.
2. Migration (additive). The minute timer and wakes now name lanes; slots as in "today's database".
3. Watch `queue_lag` for a week at the current 4 students: nothing should change except fewer waits.
4. Before going past about 25 students: database one size up, then set `ORBIT_WORKER_SLOTS` to the right-hand column.

Going back: `cron_call_worker` and `wake_worker` call without a lane again (one statement each). Nothing is lost:
jobs stay in their queues, and a run without a lane reads all of them, `orbit_import` included.

## 7. Tests (`T/orbit-worker.test.ts`, `T/worker-lanes.test.ts`)

- A run given a lane never reads another lane's queue; a run given none reads all, the new queue too.
- Slots are counted per lane: a full `import` lane does not stop a `fast` run.
- A run stopped by the LinkedIn rule with another sync due calls the worker once for its lane; an empty lane or a run
  that finished nothing does not.
- A job queued on a lane wakes that lane only, at most once in two seconds, and not when its slots are full.
- The three import kinds go to `orbit_import`; one of them already waiting in `orbit_sync` still runs.
- 100 students' syncs are spread over the 10 minutes, each student at the same offset every time.
- A simulated day at 100 students (job counts of section 1, virtual clock): no lane's oldest job waits past its line.

## 8. Not in this plan

Changing what any job does; per-student fairness inside a lane (jobs already alternate because chains wait 5 seconds
between steps; add a rule only if `queue_lag` shows one student holding a lane); moving the worker off Edge Functions.

## 9. Decisions for the owner

- **D1. Database one size up before about 25 students** (Micro to Small: 60 to 90 connections, about $5 more a
  month; Medium is 120 connections, about $50 more; under 2 minutes of downtime, and it restarts the other products on
  this project too). Recommended: Small when the first wave is invited, Medium only if connections run short.
- **D2. When to build.** Recommended: steps 1 to 3 now. They cost nothing, change nothing visible at 4 students, and
  are the part that gates inviting people.

## 10. Build order

1. `queue.ts` lanes, `runTick({ queues })`, handler reads `lane`; tests. Deploy the worker.
2. The migration; tests on PGlite; apply; confirm runs carry a lane in `worker_ticks`.
3. The handover call of 3.2 and the per-lane wake; tests; deploy.
4. `queue_lag`, the health snapshot and the admin view.
5. The spread of 3.4.
6. Runbook. Then D1 and the slots secret when the first wave is near.

## 11. As built (2026-12-24)

| Draft | Built | Why |
|---|---|---|
| A run may hold 4 database connections | It holds 2 (`connectDb(dbUrl, 2)` in `S/orbit-worker/main.ts`) | The draft read the default, not the worker's own number |
| Today: 3 slots, `import` shares `sync`'s, `enrich` shares `score`'s | Five lanes, one slot each: at most 10 connections, 18 of 60 in use at rest | Sharing a slot made a LinkedIn sync wait behind a first import |
| Slots in code, overridden by the secret `ORBIT_WORKER_SLOTS` | Lanes are rows of `orbit_private.worker_lanes` (lane, queues, slots); each call to the worker carries its lane, queues and slots | One place to change, with an update; the worker needs no lane table of its own |
| `sync.contacts` moves to `orbit_import` | It stays in `orbit_sync` | The nightly SQL queues it there by name; two queues for one kind would defeat its dedupe key |
| `orbit.queue_lag()` and an admin view | Not built | `orbit.queue_depth()` already gives each queue's due count and oldest wait, and the hourly health snapshot stores it; `orbit_import` is in it now |
| Worker first, then the migration | Migration first, then `orbit-worker`, `orbit-api`, `orbit-notify` | The new bundles read and write `orbit_import`, which must exist; the functions of before keep working on the new SQL |
| A run hands over by an HTTP call of its own | It asks the database (`orbit.worker_chain(lane)`), which makes the call | The address and secret are already in Vault there |

**The CPU guard (found live, 2026-12-24 07:12 UTC).** Calls to the worker that overlap are served by one isolate, and
its CPU allowance is shared by everything in it. On the first night the scoring lane ran 84 heavy jobs back to back
and the isolate it shared with a mail import ran out of CPU: the import's job died (it retries by itself). So a lane
marked `cpu` (`score`, `sync`) starts its next run at once only while no other lane is at work; otherwise it waits for
the minute's call, which is what it had before lanes (`M/20270122_orbit_worker_lanes_cpu.sql`). At 4 students the
worker is idle 97% of the time, so scoring still clears in minutes (177 jobs in three and a half minutes that night).
At 100 students the other lanes are busy most of the day and scoring would be back near one a minute: the cure is
**D3, scoring in a function of its own**, so its isolates are its own.

**D3, built 2026-12-24** (`M/20270123_orbit_worker_lanes_fn.sql`, `supabase/functions/orbit-worker-score`). A lane's
row names the function it is called on (`fn`). `orbit-worker-score` is the worker's bundle under a second name with no
code of its own, and the `score` lane is called there; the `cpu` rule now looks only at lanes on the same function, so
scoring runs back to back whatever else is at work. No worker code changed. The cost: every `orbit-worker` deploy is
two deploys from the same commit. Going back is `update orbit_private.worker_lanes set fn = 'orbit-worker' where lane
= 'score'`. If the scoring function does not answer, the minute's call also goes to the shared worker once scoring's
work has been due ten minutes, so the lane is never worse off than before.

**The LinkedIn sync has the same limit, and plan 51 is the answer.** (Written before plan 51:) `sync` is a `cpu` lane on the shared worker, so beside busy
lanes it does one LinkedIn sync a minute: 1,440 a day, which at 37 a student a day is about 39 students. Before
then, either give it a function of its own the same way (one more deploy a time, one row to change) or spread the
10-minute syncs (3.4), which lowers what it needs at any one moment but not the total.

Going back is one statement, `update orbit_private.worker_lanes set slots = 0`: every call then names no lane and reads
every queue, three runs at most, as before. `docs/runbook-launch.md` (section 2) has the statements.

Still open: **D1** now only matters for more than one first import at a time (`slots = 2` on `import`) and for the
API's own connections as students grow; the lanes themselves fit today's database. **3.4** (spreading the 10-minute
syncs) is worth building before about 25 students.

**After this plan: [plan 51](51-always-on-worker.md), the always-on worker.** One run at a time a function is as far
as Edge Functions go; the box runs the same lanes with many jobs side by side, and these lanes stay as its fallback.
