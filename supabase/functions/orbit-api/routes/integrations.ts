/**
 * Integration routes (§12.3, contract in packages/core/src/server/api.ts):
 *
 *   POST /google/sync {mode: 'backfill' | 'incremental'}  → QueuedResponse (a backfill that stopped, its job set
 *                                                           aside, goes on from where it stopped: "Try again")
 *   POST /linkedin/connect/start                          → {url}: Unipile hosted auth for this user (name = user id,
 *                                                           notify_url = orbit-webhooks/unipile/account?token=…)
 *   POST /linkedin/status                                 → LinkedinStatusResponse ('parked': the link was removed
 *                                                           while the student was away, plan 35 E5; connect/start
 *                                                           links a new account into the same row, which stays
 *                                                           'parked' until the webhook turns it active)
 *   POST /linkedin/sync                                   → QueuedResponse
 *
 * Work is queued, never done inline. Without Unipile's key (or the webhook secret) the LinkedIn routes answer 503
 * unconfigured.
 */
import type {
  GoogleSyncRequest,
  LinkedinConnectStartResponse,
  LinkedinStatusResponse,
  QueuedResponse,
} from '@orbit/core/server/api';
import { accountTokenV2 } from '../../_shared/accountToken.ts';
import { isUuid } from '../../_shared/crypto.ts';
import { badRequest, HttpError, json, readJson, unconfigured } from '../../_shared/http.ts';
import { slot } from '../../_shared/ingest/util.ts';
import { createUnipileSync } from '../../_shared/providers/unipileSync.ts';
import { sqlQueue } from '../../_shared/queue.ts';
import { resolveSecret } from '../../_shared/secrets.ts';
import type { Ctx } from '../api.ts';

const queued = (q: QueuedResponse) => json(200, q);

/** An account connected through Composio, where a check costs money, is checked at most this often. */
const COMPOSIO_CHECK_MS = 15 * 60_000;

type GoogleSyncRow = {
  id: string;
  via: string;
  last_synced_at: Date | null;
  status: string;
  scopes: string[];
  sync_state: Record<string, Record<string, unknown>> | null;
};

/** The student's Google accounts with mail, the primary first. */
async function googleMailAccounts(ctx: Ctx): Promise<GoogleSyncRow[]> {
  const rows = await ctx.db.sql<GoogleSyncRow>`
    select id, status, scopes, sync_state, via, last_synced_at from orbit.integration_accounts
     where user_id = ${ctx.userId!}::uuid and provider = 'google'
     order by is_primary desc, created_at, id`;
  return rows.filter((a) => a.scopes.some((s) => s.endsWith('gmail.readonly')));
}

/** One account's sync: true when a job was queued (false: one is already running or queued). */
async function syncOneGoogle(
  ctx: Ctx,
  acct: GoogleSyncRow,
  mode: 'backfill' | 'incremental',
): Promise<boolean> {
  const userId = ctx.userId!;
  const accountId = acct.id;
  const q = sqlQueue(ctx.db);
  if (mode === 'backfill') {
    const phase = acct.sync_state?.gmail?.backfill as { phase?: string } | undefined;
    // an import that stopped (its job was set aside) goes on from where it stopped: the saved page token
    if (acct.sync_state?.gmail?.backfillStopped && phase?.phase !== 'complete') {
      const id = await q.enqueue({
        kind: 'sync.gmail.backfill',
        userId,
        payload: { ...(phase?.phase === 'deep' ? { phase: 'deep' } : { phase: 'recent' }), accountId },
        dedupeKey: `gmail-backfill:${userId}:${accountId}:resume:${slot(ctx.now())}`,
      });
      if (id === null) return false;
      // readiness says "working" again at once; the next page stored clears it for good
      await ctx.db.sql`
        update orbit.integration_accounts
           set sync_state = jsonb_set(sync_state, '{gmail}', (sync_state -> 'gmail') - 'backfillStopped')
         where id = ${accountId}::uuid and user_id = ${userId}::uuid and provider = 'google'`;
      return true;
    }
    if (phase?.phase && phase.phase !== 'complete') return false;
    const id = await q.enqueue({
      kind: 'sync.gmail.backfill',
      userId,
      payload:
        phase?.phase === 'complete'
          ? { phase: 'recent', restart: true, accountId }
          : { phase: 'recent', accountId },
      dedupeKey: `gmail-backfill:${userId}:${accountId}:manual:${slot(ctx.now())}`,
    });
    return id !== null;
  }
  const id = await q.enqueue({
    kind: 'sync.gmail.incremental',
    userId,
    payload: { reason: 'manual', accountId },
    dedupeKey: `gmail-manual:${userId}:${accountId}:${slot(ctx.now())}`,
  });
  if (acct.scopes.some((s) => /calendar\.(readonly|events)$/.test(s)))
    await q.enqueue({
      kind: 'sync.calendar',
      userId,
      payload: { reason: 'manual', accountId },
      dedupeKey: `calendar-manual:${userId}:${accountId}:${slot(ctx.now())}`,
    });
  return id !== null;
}

