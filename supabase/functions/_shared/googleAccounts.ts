/**
 * A student can connect several Google accounts (personal, school, ...). One is the primary: the account they signed in
 * with (users.email, users.google_sub), the only one Orbit sends from. The rest only sync. These helpers find the
 * rows; a job or a call that names no account means the primary.
 */
import type { ConnectionIds } from './composio.ts';
import type { Db } from './db.ts';
import { type GoogleConfig, refreshAccessToken, revokeToken } from './google.ts';
import { sqlVault } from './vault.ts';

export interface GoogleAccountRow {
  id: string;
  email: string | null;
  status: string;
  scopes: string[];
  isPrimary: boolean;
  externalAccountId: string | null;
  tokenSecretId: string | null;
  /** how its Google is connected: Orbit's own app, or Composio (composio.ts) */
  via: 'google' | 'composio';
  connectionIds: ConnectionIds | null;
}

/**
 * The student's primary Google account id: the row marked primary, else their oldest one (a row written by code that
 * knows nothing of accounts is the first, and the database marks it; this is only the second line of defence).
 */
export async function primaryGoogleId(db: Db, userId: string): Promise<string | undefined> {
  const [r] = await db.sql<{ id: string }>`
    select id from orbit.integration_accounts
     where user_id = ${userId}::uuid and provider = 'google'
     order by is_primary desc, created_at, id limit 1`;
  return r?.id;
}

/** Every Google account of the student, the primary first. */
export async function googleAccounts(db: Db, userId: string): Promise<GoogleAccountRow[]> {
  const rows = await db.sql<{
    id: string;
    email: string | null;
    status: string;
    scopes: string[] | null;
    is_primary: boolean;
    external_account_id: string | null;
    token_secret_id: string | null;
    via: string;
    connection_ids: ConnectionIds | null;
  }>`
    select id, email, status, scopes, is_primary, external_account_id, token_secret_id, via, connection_ids
      from orbit.integration_accounts
     where user_id = ${userId}::uuid and provider = 'google'
     order by is_primary desc, created_at, id`;
  return rows.map((r, i) => ({
    id: r.id,
    email: r.email,
    status: r.status,
    scopes: r.scopes ?? [],
    isPrimary: r.is_primary || i === 0,
    externalAccountId: r.external_account_id,
    tokenSecretId: r.token_secret_id,
    via: r.via === 'composio' ? 'composio' : 'google',
    connectionIds: r.connection_ids,
  }));
}

/** One of the student's Google accounts by id; undefined when it is not theirs. */
export async function googleAccountById(
  db: Db,
  userId: string,
  accountId: string,
): Promise<GoogleAccountRow | undefined> {
  return (await googleAccounts(db, userId)).find((a) => a.id === accountId);
}

/**
 * Every address that is the student's own, lowercased: the sign-in address and the self person's email identities (which
 * is where an added Google account's address goes). Mail from one of them is the student's, not a stranger's.
 */
export async function ownEmails(db: Db, userId: string): Promise<string[]> {
  const rows = await db.sql<{ e: string }>`
    select lower(email) as e from orbit.users where id = ${userId}::uuid
    union
    select pi.value_norm as e from orbit.person_identities pi join orbit.people p on p.id = pi.person_id
     where pi.user_id = ${userId}::uuid and pi.kind = 'email' and p.is_self`;
  return rows.map((r) => r.e).filter(Boolean);
}

export type Release = 'done' | 'skipped' | 'failed';

/**
 * Lets go of one Google account at Google, best effort: Gmail's watch is stopped (an access token minted from the
 * refresh token) and the refresh token is revoked. Each step says whether it was done, skipped (nothing to do it with)
 * or failed; nothing here throws.
 */
export async function releaseGoogleToken(
  deps: { db: Db; google: GoogleConfig | undefined; fetch: typeof fetch },
  tokenSecretId: string | null | undefined,
): Promise<{ gmailStop: Release; googleRevoke: Release }> {
  const out: { gmailStop: Release; googleRevoke: Release } = {
    gmailStop: 'skipped',
    googleRevoke: 'skipped',
  };
  if (!tokenSecretId) return out;
  let refresh: string | null = null;
  try {
    refresh = await sqlVault(deps.db).get(tokenSecretId);
  } catch {
    refresh = null;
  }
  if (refresh && deps.google) {
    try {
      const t = await refreshAccessToken(deps.google, refresh);
      const r = await deps.fetch('https://gmail.googleapis.com/gmail/v1/users/me/stop', {
        method: 'POST',
        headers: { authorization: `Bearer ${t.access_token}` },
      });
      await r.body?.cancel();
      out.gmailStop = r.ok ? 'done' : 'failed';
    } catch {
      out.gmailStop = 'failed';
    }
  }
  if (refresh) {
    try {
      out.googleRevoke = (await revokeToken({ fetch: deps.fetch }, refresh)) ? 'done' : 'failed';
    } catch {
      out.googleRevoke = 'failed';
    }
  }
  return out;
}

/** Several accounts' outcomes as one: a failure shows, else a done, else skipped. */
export function worstRelease(all: Release[]): Release {
  return all.includes('failed') ? 'failed' : all.includes('done') ? 'done' : 'skipped';
}

/** The state of the whole connection when it has several accounts: the worst one wins. */
const WORSE = ['needs_reauth', 'error', 'revoked'];
export function worstStatus(statuses: string[]): string | undefined {
  for (const bad of WORSE) if (statuses.includes(bad)) return bad;
  return statuses[0];
}
