/**
 * Orbit's own Google OAuth (§12.1, §14.1): the consent URL with PKCE (S256), the code exchange, id_token
 * verification against Google's JWKS, access tokens minted from the stored refresh token (cached per function
 * instance for their lifetime minus 5 minutes), `invalid_grant` → the account needs reconnecting, and revocation.
 * fetch, the JWKS and the clock are injectable for tests.
 */
import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from 'jose';
import { type ConnectionIds, composioTicket, DAILY_CALLS, IMPORT_DAILY_CALLS } from './composio.ts';
import { base64url, randomToken, sha256Bytes } from './crypto.ts';
import type { Db } from './db.ts';
import type { Vault } from './vault.ts';

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
export const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

const G = 'https://www.googleapis.com/auth/';
/** Sign-in plus the onboarding consent of §14.1 (Gmail read + send, Calendar read, contacts), on one screen. */
export const PHASE1_SCOPES = [
  'openid',
  'email',
  'profile',
  `${G}gmail.readonly`,
  `${G}gmail.send`,
  `${G}calendar.readonly`,
  `${G}contacts.other.readonly`,
  `${G}contacts.readonly`,
];
/** Asked incrementally the first time the user books a call from Orbit. */
export const CALENDAR_EVENTS_SCOPE = `${G}calendar.events`;

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetch?: typeof fetch;
  /** the key set id_tokens are verified against; Google's published JWKS by default */
  jwks?: JWTVerifyGetKey;
  now?: () => Date;
}

export class GoogleError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`google ${status} ${code}`);
  }
}

/** The refresh token no longer works (revoked, expired, or a Testing-mode token past 7 days). */
export class NeedsReauth extends Error {
  constructor() {
    super('needs_reauth');
  }
}

export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomToken(32);
  return { verifier, challenge: base64url(await sha256Bytes(verifier)) };
}

export function authUrl(
  cfg: Pick<GoogleConfig, 'clientId' | 'redirectUri'>,
  p: { state: string; challenge: string; scopes: string[]; loginHint?: string; selectAccount?: boolean },
): string {
  const q = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: 'code',
    access_type: 'offline',
    // adding another account must let the student pick which one, not reuse the one signed in to the browser
    prompt: p.selectAccount ? 'consent select_account' : 'consent',
    include_granted_scopes: 'true',
    code_challenge_method: 'S256',
    code_challenge: p.challenge,
    state: p.state,
    scope: p.scopes.join(' '),
  });
  if (p.loginHint) q.set('login_hint', p.loginHint);
  return `${GOOGLE_AUTH_URL}?${q}`;
}

export interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
  id_token?: string;
  token_type?: string;
}

async function tokenCall(cfg: GoogleConfig, form: Record<string, string>): Promise<TokenResponse> {
  const res = await (cfg.fetch ?? fetch)(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(15_000),
  });
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  if (!res.ok) throw new GoogleError(res.status, String(body.error ?? 'token_error'));
  if (typeof body.access_token !== 'string') throw new GoogleError(502, 'no_access_token');
  return body as unknown as TokenResponse;
}

export function exchangeCode(cfg: GoogleConfig, code: string, verifier: string): Promise<TokenResponse> {
  return tokenCall(cfg, {
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: cfg.redirectUri,
  });
}

export interface IdClaims {
  sub: string;
  email: string;
  emailVerified: boolean;
  name?: string;
  givenName?: string;
  familyName?: string;
  picture?: string;
}

let googleJwks: JWTVerifyGetKey | undefined;

/** Verifies signature, issuer, audience and expiry of a Google id_token. */
export async function verifyIdToken(cfg: GoogleConfig, idToken: string): Promise<IdClaims> {
  const keys = cfg.jwks ?? (googleJwks ??= createRemoteJWKSet(new URL(GOOGLE_JWKS_URL)));
  const { payload } = await jwtVerify(idToken, keys, {
    issuer: GOOGLE_ISSUERS,
    audience: cfg.clientId,
    currentDate: (cfg.now ?? (() => new Date()))(),
  });
  if (typeof payload.sub !== 'string' || typeof payload.email !== 'string')
    throw new GoogleError(400, 'id_token_claims');
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  return {
    sub: payload.sub,
    email: payload.email,
    emailVerified: payload.email_verified === true || payload.email_verified === 'true',
    name: str(payload.name),
    givenName: str(payload.given_name),
    familyName: str(payload.family_name),
    picture: str(payload.picture),
  };
}

/**
 * Whether a request is Google's Pub/Sub for one subscription: the token it signs each push with (`Authorization:
 * Bearer`) is Google's, was made for this address and names the service account the subscription was given.
 */
export async function isPubSubPush(
  authorization: string | null,
  want: { audience: string; email: string; jwks?: JWTVerifyGetKey; now?: () => Date },
): Promise<boolean> {
  const token = /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1];
  if (!token) return false;
  try {
    const keys = want.jwks ?? (googleJwks ??= createRemoteJWKSet(new URL(GOOGLE_JWKS_URL)));
    const { payload } = await jwtVerify(token, keys, {
      issuer: GOOGLE_ISSUERS,
      audience: want.audience,
      currentDate: (want.now ?? (() => new Date()))(),
    });
    return payload.email === want.email && payload.email_verified === true;
  } catch {
    return false;
  }
}

