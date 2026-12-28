/**
 * Sign-in and sessions (§12.1, §11.2).
 *
 *   GET  /auth/google/start?redirect=<app url>  → 302 to Google's consent screen (PKCE S256, phase-1 scopes)
 *   GET  /auth/google/callback?code&state       → user, self person, Vault refresh token, integration row,
 *                                                 login code → 302 <app>/auth/done#code=…  (errors: #error=…).
 *                                                 While the owner's `signups` switch is off (switches.ts) someone
 *                                                 with no account comes back with #error=signups_closed and the
 *                                                 sentence to show in `message`; nothing is stored for them, and
 *                                                 people who already have an account sign in as usual.
 *                                                 The first import of their mail is queued here only for a member;
 *                                                 for anyone else it starts when they become one.
 *   POST /auth/session {code}                   → {accessToken, refreshToken, expiresAt, user, isOwner, features}
 *   POST /auth/refresh {refreshToken}           → a rotated pair
 *   POST /auth/logout {refreshToken?}           → revokes this session
 *   GET  /auth/me                               → {user, isOwner, features}: isOwner when the user is ORBIT_OWNER_ID;
 *                                                 features, the ones offered now (plan 44 §9.4)
 */
import { normalizeEmail, parseName } from '@orbit/core/text/normalize';
import { composioConfigOf } from '../_shared/composio.ts';
import { randomToken } from '../_shared/crypto.ts';
import type { Db } from '../_shared/db.ts';
import { featureOffered, featuresShownTo } from '../_shared/features.ts';
import { queueFirstImport } from '../_shared/firstImport.ts';
import {
  authUrl,
  exchangeCode,
  PHASE1_SCOPES,
  pkcePair,
  revokeToken,
  verifyIdToken,
} from '../_shared/google.ts';
import { badRequest, json, readJson, redirect, unauthorized } from '../_shared/http.ts';
import { isMember } from '../_shared/membership.ts';
import { localhostAllowed } from '../_shared/origins.ts';
import {
  createLoginCode,
  createSession,
  redeemLoginCode,
  refreshSession,
  revokeSession,
} from '../_shared/session.ts';
import { actionOn, SIGNUPS_CLOSED_TEXT } from '../_shared/switches.ts';
import { googleRefreshName, sqlVault } from '../_shared/vault.ts';
import type { Ctx } from './api.ts';
import { isOwner } from './routes/admin.ts';
import { ADD_ACCOUNT_PURPOSE, addGoogleAccount } from './routes/googleAccounts.ts';

const STATE_TTL_MS = 10 * 60_000;

/**
 * Where a sign-in may return to: the configured app's origin, or a local dev server while ORBIT_ALLOW_LOCALHOST=1
 * (origins.ts; never in production, where a login code must not be handed to a page on someone's own machine).
 * Returns the base URL (origin + path, no query or hash, no trailing slash), or undefined when it is not allowed.
 */
export function safeRedirect(raw: string | null, appUrl: string): string | undefined {
  if (!raw) return appUrl;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return undefined;
  }
  const app = new URL(appUrl);
  const local =
    u.protocol === 'http:' &&
    (u.hostname === 'localhost' || u.hostname === '127.0.0.1') &&
    localhostAllowed();
  if (u.origin !== app.origin && !local) return undefined;
  if (u.username || u.password) return undefined;
  return `${u.origin}${u.pathname}`.replace(/\/+$/, '');
}

export function done(base: string, fragment: Record<string, string>): Response {
  return redirect(`${base}/auth/done#${new URLSearchParams(fragment)}`);
}

const SIGN_IN_SCOPES = ['openid', 'email', 'profile'];
const readsMail = (scopes: readonly string[] | null | undefined) =>
  !!scopes?.some((s) => s.endsWith('gmail.readonly'));

/**
 * What the sign-in asks Google for: everything, unless the owner has turned Google through Composio on for everyone. Then
 * it is the name and the address only, and mail and calendar are connected in a step of their own (googleConnect.ts).
 */
async function signInScopes(ctx: Ctx): Promise<string[]> {
  const on = await featureOffered(ctx.db, 'google_via_composio', ctx.env.features ?? []);
  return on && composioConfigOf(ctx.services().env) ? SIGN_IN_SCOPES : PHASE1_SCOPES;
}

