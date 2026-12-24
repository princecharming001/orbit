import { cachedMember, postgrestMember } from '../_shared/membership.ts';
import { postgrestPostingCache } from '../_shared/postings.ts';
import { timedFetch } from '../_shared/timedFetch.ts';
import { postgrestSessionSecret } from '../orbit-claude/proxy.ts';
import {
  defaultOrigins,
  makeHandler,
  memoryLinks,
  memoryTake,
  postgrestCompanyCache,
  postgrestLinks,
  postgrestSharedReads,
  postgrestSwitchOn,
  postgrestTake,
  postgrestTargetTake,
  postgrestUsage,
} from './connectors.ts';
import { postgrestCallSink, storagePhotoWriter } from './people.ts';

/** Orbit's own store around a provider call: a few seconds at most, never the whole life of the request. */
const ownFetch = timedFetch((...a) => fetch(...a), 8000, 'Orbit');

const url = Deno.env.get('SUPABASE_URL') ?? '';
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
/**
 * A provider secret: the function secret when set, else the project's private secrets table (read once per cold
 * start through the service-role-only orbit_secret function), so a key can be stored without the dashboard.
 */
async function providerSecret(name: string): Promise<string | undefined> {
  const env = Deno.env.get(name);
  if (env) return env;
  if (!url || !serviceKey) return undefined;
  try {
    const r = await fetch(`${url}/rest/v1/rpc/orbit_secret`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      },
      body: JSON.stringify({ p_name: name }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return undefined;
    return ((await r.json()) as string | null) || undefined;
  } catch {
    return undefined;
  }
}
const [
  unipileKey,
  unipileBase,
  villageSecret,
  villageLegacyKey,
  villageBase,
  villageEmail,
  villageExternalUser,
  exaKey,
  firecrawlKey,
  apolloKey,
  pdlKey,
  anthropicKey,
  ownerId,
] = await Promise.all([
  providerSecret('UNIPILE_API_KEY'),
  providerSecret('UNIPILE_BASE_URL'),
  // Village, the same way: a function secret, else the secrets table
  providerSecret('VILLAGE_SECRET_KEY'),
  providerSecret('VILLAGE_API_KEY'),
  providerSecret('VILLAGE_BASE_URL'),
  providerSecret('VILLAGE_USER_EMAIL'),
  providerSecret('VILLAGE_EXTERNAL_USER_ID'),
  // enrichment (plan 17 E): optional web and people-data keys; each one left out keeps its step switched off
  providerSecret('EXA_API_KEY'),
  providerSecret('FIRECRAWL_API_KEY'),
  providerSecret('APOLLO_API_KEY'),
  providerSecret('PDL_API_KEY'),
  // job postings (plan 23 §4.1) are read by a small model with Orbit's own key
  providerSecret('ORBIT_ANTHROPIC_API_KEY'),
  providerSecret('ORBIT_OWNER_ID'),
]);

// members only: the student's Orbit session is checked with the key orbit-api signs it with (a function secret, else
// Vault), and their membership through public.orbit_is_member; the owner always is one
const members = {
  sessionSecret: Deno.env.get('ORBIT_SESSION_SECRET') || postgrestSessionSecret(url, serviceKey),
  member: cachedMember(postgrestMember(url, serviceKey, ownerId)),
};

const num = (name: string, fallback: number) => {
  const v = Number(Deno.env.get(name));
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

Deno.serve(
  makeHandler({
    // pasting these as function secrets turns each provider on; until then its routes answer "unconfigured"
    unipileKey,
    unipileBase,
    // Village v2: the app secret key mints a token per user (POST /v2/auth/tokens); VILLAGE_API_KEY is the old name.
    // Without the key or VILLAGE_USER_EMAIL, /paths answers 503 with x-orbit-connector: unconfigured, which the app
    // shows as "Village isn't set up". The paths are that one Village user's network, for every visitor.
    villageKey: villageSecret || villageLegacyKey || undefined,
    villageBase: villageBase || 'https://api.village.do',
    villageUser: villageEmail
      ? { externalUserId: villageExternalUser || 'orbit-local', email: villageEmail }
      : undefined,
    origins: defaultOrigins,
    // every route but /providers and Unipile's /connect/notify is a signed-in member's
    members,
    // the owner's stop button for every send (Settings, Launch): off, /send sends nothing; read every 30 seconds
    sendsOn: url && serviceKey ? postgrestSwitchOn(url, serviceKey, 'sends', ownFetch) : undefined,
    // per-visitor counters in the shared store orbit-claude uses; in memory when it is not reachable from here
    take: url && serviceKey ? postgrestTake(url, serviceKey, ownFetch) : memoryTake(),
    salt: serviceKey.slice(-16) || 'orbit',
    // account tokens are signed with the service role key, which never leaves the server
    signingKey: serviceKey || undefined,
    // Unipile reports each finished LinkedIn sign-in to /connect/notify; the account is kept by the sign-in's reference
    links: url && serviceKey ? postgrestLinks(url, serviceKey, ownFetch) : memoryLinks(),
    publicUrl: url ? `${url}/functions/v1/orbit-connectors` : undefined,
    enrichment: {
      webPerDay: num('ORBIT_WEB_LOOKUPS_PER_DAY', 30),
      exaKey,
      firecrawlKey,
      apolloKey,
      pdlKey,
    },
    sendsPerDay: num('ORBIT_LINKEDIN_SENDS_PER_DAY', 25),
    // public LinkedIn reads shared across students for a day (orbit_private.linkedin_shared)
    shared: url && serviceKey ? postgrestSharedReads(url, serviceKey, ownFetch) : undefined,
    // LinkedIn companies found once for every student, logos copied into storage (orbit_private.linkedin_companies)
    companies: url && serviceKey ? postgrestCompanyCache(url, serviceKey, ownFetch) : undefined,
    // plan 41: people's photos kept in storage, and the daily count of reads made, saved and refused
    photos: url && serviceKey ? storagePhotoWriter(url, serviceKey, ownFetch) : undefined,
    calls: url && serviceKey ? postgrestCallSink(url, serviceKey, ownFetch) : undefined,
    // the swarm limit: at most this many accounts look one person up a day, this many seconds apart
    // (public.orbit_linkedin_target_take)
    targetTake:
      url && serviceKey
        ? postgrestTargetTake(
            url,
            serviceKey,
            {
              accountsPerDay: num('ORBIT_LINKEDIN_TARGET_ACCOUNTS_PER_DAY', 3),
              gapSeconds: num('ORBIT_LINKEDIN_TARGET_GAP_SECONDS', 1200),
            },
            ownFetch,
          )
        : undefined,
    // plan 34 E1: Exa from /web and Village from /paths land in orbit.usage_ledger like the server's own calls
    usage: url && serviceKey ? postgrestUsage(url, serviceKey, ownFetch) : undefined,
    postings: {
      anthropicKey,
      cache: url && serviceKey ? postgrestPostingCache(url, serviceKey, ownFetch) : undefined,
      perDay: num('ORBIT_POSTINGS_PER_DAY', 10),
    },
    // LinkedIn reads per Unipile account per day, one ledger per kind (plan 21 §6; ceilings per caller in connectors.ts)
    ledger: {
      profile: num('ORBIT_LINKEDIN_PROFILE_READS_PER_DAY', 100),
      posts: num('ORBIT_LINKEDIN_POST_READS_PER_DAY', 100),
      search: num('ORBIT_LINKEDIN_SEARCH_CALLS_PER_DAY', 100),
      company: num('ORBIT_LINKEDIN_COMPANY_READS_PER_DAY', 150),
    },
    limits: {
      perMinute: num('ORBIT_CONNECTORS_PER_MINUTE', 120),
      perDay: num('ORBIT_CONNECTORS_PER_DAY', 3000),
    },
  }),
);