/**
 * POST /google/sync {mode, accountId?}: one job per Google account that is connected and working. Without `accountId`
 * every account is synced; with it, only that one.
 */
export async function googleSync(ctx: Ctx): Promise<Response> {
  const body = (await readJson(ctx.req, { optional: true })) as Partial<GoogleSyncRequest>;
  const mode = body.mode ?? 'incremental';
  if (mode !== 'backfill' && mode !== 'incremental') throw badRequest('mode must be backfill or incremental');
  if (body.accountId !== undefined && !isUuid(body.accountId)) throw badRequest('accountId must be an id');
  const accounts = (await googleMailAccounts(ctx)).filter(
    (a) => body.accountId === undefined || a.id === body.accountId,
  );
  if (!accounts.length) return queued({ queued: false, reason: 'not_connected' });
  const active = accounts.filter((a) => a.status === 'active');
  if (!active.length) return queued({ queued: false, reason: accounts[0]!.status });
  const since = ctx.now().getTime() - COMPOSIO_CHECK_MS;
  const due = active.filter(
    (a) =>
      mode === 'backfill' ||
      a.via !== 'composio' ||
      !a.last_synced_at ||
      new Date(a.last_synced_at).getTime() < since,
  );
  if (!due.length) return queued({ queued: false, reason: 'recent' });
  let any = false;
  for (const acct of due) if (await syncOneGoogle(ctx, acct, mode)) any = true;
  return queued(any ? { queued: true } : { queued: false, reason: 'already_running' });
}

function unipileFor(ctx: Ctx) {
  return createUnipileSync({ fetch: ctx.fetch, apiKey: ctx.env.unipileKey, baseUrl: ctx.env.unipileBase });
}

const missingUnipile = (ctx: Ctx) => [
  ...(ctx.env.unipileKey ? [] : ['UNIPILE_API_KEY']),
  ...(ctx.env.unipileBase ? [] : ['UNIPILE_BASE_URL']),
];

