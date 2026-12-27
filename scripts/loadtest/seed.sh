#!/usr/bin/env bash
# Fills the private database with made-up students (LT_STUDENTS, 500), four at a time.
set -euo pipefail
. "$(dirname "$0")/env.sh"
here="$(cd "$(dirname "$0")" && pwd)"
students="${LT_STUDENTS:-500}"
one() { for u in $(seq "$1" 4 "$students"); do echo "\\set u $u"; echo "\\i $here/seed.sql"; done | lt_sql >/dev/null; }
one 1 & a=$!; one 2 & b=$!; one 3 & c=$!; one 4 & d=$!
wait $a; wait $b; wait $c; wait $d
lt_sql -c 'vacuum analyze' 2>/dev/null
lt_sql -Atc "select 'students ' || (select count(*) from orbit.users) || ', people ' || (select count(*) from orbit.people)
  || ', ties ' || (select count(*) from orbit.ties) || ', messages ' || (select count(*) from orbit.messages)
  || ', size ' || pg_size_pretty(pg_database_size('orbit'))"
