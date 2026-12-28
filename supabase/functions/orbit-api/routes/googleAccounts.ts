/**
 * Several Google accounts for one Orbit account. The student signs in with one (the primary: users.email, the only one
 * Orbit sends from) and may add more in Settings, Integrations; every connected account syncs mail, calendar and contacts.
 *
 *   POST /google/accounts/add/start {loginHint?} → {url}: Google's consent screen with an account chooser; the state
 *                                                  names the student and purpose 'add_account'
 *   (the callback is /auth/google/callback, which branches on the state's purpose: addGoogleAccount below)
 *   POST /google/accounts/disconnect {id}        → {ok}: not the primary (409); the token is revoked at Google and the
 *                                                  Gmail watch stopped (best effort), the Vault secret and the row go,
 *                                                  the mail already imported stays
 *
 * The callback never signs anyone in and never touches the primary's secret: it only adds a row for the student named
 * in the state. An address that belongs to another Orbit account is refused (`?google=in_use`).
 */

import { normalizeEmail } from '@orbit/core/text/normalize';
import { deleteConnections } from '../../_shared/composio.ts';
import { isUuid, randomToken } from '../../_shared/crypto.ts';
import type { Db } from '../../_shared/db.ts';
import { featureOffered } from '../../_shared/features.ts';
import {
  authUrl,
  exchangeCode,
  PHASE1_SCOPES,
  pkcePair,
  revokeToken,
  verifyIdToken,
} from '../../_shared/google.ts';
import {
  type GoogleAccountRow,
  googleAccountById,
  googleAccounts,
  releaseGoogleToken,
} from '../../_shared/googleAccounts.ts';
import { badRequest, HttpError, json, notFound, readJson, redirect } from '../../_shared/http.ts';
import { mergePeople } from '../../_shared/ingest/people.ts';
import { loadSelf, slot } from '../../_shared/ingest/util.ts';
import { sqlQueue } from '../../_shared/queue.ts';
import { googleAccountRefreshName, googleRefreshName, sqlVault } from '../../_shared/vault.ts';
import type { Ctx, Route } from '../api.ts';

/** The state's purpose for a student adding another Google account (null is a sign-in). */
export const ADD_ACCOUNT_PURPOSE = 'add_account';
/** How many Google accounts one student may connect. */
export const MAX_GOOGLE_ACCOUNTS = 5;
const STATE_TTL_MS = 10 * 60_000;

const GMAIL_SCOPE = /gmail\.readonly$/;
const CALENDAR_SCOPE = /calendar\.(readonly|events)$/;
const CONTACTS_SCOPE = /contacts/;

/** What the settings page is told when the student comes back from Google. */
export type AddOutcome = 'added' | 'reconnected' | 'in_use' | 'already_connected' | 'too_many' | 'failed';

export const settingsBack = (appUrl: string) => `${appUrl}/settings/integrations`;

const back = (base: string, outcome: AddOutcome | 'denied' | 'unverified') =>
  redirect(`${base}?${new URLSearchParams({ google: outcome })}`);

export async function googleAddStart(ctx: Ctx): Promise<Response> {
  const body = (await readJson(ctx.req, { optional: true })) as { loginHint?: unknown };
  const hint = typeof body.loginHint === 'string' ? body.loginHint.trim() : '';
  const loginHint = hint.length <= 320 && /^[^\s@]+@[^\s@]+$/.test(hint) ? hint : undefined;
  const userId = ctx.userId!;
  const accounts = await googleAccounts(ctx.db, userId);
  const reconnecting = loginHint
    ? accounts.some((a) => a.email?.toLowerCase() === loginHint.toLowerCase())
    : false;
  if (!reconnecting && accounts.length >= MAX_GOOGLE_ACCOUNTS)
    throw new HttpError(
      409,
      'too_many',
      `You can connect up to ${MAX_GOOGLE_ACCOUNTS} Google accounts. Disconnect one to add another.`,
    );
  // an added account goes through Orbit's own app, which is not what a student on the other path should be shown
  if (
    accounts.some((a) => a.via === 'composio') ||
    (!reconnecting && (await featureOffered(ctx.db, 'google_via_composio', ctx.env.features ?? [])))
  )
    throw new HttpError(
      409,
      'not_yet',
      'Adding a second Google account is not available for your account yet.',
    );
  const now = ctx.now();
  const state = randomToken(32);
  const { verifier, challenge } = await pkcePair();
  await ctx.db.sql`
    insert into orbit.oauth_states (state, code_verifier, redirect_to, user_id, scopes, purpose, created_at, expires_at)
    values (${state}, ${verifier}, ${settingsBack(ctx.env.appUrl)}, ${userId}::uuid, ${PHASE1_SCOPES}::text[],
            ${ADD_ACCOUNT_PURPOSE}, ${now}::timestamptz, ${new Date(now.getTime() + STATE_TTL_MS)}::timestamptz)`;
  return json(200, {
    url: authUrl(ctx.google!, { state, challenge, scopes: PHASE1_SCOPES, loginHint, selectAccount: true }),
  });
}

