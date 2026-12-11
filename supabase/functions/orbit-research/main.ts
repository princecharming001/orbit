import { linkedBrowserKept, postgrestLinkCreated } from '../_shared/accountToken.ts';
import { connectDb } from '../_shared/db.ts';
import { cachedMember, postgrestMember } from '../_shared/membership.ts';
import { createExa } from '../_shared/providers/exa';
import { createParallelSearch, createSerperSearch } from '../_shared/providers/webSearch';
import { postgrestSharedCache } from '../_shared/research/web';
import { postgrestSecret, postgrestSessionSecret } from '../orbit-claude/proxy.ts';
import { defaultOrigins, makeHandler, postgrestStore, postgrestTake } from './research.ts';

const url = Deno.env.get('SUPABASE_URL') ?? '';
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const num = (name: string, fallback: number) => {
  const v = Number(Deno.env.get(name));
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

/** A provider secret: the function secret when set, else the project's private secrets table (orbit_secret). */
async function providerSecret(name: string): Promise<string | undefined> {
  const env = Deno.env.get(name);
  if (env) return env;
  if (!url || !serviceKey) return undefined;
  try {
    return await postgrestSecret(url, serviceKey, name)();
  } catch {
    return undefined;
  }
}

// Exa is optional: with EXA_API_KEY set it does the searching; without it, Claude's own web search does
const exaKey = await providerSecret('EXA_API_KEY');
// the investigator loop: Parallel first (its free monthly credit), Serper (Google) for operator queries and when
// Parallel is out of credit; with neither set, research searches the way it did before
const parallelKey = await providerSecret('PARALLEL_API_KEY');
const serperKey = await providerSecret('SERPER_API_KEY');
// plan 35 A5: the brief's Claude calls land in orbit.usage_ledger under the student who asked, inside their caps
const dbUrl = Deno.env.get('SUPABASE_DB_URL');
const db = dbUrl ? connectDb(dbUrl, 1) : undefined;
const engines = [
  createParallelSearch({ fetch, apiKey: parallelKey, timeoutMs: 10_000, maxRetries: 1 }),
  createSerperSearch({ fetch, apiKey: serperKey, timeoutMs: 10_000, maxRetries: 1 }),
].filter((e) => e.configured);

// without the project's address and service key the function answers "unconfigured" (no signing key)
// members only: the student's session, checked with the key orbit-api signs it with, and their membership
const ownerId = await providerSecret('ORBIT_OWNER_ID');

Deno.serve(
  makeHandler({
    origins: defaultOrigins,
    members: {
      sessionSecret: Deno.env.get('ORBIT_SESSION_SECRET') || postgrestSessionSecret(url, serviceKey),
      member: cachedMember(postgrestMember(url, serviceKey, ownerId)),
    },
    // account tokens are signed by orbit-connectors with the service role key, which never leaves the server
    signingKey: serviceKey || undefined,
    // first-version account tokens open research only for accounts a browser linked (Orbit's record of its sign-ins)
    browserKept: linkedBrowserKept(postgrestLinkCreated(url, serviceKey)),
    salt: serviceKey.slice(-16) || 'orbit',
    take: postgrestTake(url, serviceKey),
    store: postgrestStore(url, serviceKey),
    cache: postgrestSharedCache(url, serviceKey),
    // a function secret wins; otherwise the key kept in the project's private schema (as orbit-claude reads it)
    anthropicKey:
      Deno.env.get('ORBIT_ANTHROPIC_API_KEY') ||
      (url && serviceKey ? postgrestSecret(url, serviceKey, 'ORBIT_ANTHROPIC_API_KEY') : undefined),
    exa: exaKey ? createExa({ fetch, apiKey: exaKey, timeoutMs: 12_000, maxRetries: 1 }) : undefined,
    engines,
    gatherModel: Deno.env.get('ORBIT_RESEARCH_GATHER_MODEL') || undefined,
    perMonth: num('ORBIT_RESEARCH_PER_MONTH', 15),
    usdPerDay: num('ORBIT_RESEARCH_USD_PER_DAY', 40),
    accountPerDay: num('ORBIT_RESEARCH_ACCOUNT_PER_DAY', 40),
    visitorPerMinute: num('ORBIT_RESEARCH_PER_MINUTE', 20),
    visitorPerDay: num('ORBIT_RESEARCH_PER_DAY', 200),
    db,
  }),
);