export async function googleStart(ctx: Ctx): Promise<Response> {
  const target = safeRedirect(ctx.url.searchParams.get('redirect'), ctx.env.appUrl);
  if (!target) return done(ctx.env.appUrl, { error: 'bad_redirect' });
  const state = randomToken(32);
  const { verifier, challenge } = await pkcePair();
  const now = ctx.now();
  const scopes = await signInScopes(ctx);
  await ctx.db.sql`
    insert into orbit.oauth_states (state, code_verifier, redirect_to, scopes, created_at, expires_at)
    values (${state}, ${verifier}, ${target}, ${scopes}::text[], ${now}::timestamptz,
            ${new Date(now.getTime() + STATE_TTL_MS)}::timestamptz)`;
  // connecting an app: the student picks which account, rather than the one this browser used last
  const selectAccount = ctx.url.searchParams.get('choose') === '1';
  return redirect(authUrl(ctx.google!, { state, challenge, scopes, selectAccount }));
}

export async function googleCallback(ctx: Ctx): Promise<Response> {
  const q = ctx.url.searchParams;
  const state = q.get('state');
  if (!state) return done(ctx.env.appUrl, { error: 'invalid_state' });
  const [st] = await ctx.db.sql<{
    code_verifier: string;
    redirect_to: string;
    expires_at: Date;
    user_id: string | null;
    purpose: string | null;
    scopes: string[];
  }>`
    delete from orbit.oauth_states where state = ${state}
    returning code_verifier, redirect_to, expires_at, user_id, purpose, scopes`;
  if (!st || new Date(st.expires_at).getTime() < ctx.now().getTime())
    return done(ctx.env.appUrl, { error: 'invalid_state' });
  // a signed-in student adding another Google account: no sign-in, no login code (routes/googleAccounts.ts)
  if (st.purpose === ADD_ACCOUNT_PURPOSE) return addGoogleAccount(ctx, st);
  const back = st.redirect_to;
  const googleError = q.get('error');
  if (googleError)
    return done(back, { error: /^[a-z_]{1,40}$/.test(googleError) ? googleError : 'google_error' });
  const code = q.get('code');
  if (!code) return done(back, { error: 'no_code' });

  // what Google just granted, so a sign-up that is refused can hand it straight back
  let granted: string | undefined;
  try {
    const tokens = await exchangeCode(ctx.google!, code, st.code_verifier);
    granted = tokens.refresh_token ?? tokens.access_token;
    if (!tokens.id_token) return done(back, { error: 'no_id_token' });
    const claims = await verifyIdToken(ctx.google!, tokens.id_token);
    if (!claims.emailVerified) return done(back, { error: 'email_unverified' });
    const scopes = (tokens.scope ?? '').split(/\s+/).filter(Boolean);
    const userId = await ctx.db.begin((tx) =>
      upsertGoogleUser(tx, {
        ...claims,
        scopes,
        refreshToken: tokens.refresh_token,
        nameOnly: !readsMail(st.scopes) && !st.user_id,
      }),
    );
    if (!userId) return done(back, { error: 'account_deleted' });
    // the first import of their mail starts only for a member; someone who has not paid yet gets it when they do
    // (a code accepted, a checkout completed: _shared/firstImport.ts)
    if (scopes.some((s) => s.endsWith('gmail.readonly')) && (await isMember(ctx.db, userId, ctx.env.ownerId)))
      await queueFirstImport(ctx.db, userId);
    const loginCode = await createLoginCode(ctx.db, userId, ctx.now());
    return done(back, { code: loginCode });
  } catch (e) {
    if (e instanceof SignupsClosed) {
      // Orbit keeps nothing for them, so the access Google just gave is revoked rather than left standing
      if (granted) await revokeToken({ fetch: ctx.fetch }, granted).catch(() => false);
      return done(back, { error: 'signups_closed', message: SIGNUPS_CLOSED_TEXT });
    }
    return done(back, { error: 'sign_in_failed' });
  }
}

/** Thrown for someone with no account while the owner's `signups` switch is off. Nothing was stored for them. */
export class SignupsClosed extends Error {
  constructor() {
    super(SIGNUPS_CLOSED_TEXT);
    this.name = 'SignupsClosed';
  }
}