/** The state row the callback just consumed. */
export interface AddState {
  code_verifier: string;
  redirect_to: string;
  user_id: string | null;
}

/** An address or Google id that another Orbit account already holds (as its sign-in or as an added account). */
export async function heldElsewhere(db: Db, userId: string, sub: string, email: string): Promise<boolean> {
  const [u] = await db.sql<{ id: string }>`
    select id from orbit.users
     where id <> ${userId}::uuid and (google_sub = ${sub} or lower(email) = lower(${email})) limit 1`;
  if (u) return true;
  const [a] = await db.sql<{ id: string }>`
    select id from orbit.integration_accounts
     where provider = 'google' and user_id <> ${userId}::uuid
       and (external_account_id = ${sub} or lower(email) = lower(${email})) limit 1`;
  return !!a;
}

/**
 * The address is the student's own: it joins their self person's email identities, so ingest never treats mail from or
 * to it as a stranger. When the address is already attached to another person (someone Orbit made from their mail),
 * that person is folded into the self person; failing that the identity itself is moved.
 */
async function claimAddress(db: Db, userId: string, email: string): Promise<void> {
  const norm = normalizeEmail(email);
  const self = await loadSelf(db, userId);
  const [held] = await db.sql<{ person_id: string; merged_into: string | null }>`
    select pi.person_id, p.merged_into from orbit.person_identities pi
      join orbit.people p on p.id = pi.person_id
     where pi.user_id = ${userId}::uuid and pi.kind = 'email' and pi.value_norm = ${norm}`;
  if (!held) {
    await db.sql`
      insert into orbit.person_identities (user_id, person_id, kind, value_norm, value_raw, source)
      values (${userId}::uuid, ${self.selfId}::uuid, 'email', ${norm}, ${email}, 'google_account')
      on conflict (user_id, kind, value_norm) do nothing`;
    return;
  }
  if (held.person_id === self.selfId) return;
  let merged = false;
  if (!held.merged_into) {
    try {
      merged = await mergePeople(db, userId, self.selfId, held.person_id, { pickedByStudent: true });
    } catch {
      merged = false;
    }
  }
  if (!merged)
    await db.sql`
      update orbit.person_identities set person_id = ${self.selfId}::uuid
       where user_id = ${userId}::uuid and kind = 'email' and value_norm = ${norm}`;
}

/** The first syncs of an account that was just added (or signed back in): mail, then its calendar and contacts. */
async function queueFirstSyncs(
  ctx: Ctx,
  userId: string,
  acct: { id: string; scopes: string[] },
  reconnect: boolean,
): Promise<void> {
  const q = sqlQueue(ctx.db);
  const accountId = acct.id;
  const s = slot(ctx.now());
  if (acct.scopes.some((x) => GMAIL_SCOPE.test(x)))
    await q.enqueue(
      reconnect
        ? {
            kind: 'sync.gmail.incremental',
            userId,
            payload: { reason: 'reconnect', accountId },
            dedupeKey: `gmail-reconnect:${userId}:${accountId}:${s}`,
          }
        : {
            kind: 'sync.gmail.backfill',
            userId,
            payload: { phase: 'recent', accountId },
            dedupeKey: `gmail-backfill:${userId}:${accountId}:recent`,
          },
    );
  const tail = reconnect ? s : 'connect';
  if (acct.scopes.some((x) => CALENDAR_SCOPE.test(x)))
    await q.enqueue({
      kind: 'sync.calendar',
      userId,
      payload: { reason: reconnect ? 'reconnect' : 'connect', accountId },
      dedupeKey: `calendar-${reconnect ? 'reconnect' : 'connect'}:${userId}:${accountId}${reconnect ? `:${tail}` : ''}`,
    });
  if (acct.scopes.some((x) => CONTACTS_SCOPE.test(x)))
    await q.enqueue({
      kind: 'sync.contacts',
      userId,
      payload: { accountId },
      dedupeKey: `contacts-${reconnect ? 'reconnect' : 'connect'}:${userId}:${accountId}${reconnect ? `:${tail}` : ''}`,
    });
}

