#!/usr/bin/env bash
# Stops the private database and pooler setup.sh started. The data stays in LT_DIR.
set -euo pipefail
. "$(dirname "$0")/env.sh"
[ -f "$LT_DIR/bouncer.pid" ] && kill "$(cat "$LT_DIR/bouncer.pid")" 2>/dev/null || true
pg_ctl -D "$LT_DIR/pg" -m fast -w stop