export interface GoogleSignIn {
  sub: string;
  email: string;
  name?: string;
  givenName?: string;
  familyName?: string;
  picture?: string;
  scopes: string[];
  refreshToken?: string;
  /** the sign-in asked only who they are: what it was not given says nothing about the mail access they gave before */
  nameOnly?: boolean;
}

/**
 * The user by Google `sub`, their self person with an email identity, the refresh token in Vault and the Google
 * integration row. Returns the user id, or null when the account is being deleted. While the owner's `signups`
 * switch is off, a Google account Orbit has never seen is refused (`SignupsClosed`) before anything is written; one
 * that already has an Orbit account signs in as always.
 */
export async function upsertGoogleUser(db: Db, g: GoogleSignIn): Promise<string | null> {
  if (!(await actionOn(db, 'signups'))) {
    const [known] = await db.sql<{ id: string }>`select id from orbit.users where google_sub = ${g.sub}`;
    if (!known) throw new SignupsClosed();
  }
  const name = parseName(g.name ?? [g.givenName, g.familyName].filter(Boolean).join(' '));
  const first = g.givenName ?? (name.first || null);
  const last = g.familyName ?? (name.last || null);
  const full = g.name ?? (name.full || null);
  const [user] = await db.sql<{ id: string; deleted_at: Date | null }>`
    insert into orbit.users (google_sub, email, full_name, first_name, last_name, avatar_url, last_seen_at)
    values (${g.sub}, ${g.email}, ${full}, ${first}, ${last}, ${g.picture ?? null}, now())
    on conflict (google_sub) do update set
      email = excluded.email,
      full_name = coalesce(orbit.users.full_name, excluded.full_name),
      first_name = coalesce(orbit.users.first_name, excluded.first_name),
      last_name = coalesce(orbit.users.last_name, excluded.last_name),
      avatar_url = coalesce(excluded.avatar_url, orbit.users.avatar_url),
      last_seen_at = now()
    returning id, deleted_at`;
  if (!user || user.deleted_at) return null;
  const userId = user.id;

  const display = full ?? g.email;
  await db.sql`
    insert into orbit.people (user_id, is_self, display_name, first_name, last_name, name_norm, primary_email,
                              photo_url, sources, first_seen_at)
    values (${userId}::uuid, true, ${display}, ${first}, ${last}, ${name.normalized || normalizeEmail(g.email)},
            ${g.email}, ${g.picture ?? null}, ${['google']}::text[], now())
    on conflict (user_id) where is_self do nothing`;
  const [self] = await db.sql<{ id: string }>`
    select id from orbit.people where user_id = ${userId}::uuid and is_self`;
  await db.sql`
    insert into orbit.person_identities (user_id, person_id, kind, value_norm, value_raw, source)
    values (${userId}::uuid, ${self!.id}::uuid, 'email', ${normalizeEmail(g.email)}, ${g.email}, 'google')
    on conflict (user_id, kind, value_norm) do nothing`;

  // mail connected through Composio is not this sign-in's to change, and neither is working mail access given to Orbit's
  // own app before, when this sign-in asked for a name only: both keep their permissions, token and status
  const [had] = await db.sql<{ via: string; status: string; scopes: string[] | null }>`
    select via, status, scopes from orbit.integration_accounts
     where user_id = ${userId}::uuid and provider = 'google' and external_account_id = ${g.sub}`;
  if (
    had?.via === 'composio' ||
    (g.nameOnly && !readsMail(g.scopes) && had?.status === 'active' && readsMail(had.scopes))
  ) {
    await db.sql`
      update orbit.integration_accounts set email = ${g.email}
       where user_id = ${userId}::uuid and provider = 'google' and external_account_id = ${g.sub}`;
    await auditSignIn(db, userId, had.scopes?.length ?? 0);
    return userId;
  }

  const secretId = g.refreshToken ? await sqlVault(db).put(googleRefreshName(userId), g.refreshToken) : null;
  // the sign-in account is the primary one; a student may have added other Google accounts, which this never touches
  await db.sql`
    insert into orbit.integration_accounts (user_id, provider, email, scopes, status, token_secret_id, last_error,
                                            external_account_id, is_primary)
    values (${userId}::uuid, 'google', ${g.email}, ${g.scopes}::text[],
            ${secretId ? 'active' : 'needs_reauth'}, ${secretId}::uuid, null, ${g.sub}, true)
    on conflict (user_id, external_account_id) where provider = 'google' and external_account_id is not null
    do update set
      email = excluded.email,
      scopes = excluded.scopes,
      token_secret_id = coalesce(excluded.token_secret_id, orbit.integration_accounts.token_secret_id),
      status = case when coalesce(excluded.token_secret_id, orbit.integration_accounts.token_secret_id) is null
                    then 'needs_reauth' else 'active' end,
      last_error = null`;
  await auditSignIn(db, userId, g.scopes.length);
  return userId;
}