/**
 * /auth/google/callback for a state whose purpose is 'add_account'. Does not sign anyone in and writes no login code.
 * The address and Google id come from Google's id_token, never from the hint the student started with.
 */
export async function addGoogleAccount(ctx: Ctx, st: AddState): Promise<Response> {
  const base = st.redirect_to;
  const userId = st.user_id;
  const q = ctx.url.searchParams;
  if (!userId) return back(base, 'failed');
  if (q.get('error')) return back(base, 'denied');
  const code = q.get('code');
  if (!code) return back(base, 'failed');

  let granted: string | undefined;
  try {
    const tokens = await exchangeCode(ctx.google!, code, st.code_verifier);
    granted = tokens.refresh_token ?? tokens.access_token;
    if (!tokens.id_token || !tokens.refresh_token) return await refuse(ctx, undefined, base, 'failed');
    const claims = await verifyIdToken(ctx.google!, tokens.id_token);
    if (!claims.emailVerified) return await refuse(ctx, undefined, base, 'unverified');
    const scopes = (tokens.scope ?? '').split(/\s+/).filter(Boolean);

    const [me] = await ctx.db.sql<{ google_sub: string; email: string; deleted_at: Date | null }>`
      select google_sub, email, deleted_at from orbit.users where id = ${userId}::uuid`;
    if (!me || me.deleted_at) return await refuse(ctx, undefined, base, 'failed');
    // another Orbit account holds it: nothing is kept, and the access Google just gave is handed back
    if (await heldElsewhere(ctx.db, userId, claims.sub, claims.email))
      return await refuse(ctx, undefined, base, 'in_use');

    const mine = await googleAccounts(ctx.db, userId);
    const same = mine.find(
      (a) =>
        a.externalAccountId === claims.sub || (a.email ?? '').toLowerCase() === claims.email.toLowerCase(),
    );
    const vault = sqlVault(ctx.db);

    if (same) {
      // already connected and working: nothing to do (the secret in Vault is left as it is)
      if (same.status === 'active') return await refuse(ctx, undefined, base, 'already_connected');
      // signed out: the same account signed back in. Its secret is replaced in place and its sync resumes.
      const name = same.isPrimary ? googleRefreshName(userId) : googleAccountRefreshName(same.id, userId);
      const secretId = await vault.put(name, tokens.refresh_token);
      await ctx.db.sql`
        update orbit.integration_accounts
           set token_secret_id = ${secretId}::uuid, scopes = ${scopes}::text[], status = 'active', last_error = null,
               email = ${claims.email}, external_account_id = coalesce(external_account_id, ${claims.sub})
         where id = ${same.id}::uuid and user_id = ${userId}::uuid and provider = 'google'`;
      await audit(ctx.db, userId, 'google.account_reconnected', same.id, scopes.length);
      await queueFirstSyncs(ctx, userId, { id: same.id, scopes }, true);
      return back(base, 'reconnected');
    }

    // the sign-in address itself, with no row of its own yet, is the primary's and is not added a second time
    if (claims.sub === me.google_sub || claims.email.toLowerCase() === me.email.toLowerCase())
      return await refuse(ctx, undefined, base, 'already_connected');
    if (mine.length >= MAX_GOOGLE_ACCOUNTS) return await refuse(ctx, granted, base, 'too_many');

    const id = await ctx.db.begin(async (tx) => {
      const [row] = await tx.sql<{ id: string }>`
        insert into orbit.integration_accounts (user_id, provider, email, scopes, status, external_account_id,
                                                is_primary, last_error)
        values (${userId}::uuid, 'google', ${claims.email}, ${scopes}::text[], 'active', ${claims.sub}, false, null)
        returning id`;
      const accountId = row!.id;
      const secretId = await sqlVault(tx).put(
        googleAccountRefreshName(accountId, userId),
        tokens.refresh_token!,
      );
      await tx.sql`update orbit.integration_accounts set token_secret_id = ${secretId}::uuid where id = ${accountId}::uuid`;
      return accountId;
    });
    await claimAddress(ctx.db, userId, claims.email);
    await audit(ctx.db, userId, 'google.account_added', id, scopes.length);
    await queueFirstSyncs(ctx, userId, { id, scopes }, false);
    return back(base, 'added');
  } catch {
    return back(base, 'failed');
  }
}

