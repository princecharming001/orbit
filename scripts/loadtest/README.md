# Load test: 500 students with Orbit open at once

A private copy of Orbit on one computer: the real `orbit-api` bundle, every migration, a Postgres with the live
database's limits (60 connections) and PgBouncer set as Supabase's dedicated pooler is. The students, their people and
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