async function auditSignIn(db: Db, userId: string, scopes: number): Promise<void> {
  await db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${userId}::uuid, 'user', 'auth.sign_in', 'users', ${userId}, ${{ scopes }}::jsonb)`;
}

export interface UserView {
  id: string;
  email: string;
  fullName: string | null;
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
  school: string | null;
  gradYear: number | null;
  timezone: string;
  autonomyLevel: number;
  settings: Record<string, unknown>;
  onboarding: Record<string, unknown>;
  createdAt: string;
}

export async function loadUser(db: Db, userId: string): Promise<UserView | null> {
  const [u] = await db.sql<Record<string, unknown>>`
    select id, email, full_name, first_name, last_name, avatar_url, school, grad_year, timezone, autonomy_level,
           settings, onboarding, created_at
      from orbit.users where id = ${userId}::uuid and deleted_at is null`;
  if (!u) return null;
  return {
    id: u.id as string,
    email: u.email as string,
    fullName: (u.full_name as string) ?? null,
    firstName: (u.first_name as string) ?? null,
    lastName: (u.last_name as string) ?? null,
    avatarUrl: (u.avatar_url as string) ?? null,
    school: (u.school as string) ?? null,
    gradYear: (u.grad_year as number) ?? null,
    timezone: u.timezone as string,
    autonomyLevel: Number(u.autonomy_level),
    settings: (u.settings as Record<string, unknown>) ?? {},
    onboarding: (u.onboarding as Record<string, unknown>) ?? {},
    createdAt: new Date(u.created_at as string).toISOString(),
  };
}

export async function session(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.req);
  if (typeof body.code !== 'string') throw badRequest('code is required');
  const userId = await redeemLoginCode(ctx.db, body.code, ctx.now());
  if (!userId) throw unauthorized('that sign-in link has expired; sign in again');
  const user = await loadUser(ctx.db, userId);
  if (!user) throw unauthorized('sign in again');
  const t = await createSession(ctx.db, ctx.session, userId, ctx.req.headers.get('user-agent'));
  return json(200, {
    accessToken: t.accessToken,
    refreshToken: t.refreshToken,
    expiresAt: t.expiresAt,
    user,
    isOwner: isOwner({ env: ctx.env, userId }),
    features: await shownFeatures(ctx, isOwner({ env: ctx.env, userId })),
  });
}

/** The features the app shows this student. Connecting through Composio is left out until its keys are set. */
async function shownFeatures(ctx: Ctx, owner: boolean): Promise<string[]> {
  const on = await featuresShownTo(ctx.db, ctx.env.features ?? [], owner);
  return on.filter((f) => f !== 'google_via_composio' || !!composioConfigOf(ctx.services().env));
}

export async function refresh(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.req);
  if (typeof body.refreshToken !== 'string') throw badRequest('refreshToken is required');
  const t = await refreshSession(ctx.db, ctx.session, body.refreshToken);
  if (!t) throw unauthorized('the session has ended; sign in again');
  return json(200, { accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt });
}

export async function logout(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.req, { optional: true });
  const now = ctx.now();
  await ctx.db.sql`
    update orbit.sessions set revoked_at = ${now}::timestamptz
     where id = ${ctx.sessionId!}::uuid and user_id = ${ctx.userId!}::uuid and revoked_at is null`;
  if (typeof body.refreshToken === 'string') await revokeSession(ctx.db, body.refreshToken, now);
  return json(200, { ok: true });
}

/** The signed-in user, and whether they are the owner (ORBIT_OWNER_ID), so the browser can show the owner's views. */
export async function me(ctx: Ctx): Promise<Response> {
  const user = await loadUser(ctx.db, ctx.userId!);
  if (!user) throw unauthorized();
  return json(200, {
    user,
    isOwner: isOwner(ctx),
    features: await shownFeatures(ctx, isOwner(ctx)),
  });
}
