# Load test: 500 students with Orbit open at once

A private copy of Orbit on one computer: the real `orbit-api` bundle, every migration, a Postgres with the live
database's limits (60 connections) and PgBouncer set as the live pooler behaves: 15 connections, no prepared statements kept. The students, their people and
their messages are made up. Nothing here calls Claude, Google or LinkedIn, and nothing reaches the live project:
Supabase does not allow load tests against hosted projects.

    brew install postgresql@17 pgvector pgbouncer k6
    export LT_DIR=~/orbit-loadtest             # where the private database lives (about 5 GB)
    bash scripts/loadtest/setup.sh             # database and pooler, about 10 seconds
    bash scripts/loadtest/seed.sh              # 500 students, several minutes; once
    bash scripts/loadtest/run.sh pooled        # one minute; `direct` is how it was before the pooler
    bash scripts/loadtest/mixup.sh             # no answer may reach the wrong asker through the pooler
    bash scripts/loadtest/stop.sh              # stops the database and the pooler

`run.sh` prints the requests, the failures, how long answers took, how many database connections were open, and the
statements the database spent the most time on (`pages_read` is the work of one call, the same on a busy computer).
`LT_STUDENTS`, `LT_SERVERS` (function instances), `LT_RAMP` and `LT_HOLD` change the size. Close other heavy programs
first: their work shows up in the times.

- `students.js`: what a student does, in the live site's own mix of requests.
- `wire.mjs`: the distance between Orbit's functions and its database, 30 ms each way.
- `seed.sql`: one student, 1,000 people for most and 5,000 for one in twelve.

## What it found (December 27 2026, 500 students, 24 function copies)

| | Before (direct) | After (pooler, one trip) |
| --- | --- | --- |
| Requests that failed because of Orbit | 1,285 of 2,311 | 0 of 3,164 |
| Typical answer, and the slowest 1% | | 0.19 s, 0.39 s |
| Database connections, of 60 | 58, and refused | 16, at most 6 busy |
| Answers with another student's data | 0 | 0 |

With 24 students and nothing queueing, opening Orbit took 1.4 s directly and 0.2 s this way.

- The live pooler keeps no prepared statements, though Supabase's docs say it does. The first copy here did, so the
  test passed and the first go-live failed within minutes ("prepared statement does not exist", hanging requests) and
  was rolled back. `setup.sh` now sets `max_prepared_statements = 0`; leave it so.
- Turning prepared statements off was not enough: postgres.js then asks for the types of the values before every
  statement, and each one held a connection for that extra trip. 755 of 1,170 requests failed with the database idle.
  `inOneTrip` in `functions/_shared/db.ts` sends the whole statement at once.
- The second go-live crashed whole function instances (503). postgres.js cancels a write timer that Supabase's runtime
  then fires anyway; Deno here cancels it, so this load test could not show it. `db.ts` ignores the empty write that
  follows, `functions/db-pooler.test.ts` reproduces it, and a run with `globalThis.clearImmediate = () => {}` loaded
  before the bundle crashed every instance before the fix and none after (500 students, 3,164 requests, 0 failed).
  So this test proves the load, not the runtime: check a change to `db.ts` on Supabase before deploying it.
- A page of ties read 14,529 database pages and now 2,044, a person's addresses 4,527 and now 897. Postgres expected the
  hidden-source test to leave few rows, so it read all of a student's to send 500 (`tables.ts`): write a filter most rows
  pass so that Postgres expects them to.
- Friend suggestions: 151,734 to 5,399 at worst. The student's own contacts were worked out again for every other
  student (`friendsDiscover.ts`).
