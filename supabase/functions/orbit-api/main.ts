/**
 * orbit-api entry: reads the environment and serves api.ts. Bundled with its imports into dist/index.js by
 * scripts/build-functions.mjs; index.ts loads that bundle. Deploy with verify_jwt off (Orbit checks its own tokens).
 */
import { CLICKS_IDLE_SEC, connectDb } from '../_shared/db.ts';
import { featuresFromEnv } from '../_shared/features.ts';
import { makeLogger } from '../_shared/http.ts';
import { targetLimitsFrom } from '../_shared/linkedinTargets.ts';
import { providerSecret, resolveSecret } from '../_shared/secrets.ts';
import { agentEnvWithSecrets } from '../_shared/services.ts';
import { xConfigFromEnv } from '../_shared/social/x/config.ts';
import { offeredSources } from '../_shared/sources/states.ts';
import { makeApiHandler } from './api.ts';

const env = (name: string) => Deno.env.get(name) || undefined;
// plan 44: Roles reads carry on after the answer has gone
const runtime = typeof EdgeRuntime !== 'undefined' ? EdgeRuntime : undefined;
const num = (name: string, fallback: number) => {
  const v = Number(Deno.env.get(name));
  return Number.isFinite(v) && v > 0 ? v : fallback;
};
const supabaseUrl = env('SUPABASE_URL');
const dbUrl = env('SUPABASE_DB_URL');
const db = dbUrl ? connectDb(dbUrl, 4, CLICKS_IDLE_SEC) : undefined;
// the agent features' keys (Claude, Exa, ...): a function secret, else the copy in orbit_private.secrets.
// Read with the other secrets below. The swarm limit on LinkedIn reads aimed at one person: ORBIT_LINKEDIN_TARGET_ACCOUNTS_PER_DAY (3) accounts a day,
// ORBIT_LINKEDIN_TARGET_GAP_SECONDS (1200) between two of them.
// plan 43 §3.1: the optional sources the owner offers, read once; unset is none and nothing changes
const extraSources = offeredSources(env('ORBIT_EXTRA_SOURCES'));
// read together, so a cold start waits on one round trip to the database, not five in a row.
// Unipile (account-mode LinkedIn), and where Google sends sign-in back: a function secret, else the value stored in
// orbit_private.secrets. The redirect stays this function's own address until ORBIT_GOOGLE_REDIRECT_URI is stored
// (https://tryorbit.today/auth/google/callback, the site page that passes sign-in on, once Google lists it).
const [agentSecrets, sessionSecret, unipileWebhookSecret, unipileKey, unipileBase, redirectUri, ownerId] =
  await Promise.all([
    agentEnvWithSecrets(env, db),
    resolveSecret(env, db, 'ORBIT_SESSION_SECRET', 'orbit_session_secret'),
    resolveSecret(env, db, 'ORBIT_UNIPILE_WEBHOOK_SECRET', 'orbit_unipile_webhook_secret'),
    providerSecret(env, db, 'UNIPILE_API_KEY'),
    providerSecret(env, db, 'UNIPILE_BASE_URL'),
    providerSecret(env, db, 'ORBIT_GOOGLE_REDIRECT_URI'),
    // plan 34 E3: the account that may read /admin/costs
    providerSecret(env, db, 'ORBIT_OWNER_ID'),
  ]);
const agentEnv = { ...agentSecrets, linkedinTarget: targetLimitsFrom(env) };
const salt = env('ORBIT_LOG_SALT') ?? ((env('SUPABASE_SERVICE_ROLE_KEY') ?? '').slice(-16) || 'orbit');

Deno.serve(
  makeApiHandler({
    waitUntil: runtime ? (p) => runtime.waitUntil(p) : undefined,
    env: {
      googleClientId: env('ORBIT_GOOGLE_CLIENT_ID'),
      googleClientSecret: env('ORBIT_GOOGLE_CLIENT_SECRET'),
      googleRedirectUri:
        redirectUri ??
        (supabaseUrl ? `${supabaseUrl}/functions/v1/orbit-api/auth/google/callback` : undefined),
      sessionSecret,
      appUrl: env('ORBIT_APP_URL'),
      unipileKey,
      unipileBase,
      unipileWebhookSecret,
      functionsUrl: supabaseUrl ? `${supabaseUrl}/functions/v1` : undefined,
      connectorsSigningKey: env('SUPABASE_SERVICE_ROLE_KEY'),
      ownerId,
      connectUrl: env('ORBIT_CONNECT_URL'),
      liveUrl: supabaseUrl,
      liveKey: env('SUPABASE_ANON_KEY'),
      // the fee-waiver codes, as salted hashes (routes/membership.ts); unset, the Vault entry is read when a code comes
      waiverCodeHash: env('ORBIT_WAIVER_CODE_HASH'),
      // a key of Orbit's own when there is one, else the one the shared Stripe account already has here
      stripeKey: env('ORBIT_STRIPE_SECRET_KEY') ?? env('STRIPE_SECRET_KEY'),
      x: xConfigFromEnv(env),
      // Zoom's app keys; when unset here they are read from orbit_private.secrets on use
      zoom: {
        clientId: env('ZOOM_CLIENT_ID'),
        clientSecret: env('ZOOM_CLIENT_SECRET'),
        redirectUri: env('ZOOM_REDIRECT_URI'),
      },
      extraSources,
      // plan 44 §9.4: features offered whatever the owner's switch says, read once; unset is none
      features: featuresFromEnv(env('ORBIT_FEATURES')),
      // someone without a membership gets the routes that cost nothing; unset, every one of them stays paid
      freeTier: env('ORBIT_FREE_TIER') === '1',
      // the Chrome extension's reader: its pace, and the switch that stops every import
      extensionReader: env('ORBIT_EXTENSION_READER'),
    },
    db,
    // a session signed out elsewhere, or a membership refunded, reaches a warm instance within this long
    rememberMs: 45_000,
    agent: { env: { ...agentEnv, extraSources } },
    refreshProviderSecrets: async () => {
      const [unipileKey, unipileBase] = await Promise.all([
        providerSecret(env, db, 'UNIPILE_API_KEY'),
        providerSecret(env, db, 'UNIPILE_BASE_URL'),
      ]);
      return { unipileKey, unipileBase };
    },
    secret: (name) => providerSecret(env, db, name),
    log: makeLogger(salt),
    salt,
    limits: {
      ipPerMinute: num('ORBIT_API_IP_PER_MINUTE', 120),
      userPerMinute: num('ORBIT_API_USER_PER_MINUTE', 240),
      userPerDay: num('ORBIT_API_USER_PER_DAY', 20_000),
    },
  }),
);