/** <project>/functions/v1, from the configured value, the Google redirect, or this request's own URL. */
export function functionsBase(ctx: Pick<Ctx, 'env' | 'url'>): string {
  if (ctx.env.functionsUrl) return ctx.env.functionsUrl.replace(/\/+$/, '');
  const fromRedirect = ctx.env.googleRedirectUri?.match(/^(https?:\/\/[^/]+\/functions\/v1)\//)?.[1];
  if (fromRedirect) return fromRedirect;
  const href = `${ctx.url.origin}${ctx.url.pathname}`;
  const i = href.indexOf('/orbit-api');
  return i > 0 ? href.slice(0, i) : ctx.url.origin;
}

export async function linkedinConnectStart(ctx: Ctx): Promise<Response> {
  await readJson(ctx.req, { optional: true });
  const missing = missingUnipile(ctx);
  const secret = await resolveSecret(
    (name) => (name === 'ORBIT_UNIPILE_WEBHOOK_SECRET' ? ctx.env.unipileWebhookSecret : undefined),
    ctx.db,
    'ORBIT_UNIPILE_WEBHOOK_SECRET',
    'orbit_unipile_webhook_secret',
  );
  if (!secret) missing.push('ORBIT_UNIPILE_WEBHOOK_SECRET');
  if (missing.length) return unconfigured({}, missing);
  const userId = ctx.userId!;
  const r = await unipileFor(ctx).hostedLink({
    name: userId,
    notifyUrl: `${functionsBase(ctx)}/orbit-webhooks/unipile/account?token=${encodeURIComponent(secret!)}`,
    successRedirectUrl: `${ctx.env.appUrl}/settings?linkedin=connected`,
    failureRedirectUrl: `${ctx.env.appUrl}/settings?linkedin=failed`,
    expiresOn: new Date(ctx.now().getTime() + 3_600_000).toISOString(),
  });
  if (!r.ok) throw new HttpError(502, 'upstream', 'LinkedIn connection is unavailable right now');
  await ctx.db.sql`
    insert into orbit.integration_accounts (user_id, provider, status)
    values (${userId}::uuid, 'linkedin', 'connecting')
    on conflict (user_id, provider) where provider <> 'google' do update set
      status = case when orbit.integration_accounts.status in ('active', 'parked')
                    then orbit.integration_accounts.status else 'connecting' end`;
  await ctx.db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table)
    values (${userId}::uuid, 'user', 'linkedin.connect_start', 'integration_accounts')`;
  const out: LinkedinConnectStartResponse = { url: r.value.url };
  return json(200, out);
}

export async function linkedinStatus(ctx: Ctx): Promise<Response> {
  const userId = ctx.userId!;
  const [[a], [n], [x]] = await Promise.all([
    ctx.db.sql<{ status: string; external_account_id: string | null; last_synced_at: Date | null }>`
      select status, external_account_id, last_synced_at from orbit.integration_accounts
       where user_id = ${userId}::uuid and provider = 'linkedin'`,
    ctx.db.sql<{ n: number }>`
      select count(distinct pi.person_id)::int as n from orbit.person_identities pi
        join orbit.people p on p.id = pi.person_id
       where pi.user_id = ${userId}::uuid and pi.kind = 'linkedin_member' and pi.source = 'linkedin_relation'
         and p.merged_into is null and p.deleted_at is null`,
    ctx.db.sql<{ last_synced_at: Date | null }>`
      select last_synced_at from orbit.integration_accounts
       where user_id = ${userId}::uuid and provider = 'linkedin_extension'`,
  ]);
  const status: LinkedinStatusResponse['status'] = !a
    ? 'not_connected'
    : a.status === 'active' ||
        a.status === 'connecting' ||
        a.status === 'needs_reauth' ||
        a.status === 'parked'
      ? a.status
      : a.status === 'revoked'
        ? 'not_connected'
        : 'error';
  // `extension`: the network the Chrome extension brought, null when it brought none. Never a connected LinkedIn: it
  // can neither send nor read messages
  const out: LinkedinStatusResponse = {
    status,
    accountId: a?.external_account_id ?? null,
    lastSyncedAt: a?.last_synced_at ? new Date(a.last_synced_at).toISOString() : null,
    relations: n?.n ?? 0,
    extension: x
      ? {
          connections: n?.n ?? 0,
          lastImportAt: x.last_synced_at ? new Date(x.last_synced_at).toISOString() : null,
        }
      : null,
  };
  return json(200, out);
}

export async function linkedinSync(ctx: Ctx): Promise<Response> {
  await readJson(ctx.req, { optional: true });
  const missing = missingUnipile(ctx);
  if (missing.length) return unconfigured({}, missing);
  const userId = ctx.userId!;
  const [a] = await ctx.db.sql<{ status: string; external_account_id: string | null }>`
    select status, external_account_id from orbit.integration_accounts
     where user_id = ${userId}::uuid and provider = 'linkedin'`;
  if (!a?.external_account_id) return queued({ queued: false, reason: 'not_connected' });
  if (a.status !== 'active') return queued({ queued: false, reason: a.status });
  const id = await sqlQueue(ctx.db).enqueue({
    kind: 'sync.linkedin',
    userId,
    payload: { mode: 'sync' },
    dedupeKey: `linkedin-manual:${userId}:${slot(ctx.now())}`,
  });
  return queued(id === null ? { queued: false, reason: 'already_running' } : { queued: true });
}

type RouteSpec = {
  method: 'GET' | 'POST' | 'GET|POST';
  auth: boolean;
  run: (ctx: Ctx) => Promise<Response>;
};

export const INTEGRATION_ROUTES: Record<string, RouteSpec> = {
  '/google/sync': { method: 'POST', auth: true, run: googleSync },
  '/linkedin/connect/start': { method: 'POST', auth: true, run: linkedinConnectStart },
  '/linkedin/status': { method: 'GET|POST', auth: true, run: linkedinStatus },
  '/linkedin/sync': { method: 'POST', auth: true, run: linkedinSync },
  '/linkedin/search': { method: 'POST', auth: true, run: linkedinSearch },
  '/linkedin/reader': { method: 'POST', auth: true, run: linkedinReader },
};

/**
 * POST /linkedin/reader → {ok, accountId, token} | {ok: false, reason}: the signed-in student's own LinkedIn account
 * and its orbit-connectors token, so their browser reads a profile's work history when they open someone's page and
 * looks companies' logos up, through the same proxy (and the same daily allowances) as an account kept in a browser.
 * Only ever their own account: the id comes from their integration row, never from the request.
 */
export async function linkedinReader(ctx: Ctx): Promise<Response> {
  const [a] = await ctx.db.sql<{ status: string; external_account_id: string | null }>`
    select status, external_account_id from orbit.integration_accounts
     where user_id = ${ctx.userId!}::uuid and provider = 'linkedin'`;
  if (!a?.external_account_id || a.status !== 'active')
    return json(200, { ok: false, reason: 'not_connected' });
  if (!ctx.env.connectorsSigningKey) return json(200, { ok: false, reason: 'unconfigured' });
  return json(200, {
    ok: true,
    accountId: a.external_account_id,
    // the second version: a first-version token for an account linked here no longer opens it (accountTokenOk)
    token: await accountTokenV2(a.external_account_id, ctx.env.connectorsSigningKey),
  });
}

/** LinkedIn's people searches a day per student: a name typed into Add a person searches as it settles. */
export const LINKEDIN_SEARCHES_PER_DAY = 80;
/** People on one page of that search: LinkedIn's own page, so a name's first look is one search. */
export const LINKEDIN_SEARCH_PAGE = 10;

/**
 * POST /linkedin/search {q, cursor?, company?} → {ok, people, cursor?, company?} | {ok: false, reason}: people on LinkedIn a
 * typed name or role finds, from the student's own connected account (any degree), each with photo and headline, for
 * Add a person and the Map's search. A page of LINKEDIN_SEARCH_PAGE at a time: `cursor` (from the page before) asks
 * for the next, and is one more search. `company` keeps people who work there now (LinkedIn's Company field): a
 * company page's "people there" asks with it, and `q` is then optional. Every page counts against
 * LINKEDIN_SEARCHES_PER_DAY (the audit log's count).
 */
export async function linkedinSearch(ctx: Ctx): Promise<Response> {
  const body = (await readJson(ctx.req, { optional: true })) as {
    q?: unknown;
    cursor?: unknown;
    company?: unknown;
  };
  const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 120) : '');
  const company = clean(body.company);
  let q = clean(body.q);
  // the company named as words too would ask LinkedIn for it twice: the field alone finds the people there
  if (company && q.toLowerCase() === company.toLowerCase()) q = '';
  const cursor =
    typeof body.cursor === 'string' && body.cursor.trim() ? body.cursor.trim().slice(0, 2000) : undefined;
  if (q.length < 2 && company.length < 2) throw badRequest('q must be at least 2 characters');
  const userId = ctx.userId!;
  const [[a], [n]] = await Promise.all([
    ctx.db.sql<{ status: string; external_account_id: string | null }>`
      select status, external_account_id from orbit.integration_accounts
       where user_id = ${userId}::uuid and provider = 'linkedin'`,
    ctx.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.audit_log
       where user_id = ${userId}::uuid and action = 'linkedin.search'
         and created_at > ${new Date(ctx.now().getTime() - 86_400_000)}::timestamptz`,
  ]);
  if (!a?.external_account_id || a.status !== 'active')
    return json(200, { ok: false, reason: 'not_connected' });
  const unipile = unipileFor(ctx);
  if (!unipile.configured) return json(200, { ok: false, reason: 'unconfigured' });
  if ((n?.n ?? 0) >= LINKEDIN_SEARCHES_PER_DAY) return json(200, { ok: false, reason: 'limit' });
  await ctx.db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table) values (${userId}::uuid, 'user', 'linkedin.search', 'people')`;
  const r = await unipile.searchPeople(a.external_account_id, q, {
    limit: LINKEDIN_SEARCH_PAGE,
    cursor,
    ...(company ? { company } : {}),
  });
  if (!r.ok) return json(200, { ok: false, reason: 'error' });
  return json(200, {
    ok: true,
    people: r.value.people,
    ...(r.value.cursor ? { cursor: r.value.cursor } : {}),
    ...(company ? { company } : {}),
  });
}