/**
 * Sends the student back to Settings with the outcome. `granted` is handed back to Google only when nothing else in
 * Orbit can hold that grant (revoking a grant ends every token the same Google account gave Orbit, so an address
 * another Orbit account holds is never revoked here).
 */
async function refuse(
  ctx: Ctx,
  granted: string | undefined,
  base: string,
  outcome: AddOutcome | 'unverified',
): Promise<Response> {
  if (granted) await revokeToken({ fetch: ctx.fetch }, granted).catch(() => false);
  return back(base, outcome);
}

async function audit(db: Db, userId: string, action: string, accountId: string, scopes: number) {
  await db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${userId}::uuid, 'user', ${action}, 'integration_accounts', ${accountId}, ${{ scopes }}::jsonb)`;
}

/**
 * The sign-in account's mail and calendar, connected through Composio: both connections are deleted there and the
 * account goes back to being the sign-in only. Said to have worked only when Composio let go.
 */
async function disconnectMail(ctx: Ctx, acct: GoogleAccountRow): Promise<Response> {
  const released = await deleteConnections(ctx.services().env.composioKey, ctx.fetch, acct.connectionIds);
  if (released === 'failed')
    throw new HttpError(502, 'upstream', 'That did not go through. Try again in a minute.');
  await ctx.db.sql`
    update orbit.integration_accounts
       set via = 'google', connection_ids = null, scopes = ${['openid', 'email', 'profile']}::text[],
           status = 'active', last_error = null
     where id = ${acct.id}::uuid and user_id = ${ctx.userId!}::uuid and provider = 'google'`;
  await audit(ctx.db, ctx.userId!, 'google.mail_disconnected', acct.id, 0);
  return json(200, { ok: true });
}

export async function googleDisconnect(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.req);
  const id = body.id;
  if (!isUuid(id)) throw badRequest('id is required');
  const userId = ctx.userId!;
  const acct: GoogleAccountRow | undefined = await googleAccountById(ctx.db, userId, id);
  if (!acct) throw notFound('No such Google account');
  if (acct.isPrimary && acct.via === 'composio') return disconnectMail(ctx, acct);
  if (acct.isPrimary)
    throw new HttpError(
      409,
      'primary_account',
      'This is the account you signed in with, so it cannot be disconnected. Delete your Orbit account to remove it.',
    );
  // best effort at Google: the watch is stopped and the token revoked; the row goes either way
  await releaseGoogleToken({ db: ctx.db, google: ctx.google, fetch: ctx.fetch }, acct.tokenSecretId);
  await deleteConnections(ctx.services().env.composioKey, ctx.fetch, acct.connectionIds);
  await ctx.db.sql`
    delete from orbit.integration_accounts
     where id = ${acct.id}::uuid and user_id = ${userId}::uuid and provider = 'google' and not is_primary`;
  if (acct.tokenSecretId)
    await sqlVault(ctx.db)
      .delete(acct.tokenSecretId)
      .catch(() => undefined);
  await audit(ctx.db, userId, 'google.account_disconnected', acct.id, acct.scopes.length);
  return json(200, { ok: true });
}

export const GOOGLE_ACCOUNT_ROUTES: Record<string, Route> = {
  '/google/accounts/add/start': { method: 'POST', auth: true, google: true, run: googleAddStart },
  '/google/accounts/disconnect': { method: 'POST', auth: true, run: googleDisconnect },
};
