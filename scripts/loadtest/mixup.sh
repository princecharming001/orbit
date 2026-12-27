#!/usr/bin/env bash
# Checks that no answer reaches the wrong asker through the pooler (mixup.ts), over the same slow wire as the load test.
set -euo pipefail
. "$(dirname "$0")/env.sh"
here="$(cd "$(dirname "$0")" && pwd)"
node --input-type=module -e "
import { createRequire } from 'node:module';
const need = createRequire('$LT_ROOT/supabase/tests/package.json');
let esbuild; try { esbuild = need('esbuild'); } catch { esbuild = createRequire(need.resolve('vite'))('esbuild'); }
await esbuild.build({ entryPoints: ['$here/mixup.ts'], bundle: true, platform: 'node', format: 'esm',
  outfile: '$LT_DIR/mixup.mjs', nodePaths: ['$LT_ROOT/supabase/tests/node_modules', '$LT_ROOT/node_modules'], logLevel: 'error' });
"
LT_ONE_WAY_MS="${LT_ONE_WAY_MS:-5}" node "$here/wire.mjs" "$LT_WIRE_POOLED" "$LT_BOUNCER_PORT" & wire=$!
trap 'kill $wire 2>/dev/null || true' EXIT
sleep 0.5
SUPABASE_DB_URL="postgres://app:x@127.0.0.1:$LT_WIRE_POOLED/orbit" node "$LT_DIR/mixup.mjs"
lt_sql -Atc "select 'database connections now: ' || count(*) from pg_stat_activity where backend_type = 'client backend'"
