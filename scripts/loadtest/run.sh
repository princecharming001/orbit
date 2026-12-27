#!/usr/bin/env bash
# One run of the load test: run.sh direct|pooled [name]. Starts LT_SERVERS copies of the real orbit-api bundle, the way
# Supabase starts instances of it, runs students.js against them, and prints what the database did meanwhile.
set -euo pipefail
. "$(dirname "$0")/env.sh"
here="$(cd "$(dirname "$0")" && pwd)"
how="${1:-pooled}"; name="${2:-$how}"
export LT_NAME="$name" LT_SERVERS="${LT_SERVERS:-24}" LT_STUDENTS="${LT_STUDENTS:-500}"
export LT_SESSION_SECRET="load test only: never a real secret, never used live"
port=$([ "$how" = direct ] && echo "$LT_WIRE_DIRECT" || echo "$LT_WIRE_POOLED")
pids=()
stop() { [ ${#pids[@]} -gt 0 ] && kill "${pids[@]}" 2>/dev/null || true; }
trap stop EXIT
node "$here/wire.mjs" "$LT_WIRE_DIRECT" "$LT_PG_PORT" "$LT_WIRE_POOLED" "$LT_BOUNCER_PORT" & pids+=($!)
sleep 0.5
# the pooled wire listens on 6543, the port Orbit knows a pooler by (functions/_shared/db.ts)
url="postgres://app:x@127.0.0.1:$port/orbit"
for i in $(seq 0 $((LT_SERVERS - 1))); do
  DENO_SERVE_ADDRESS="tcp:127.0.0.1:$((LT_API_PORT + i))" SUPABASE_DB_URL="$url" \
    ORBIT_SESSION_SECRET="$LT_SESSION_SECRET" \
    deno run --no-config --no-lock --allow-net=127.0.0.1 --allow-env --allow-read "${LT_BUNDLE:-$LT_ROOT/supabase/functions/orbit-api/dist/index.js}" \
    >>"$LT_DIR/api-$name.log" 2>&1 & pids+=($!)
done
for i in $(seq 0 $((LT_SERVERS - 1))); do
  for _ in $(seq 60); do nc -z 127.0.0.1 $((LT_API_PORT + i)) 2>/dev/null && break; sleep 0.25; done
done
lt_sql -c 'select pg_stat_statements_reset()' -c 'select pg_stat_reset()' >/dev/null
( while sleep 1; do lt_sql -Atc "select count(*) filter (where backend_type = 'client backend'), count(*) filter (where state = 'active') from pg_stat_activity" 2>/dev/null || echo 'full|full'; done ) >"$LT_DIR/$name.conns" & pids+=($!)
k6 run --quiet --no-usage-report "$here/students.js" 2>"$LT_DIR/$name.k6.log" || true
awk -F'|' '$1+0>m{m=$1+0} $2+0>a{a=$2+0} /full/{f++} END{print "database connections at most " m " of 60, busy at once at most " a (f ? ", refused even ours " f " times" : "")}' "$LT_DIR/$name.conns"
lt_sql -Atc "select 'database work: ' || round((sum(total_exec_time + total_plan_time) / 1000)::numeric, 1) || ' s in all' from pg_stat_statements"
lt_sql -P pager=off -c "select calls, round((total_exec_time/1000)::numeric, 1) as total_s, round(mean_exec_time::numeric, 1) as each_ms, round(max_exec_time::numeric) as worst_ms, round((shared_blks_hit + shared_blks_read)::numeric / calls) as pages_read, rows, coalesce(substring(query from 'from orbit\.[a-z_]+ t'), left(regexp_replace(query, '\s+', ' ', 'g'), 90)) as statement from pg_stat_statements order by total_exec_time desc limit 14"
python3 - "$LT_DIR/api-$name.log" <<'P' || true
import json,sys,collections
c=collections.Counter()
for l in open(sys.argv[1],errors='ignore'):
    try: d=json.loads(l)
    except Exception: continue
    if d.get('status')=='exception' or 'error' in d: c[(d.get('route'),d.get('error'),(d.get('error_message') or '')[:80])]+=1
for k,n in c.most_common(8): print('server error',n,*k)
P
