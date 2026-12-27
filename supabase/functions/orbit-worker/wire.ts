/**
 * The worker's wiring: its environment and database turned into the handlers a run needs. The Edge entry (main.ts)
 * and the always-on worker (box.ts, plan 51) both start here, so the two never differ in what a job is given.
 */
import { batchFlagOn, makeClaude } from '../_shared/claude.ts';
import { sha256Hex } from '../_shared/crypto.ts';
import { connectDb, type Db } from '../_shared/db.ts';
import { googleTokenSource } from '../_shared/google.ts';
import { type Logger, makeLogger } from '../_shared/http.ts';
import { targetLimitsFrom } from '../_shared/linkedinTargets.ts';
import { providerSecret, resolveSecret } from '../_shared/secrets.ts';
import { agentEnvWithSecrets, makeMailer } from '../_shared/services.ts';
import { xConfigFromEnv } from '../_shared/social/x/config.ts';
import { offeredSources } from '../_shared/sources/states.ts';
import { sqlVault } from '../_shared/vault.ts';
import { DEFAULT_COST_THRESHOLDS } from './handlers/cost.ts';
import type { HandlerDeps } from './handlers/deps.ts';
import { parkDays } from './handlers/unipile.ts';
import { DEFAULT_BUDGET_MS, defaultHandlers, type JobHandler } from './worker.ts';

export type Env = (name: string) => string | undefined;

export interface Wired {
  db: Db | undefined;
  log: Logger;
  handlers: Record<string, JobHandler>;
  ownerId: string | undefined;
  budgetMs: number;
  cronSecret: string | undefined;
  /** every setting read while wiring that is set here: its name, and 8 hex digits of sha256(name:value) */
  settings: () => Promise<Record<string, string>>;
}

/** Remembers each name asked for and the value found, so two workers can be told apart without a value leaving. */
export function recordingEnv(get: Env): { env: Env; settings: () => Promise<Record<string, string>> } {
  const seen = new Map<string, string>();
  return {
    env: (name) => {
      const v = get(name) || undefined;
      if (v !== undefined) seen.set(name, v);
      return v;
    },
    settings: async () => {
      const out: Record<string, string> = {};
      for (const name of [...seen.keys()].sort())
        out[name] = (await sha256Hex(`${name}:${seen.get(name)}`)).slice(0, 8);
      return out;
    },
  };
}