/** A fresh access token from a refresh token; `invalid_grant` → NeedsReauth. */
export async function refreshAccessToken(cfg: GoogleConfig, refreshToken: string): Promise<TokenResponse> {
  try {
    return await tokenCall(cfg, {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
    });
  } catch (e) {
    if (e instanceof GoogleError && e.code === 'invalid_grant') throw new NeedsReauth();
    throw e;
  }
}

/** Revokes a refresh or access token. True when Google accepted it (or it was already invalid). */
export async function revokeToken(cfg: Pick<GoogleConfig, 'fetch'>, token: string): Promise<boolean> {
  const res = await (cfg.fetch ?? fetch)(GOOGLE_REVOKE_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token }),
    signal: AbortSignal.timeout(10_000),
  });
  await res.body?.cancel();
  return res.ok || res.status === 400;
}

export interface TokenSource {
  /**
   * An access token for one of the user's Google accounts (their primary when none is named); throws NeedsReauth when
   * it must be reconnected. For an account connected through Composio it is a ticket that `composioFetch` turns into a
   * proxied call (composio.ts), so the fetch it is used with must be that one.
   */
  accessToken(userId: string, accountId?: string): Promise<string>;
  /** Drops the cached token (after a 401 from Google). */
  invalidate(userId: string, accountId?: string): void;
}

type TokenRow = {
  id: string;
  token_secret_id: string | null;
  status: string;
  via: string;
  connection_ids: ConnectionIds | null;
  importing: boolean;
};

/** How long a Composio ticket is kept: a reconnect in another instance is seen within this long. */
const TICKET_MS = 60_000;

/**
 * Access tokens per Google account, minted from the refresh token in Vault and cached for their lifetime minus 5
 * minutes. On `invalid_grant` that one account is marked needs_reauth so the chat's Setup line asks to reconnect;
 * the student's other accounts go on working.
 */
export function googleTokenSource(cfg: GoogleConfig, deps: { db: Db; vault: Vault }): TokenSource {
  // keyed by account id; the account that is named by no id is the primary, found once per user and remembered
  const cache = new Map<string, { token: string; until: number }>();
  const primaryOf = new Map<string, string>();
  const clock = () => (cfg.now ?? (() => new Date()))().getTime();
  const keyOf = (userId: string, accountId?: string) => accountId ?? primaryOf.get(userId);
  return {
    invalidate: (userId, accountId) => {
      const key = keyOf(userId, accountId);
      if (key) cache.delete(key);
      if (!accountId) primaryOf.delete(userId);
    },
    async accessToken(userId, accountId) {
      const known = keyOf(userId, accountId);
      const hit = known ? cache.get(known) : undefined;
      if (hit && hit.until > clock()) return hit.token;
      const [acct] = accountId
        ? await deps.db.sql<TokenRow>`
            select id, token_secret_id, status, via, connection_ids,
                   coalesce(sync_state->'gmail'->'backfill'->>'phase', '') <> 'complete' as importing
              from orbit.integration_accounts
             where id = ${accountId}::uuid and user_id = ${userId}::uuid and provider = 'google'`
        : await deps.db.sql<TokenRow>`
            select id, token_secret_id, status, via, connection_ids,
                   coalesce(sync_state->'gmail'->'backfill'->>'phase', '') <> 'complete' as importing
              from orbit.integration_accounts
             where user_id = ${userId}::uuid and provider = 'google'
             order by is_primary desc, created_at, id limit 1`;
      if (acct && !accountId) primaryOf.set(userId, acct.id);
      if (acct?.via === 'composio') {
        if (acct.status === 'needs_reauth' || acct.status === 'revoked') throw new NeedsReauth();
        const token = composioTicket({
          userId,
          ids: acct.connection_ids ?? {},
          cap: acct.importing ? IMPORT_DAILY_CALLS : DAILY_CALLS,
        });
        cache.set(acct.id, { token, until: clock() + TICKET_MS });
        return token;
      }
      if (!acct?.token_secret_id || acct.status === 'needs_reauth' || acct.status === 'revoked')
        throw new NeedsReauth();
      const refresh = await deps.vault.get(acct.token_secret_id);
      if (!refresh) throw new NeedsReauth();
      try {
        const t = await refreshAccessToken(cfg, refresh);
        cache.set(acct.id, {
          token: t.access_token,
          until: clock() + Math.max(0, t.expires_in - 300) * 1000,
        });
        return t.access_token;
      } catch (e) {
        if (e instanceof NeedsReauth)
          await deps.db.sql`
            update orbit.integration_accounts set status = 'needs_reauth', last_error = 'invalid_grant'
             where id = ${acct.id}::uuid`;
        throw e;
      }
    },
  };
}
