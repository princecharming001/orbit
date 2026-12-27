#!/usr/bin/env bash
# A private copy of Orbit's database for the load test: Postgres 17 with the live database's limits (60 connections),
# every migration applied over the same stand-ins the unit tests use, and PgBouncer in front of it set as Supabase's
# dedicated pooler is. Made-up students only; nothing here reaches the live project.
#   brew install postgresql@17 pgvector pgbouncer k6
set -euo pipefail
. "$(dirname "$0")/env.sh"
mkdir -p "$LT_DIR"
[ -f "$LT_DIR/pg/PG_VERSION" ] || initdb -D "$LT_DIR/pg" -U postgres --auth=trust -E UTF8 >/dev/null
cat > "$LT_DIR/pg/postgresql.auto.conf" <<C
port = $LT_PG_PORT
listen_addresses = '127.0.0.1'
unix_socket_directories = ''
max_connections = 60
superuser_reserved_connections = 3
shared_buffers = 256MB
effective_cache_size = 768MB
work_mem = 3500kB
random_page_cost = 1.1
jit = off
max_parallel_workers_per_gather = 1
max_worker_processes = 6
shared_preload_libraries = 'pg_stat_statements'
fsync = off
synchronous_commit = off
max_wal_size = 8GB
C
pg_ctl -D "$LT_DIR/pg" status >/dev/null 2>&1 && pg_ctl -D "$LT_DIR/pg" -m fast -w stop >/dev/null
pg_ctl -D "$LT_DIR/pg" -l "$LT_DIR/pg.log" -w start >/dev/null
psql -h 127.0.0.1 -p "$LT_PG_PORT" -U postgres -d postgres -qX -c 'drop database if exists orbit with (force)' -c 'create database orbit' 2>/dev/null
lt_sql -c "create extension vector" -c "create extension pg_stat_statements" \
  -c "alter database orbit set search_path = '\$user', public, extensions" >/dev/null
{
  cat "$LT_ROOT/supabase/tests/stubs.sql"
  for f in "$LT_ROOT"/supabase/migrations/*.sql; do
    echo "\\echo $(basename "$f")"
    perl -0pe 's/create extension if not exists (pgmq|pg_cron|pg_net)\b[^;]*;//gi' "$f"
    echo
  done
} > "$LT_DIR/schema.sql"
lt_sql -f "$LT_DIR/schema.sql" > "$LT_DIR/schema.log" 2>&1 || { tail -5 "$LT_DIR/schema.log"; exit 1; }
# the functions' own login: everything postgres owns, and not a superuser, so the reserved connections stay free
lt_sql -c "do \$\$ begin if not exists (select 1 from pg_roles where rolname = 'app') then create role app login bypassrls; end if; end \$\$" \
  -c 'grant postgres to app' -c "alter role app set plan_cache_mode = 'force_custom_plan'" >/dev/null
cat > "$LT_DIR/bouncer.ini" <<C
[databases]
orbit = host=127.0.0.1 port=$LT_PG_PORT dbname=orbit
[pgbouncer]
listen_addr = 127.0.0.1
listen_port = $LT_BOUNCER_PORT
unix_socket_dir =
auth_type = any
pool_mode = transaction
default_pool_size = ${LT_POOL:-15}
max_client_conn = 200
max_prepared_statements = 200
logfile = $LT_DIR/bouncer.log
pidfile = $LT_DIR/bouncer.pid
admin_users = postgres
C
sed -i.bak 's/^orbit = .*/& user=app/' "$LT_DIR/bouncer.ini"
[ -f "$LT_DIR/bouncer.pid" ] && kill "$(cat "$LT_DIR/bouncer.pid")" 2>/dev/null && sleep 1 || true
pgbouncer -d -q "$LT_DIR/bouncer.ini"
sleep 1
echo "database: $(lt_sql -Atc "select count(*) from pg_tables where schemaname like 'orbit%'") tables; pooler: $(psql -h 127.0.0.1 -p "$LT_BOUNCER_PORT" -U postgres -d orbit -Atqc 'select 1')"