/** @param connections the most database connections this worker holds at once */
export async function wireWorker(get: Env, connections: number, connect = connectDb): Promise<Wired> {
  const { env, settings } = recordingEnv(get);
  const dbUrl = env('SUPABASE_DB_URL');
  const budget = Number(env('ORBIT_WORKER_BUDGET_MS'));
  const salt = env('ORBIT_LOG_SALT') ?? ((env('SUPABASE_SERVICE_ROLE_KEY') ?? '').slice(-16) || 'orbit');
  const log = makeLogger(salt);
  const db = dbUrl ? connect(dbUrl, connections) : undefined;
  // the agent features' keys (Claude, Exa, ...): a function secret, else the copy in orbit_private.secrets
  // plan 43 §3.1: the optional sources the owner offers, read once; unset is none and nothing changes
  const offered = offeredSources(env('ORBIT_EXTRA_SOURCES'));
  const xCfg = xConfigFromEnv(env);
  // the swarm limit on LinkedIn reads aimed at one person: ORBIT_LINKEDIN_TARGET_ACCOUNTS_PER_DAY (3) accounts a day,
  // ORBIT_LINKEDIN_TARGET_GAP_SECONDS (1200) between two of them
  const linkedinTarget = targetLimitsFrom(env);
  const agentEnv = {
    ...(await agentEnvWithSecrets(env, db)),
    extraSources: offered,
    x: xCfg,
    linkedinTarget,
  };
  const cronSecret = await resolveSecret(env, db, 'ORBIT_CRON_SECRET', 'orbit_cron_secret');

  // Claude for the reply jobs (classify.message and its rapport reading, rapport.backfill; Haiku, low effort): the
  // function secret when set, else the key Orbit's chat proxy reads from orbit_private.secrets. Only these jobs get it:
  // drafting and research read theirs through agentEnv. Spend goes through the per-user ledger and caps.
  // Unipile (LinkedIn sync) the same way.
  // ORBIT_LINKEDIN_PARK_DAYS (plan 35 E5): days away before a student's LinkedIn link is parked; unset is 21, 0 is off.
  // A function secret, else orbit_private.secrets, so it can be turned off without a redeploy.
  // GMAIL_PUBSUB_TOPIC (plan 56): the topic Gmail tells about new mail, read the same way; unset, mail is polled.
  const [claudeKey, unipileKey, unipileBase, ownerId, parkRaw, gmailTopic] = await Promise.all([
    providerSecret(env, db, 'ORBIT_ANTHROPIC_API_KEY'),
    providerSecret(env, db, 'UNIPILE_API_KEY'),
    providerSecret(env, db, 'UNIPILE_BASE_URL'),
    providerSecret(env, db, 'ORBIT_OWNER_ID'),
    providerSecret(env, db, 'ORBIT_LINKEDIN_PARK_DAYS'),
    providerSecret(env, db, 'GMAIL_PUBSUB_TOPIC'),
  ]);

  // the daily cost digest (plan 34 E2): thresholds from the environment, the owner's email through Resend when set
  const limit = (name: string, fallback: number) => {
    const v = Number(env(name));
    return Number.isFinite(v) && v > 0 ? v : fallback;
  };
  const costThresholds = {
    anthropicUsdDay: limit('ORBIT_COST_ANTHROPIC_USD_DAY', DEFAULT_COST_THRESHOLDS.anthropicUsdDay),
    hunterMonthCredits: limit('ORBIT_COST_HUNTER_MONTH_CREDITS', DEFAULT_COST_THRESHOLDS.hunterMonthCredits),
    linkedinShare: limit('ORBIT_COST_LINKEDIN_SHARE', DEFAULT_COST_THRESHOLDS.linkedinShare),
    isolateDeaths: limit('ORBIT_COST_ISOLATE_DEATHS', DEFAULT_COST_THRESHOLDS.isolateDeaths),
    deadLetters: limit('ORBIT_COST_DEAD_LETTERS', DEFAULT_COST_THRESHOLDS.deadLetters),
  };

  // the ingestion handlers: a provider whose secrets are missing ends its jobs as skipped
  const googleId = env('ORBIT_GOOGLE_CLIENT_ID');
  const googleSecret = env('ORBIT_GOOGLE_CLIENT_SECRET');
  const handlerDeps: HandlerDeps = {
    google:
      db && googleId && googleSecret
        ? googleTokenSource(
            { clientId: googleId, clientSecret: googleSecret, redirectUri: '' },
            { db, vault: sqlVault(db) },
          )
        : undefined,
    composioKey: agentEnv.composioKey,
    gmailTopic,
    unipile: { apiKey: unipileKey, baseUrl: unipileBase },
    storage: { url: env('SUPABASE_URL'), serviceKey: env('SUPABASE_SERVICE_ROLE_KEY') },
    // the background reading pass (search_reading) batches through it too (plan 35 C2)
    claude: makeClaude({ apiKey: claudeKey, db, batch: batchFlagOn(agentEnv.claudeBatch) }),
    cost: { mailer: makeMailer(agentEnv, fetch), ownerId, thresholds: costThresholds },
    park: { days: parkDays(parkRaw) },
    // plan 43 §5: X's app and limits; DMs go through the personal-lane writer (handlers/x.ts)
    x: { cfg: xCfg },
    offered,
    linkedinTarget,
  };
  return {
    db,
    log,
    handlers: defaultHandlers({ ...handlerDeps, agents: { env: agentEnv } }),
    ownerId,
    budgetMs: Number.isFinite(budget) && budget > 0 ? budget : DEFAULT_BUDGET_MS,
    cronSecret,
    settings,
  };
}
