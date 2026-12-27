# Shared settings of the load test: everything runs on this computer, on ports and in a folder of its own.
export LC_ALL="${LC_ALL:-$([ "$(uname)" = Darwin ] && echo en_US.UTF-8 || echo C.UTF-8)}"
export LT_DIR="${LT_DIR:-${TMPDIR:-/tmp}/orbit-loadtest}"
export LT_PG_PORT=55432 LT_BOUNCER_PORT=56543 LT_WIRE_DIRECT=55433 LT_WIRE_POOLED=6543 LT_API_PORT=55800
# Homebrew's on a Mac, Debian's on a GitHub runner
if command -v brew >/dev/null && [ "$(uname)" = Darwin ]; then PG17="$(brew --prefix postgresql@17)/bin"; else PG17=/usr/lib/postgresql/17/bin; fi
export PATH="$PG17:$PATH"
LT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export LT_ROOT
lt_sql() { psql -h 127.0.0.1 -p "$LT_PG_PORT" -U postgres -d orbit -v ON_ERROR_STOP=1 -qX "$@"; }
