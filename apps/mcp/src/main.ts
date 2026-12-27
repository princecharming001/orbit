/**
 * Orbit's connector, as it runs in production (render.yaml, docs/runbook-launch.md): reads the environment and serves
 * http.ts. The secrets are the ones the rest of Orbit uses, read from its database when they are not set here, except
 * the keys of anything that charges by the call: this server never holds those.
 */

import { noSpendEnv, noSpendFetch } from '../../../supabase/functions/_shared/connect/noSpend.ts';
import { CLICKS_IDLE_SEC, connectDb } from '../../../supabase/functions/_shared/db.ts';
import { targetLimitsFrom } from '../../../supabase/functions/_shared/linkedinTargets.ts';
import { sqlTake } from '../../../supabase/functions/_shared/ratelimit.ts';
import { providerSecret, resolveSecret } from '../../../supabase/functions/_shared/secrets.ts';
import { agentEnvWithSecrets } from '../../../supabase/functions/_shared/services.ts';
import { offeredSources } from '../../../supabase/functions/_shared/sources/states.ts';
import { sha256Hex } from './db.ts';
import type { Deps } from './deps.ts';
import { makeHttp } from './http.ts';
import { warmIndexes } from './network/world.ts';
import { watch } from './watch.ts';

const env = (name: string) => process.env[name] || undefined;
const need = (name: string): string => {
  const v = env(name);
  if (!v) {
    console.error(JSON.stringify({ step: 'start', error: `${name} is not set` }));
    process.exit(1);
  }
  return v;
};
const log = (line: Record<string, unknown>) =>
  console.log(JSON.stringify({ ts: new Date().toISOString(), service: 'mcp', ...line }));

const supabaseUrl = need('SUPABASE_URL').replace(/\/+$/, '');
// the same value the other servers mix in, so a daily limit counts what the student does here and in the app together
const salt = env('ORBIT_LOG_SALT') ?? need('SUPABASE_SERVICE_ROLE_KEY').slice(-16);
const db = connectDb(need('SUPABASE_DB_URL'), Number(env('ORBIT_MCP_DB_CONNECTIONS')) || 10, CLICKS_IDLE_SEC);

const [stored, sessionSecret, unipileKey, unipileBase, redirectUri, ownerId] = await Promise.all([
  agentEnvWithSecrets(env, db),
  resolveSecret(env, db, 'ORBIT_SESSION_SECRET', 'orbit_session_secret'),
  providerSecret(env, db, 'UNIPILE_API_KEY'),
  providerSecret(env, db, 'UNIPILE_BASE_URL'),
  providerSecret(env, db, 'ORBIT_GOOGLE_REDIRECT_URI'),
  providerSecret(env, db, 'ORBIT_OWNER_ID'),
]);
if (!sessionSecret) {
  log({ step: 'start', error: 'no session secret' });
  process.exit(1);
}

const extraSources = offeredSources(env('ORBIT_EXTRA_SOURCES'));
const working = new Set<Promise<unknown>>();
const refused = (host: string) => log({ step: 'spend_refused', host });

const deps: Deps = {
  db,
  url: (env('ORBIT_CONNECT_URL') ?? 'https://mcp.tryorbit.today').replace(/\/+$/, ''),
  appUrl: (env('ORBIT_APP_URL') ?? 'https://tryorbit.today').replace(/\/+$/, ''),
  cookieSecret: await sha256Hex(`orbit-connect-cookies:${sessionSecret}`),
  api: {
    sessionSecret,
    unipileKey,
    unipileBase,
    googleClientId: env('ORBIT_GOOGLE_CLIENT_ID'),
    googleClientSecret: env('ORBIT_GOOGLE_CLIENT_SECRET'),
    googleRedirectUri: redirectUri ?? `${supabaseUrl}/functions/v1/orbit-api/auth/google/callback`,
    functionsUrl: `${supabaseUrl}/functions/v1`,
    ownerId,
    extraSources,
  },
  agent: {
    env: noSpendEnv({ ...stored, linkedinTarget: targetLimitsFrom(env), extraSources }),
    fetch: noSpendFetch(fetch, refused),
  },
  ownerId,
  take: sqlTake(db),
  salt,
  now: () => new Date(),
  behind: (p) => {
    const kept: Promise<unknown> = p
      .catch((e) => log({ step: 'behind_error', error: e instanceof Error ? e.name : 'error' }))
      .finally(() => working.delete(kept));
    working.add(kept);
  },
  openaiChallenge: env('ORBIT_OPENAI_CHALLENGE'),
  log,
};

process.on('unhandledRejection', (e) =>
  log({ step: 'unhandled', error: e instanceof Error ? e.name : 'error' }),
);

const server = makeHttp(deps);
// longer than the load balancer keeps a connection, so it never hands a request to one this side just closed
server.keepAliveTimeout = 120_000;
server.headersTimeout = 125_000;
warmIndexes();
const port = Number(env('PORT')) || 8787;
server.listen(port, () => log({ step: 'listening', port }));
const unwatch = watch(deps);

/** A new version is starting: take no more requests, finish what was begun (a batch of messages may be going out). */
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  log({ step: 'stopping', working: working.size });
  unwatch();
  server.close();
  server.closeIdleConnections();
  const until = Date.now() + 280_000;
  while (working.size && Date.now() < until)
    await Promise.race([Promise.allSettled([...working]), new Promise((r) => setTimeout(r, 1_000))]);
  process.exit(0);
}
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
