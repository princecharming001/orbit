/**
 * The user's data rights (§10.3, §14):
 *   POST /account/export                → every row Orbit holds for the user, as JSON (secrets and hashes left out):
 *                                           every table with a user_id column, and the friend tables, which name the
 *                                           student by other columns (`FRIEND_TABLES`)
 *   POST /account/delete {confirm:'DELETE'} → best-effort provider cleanup (Gmail watch stop, Google token revoke,
 *                                           the student's own LinkedIn and Instagram accounts released at Unipile,
 *                                           Zoom and X tokens revoked), then orbit.delete_user
 *
 * Unipile is shared with another product. The cleanup never lists accounts: it only ever names the account ids
 * recorded on THIS student's own rows in orbit.integration_accounts, and an Instagram account is released only after
 * Unipile confirms it is an Instagram account Orbit named for this student, as the student's own Disconnect does.
 */

import { type ConnectionIds, deleteConnections } from '../_shared/composio.ts';
import type { Db, Row } from '../_shared/db.ts';
import type { GoogleConfig } from '../_shared/google.ts';
import { releaseGoogleToken, worstRelease } from '../_shared/googleAccounts.ts';
import { badRequest, json, readJson } from '../_shared/http.ts';
import { deleteUnipileAccount, getUnipileAccount } from '../_shared/providers/unipileAccounts.ts';
import { xRevoke } from '../_shared/social/x/oauth.ts';
import { sqlVault } from '../_shared/vault.ts';
import { zoomKeys, zoomRevoke } from '../_shared/zoom.ts';
import type { Ctx } from './api.ts';

/** Never exported: auth plumbing whose only content is hashes or verifiers. */
const SKIP_TABLES = new Set(['login_codes', 'oauth_states', 'extension_codes']);
/** Never exported columns, per table ('*' = every table). */
const SKIP_COLUMNS: Record<string, string[]> = {
  '*': ['embedding'],
  sessions: ['refresh_hash'],
  extension_tokens: ['token_hash'],
  // pictures, up to 40 MB a day: which there were is listed, the pictures themselves would not fit an answer
  feedback_shots: ['bytes'],
  integration_accounts: ['token_secret_id'],
  // the code in an invite link lets whoever holds it accept the invite
  friend_invites: ['code'],
  // who the other person in a bounty chat is and what was last written there, which may be their words
  bounty_chats: ['last_text', 'other_name', 'other_avatar_url'],
};
/** Columns that hold one side's words in a table both sides export: blank unless this column is the student. */
const OWN_WORDS_COLUMNS: Record<string, { column: string; writer: string }> = {
  group_bounty_claims: { column: 'note', writer: 'user_id' },
};
/**
 * The friend tables (20261101_orbit_friends.sql) name the student by other columns than user_id: each is exported
 * where any of these columns is the student. A friendship and an introduction ask have two sides, and both are the
 * student's to see.
 */
export const FRIEND_TABLES: Record<string, string[]> = {
  friend_invites: ['from_user_id'],
  friendships: ['a', 'b'],
  friend_share_settings: ['owner_user_id'],
  friend_shares: ['owner_user_id'],
  friend_intro_asks: ['asker_user_id', 'friend_user_id'],
  // a bounty claim: the helper's side (user_id) and the asker's
  group_bounty_claims: ['user_id', 'asker_user_id'],
};

export async function exportUser(db: Db, userId: string) {
  const tables = await db.sql<{ table_name: string }>`
    select c.table_name from information_schema.columns c
      join information_schema.tables b on b.table_schema = c.table_schema and b.table_name = c.table_name
     where c.table_schema = 'orbit' and c.column_name = 'user_id' and b.table_type = 'BASE TABLE'
     order by c.table_name`;
  const data: Record<string, Row[]> = {};
  const [user] = await db.sql<{
    row: Row;
  }>`select to_jsonb(u) as row from orbit.users u where u.id = ${userId}::uuid`;
  data.users = user ? [user.row] : [];
  for (const { table_name } of tables) {
    if (SKIP_TABLES.has(table_name) || !/^[a-z_]+$/.test(table_name)) continue;
    const drop = [...SKIP_COLUMNS['*']!, ...(SKIP_COLUMNS[table_name] ?? [])]
      .map((c) => ` - '${c}'`)
      .join('');
    const rows = await db.query<{ row: Row }>(
      `select to_jsonb(t)${drop} as row from orbit.${table_name} t where t.user_id = $1::uuid`,
      [userId],
    );
    data[table_name] = rows.map((r) => r.row);
  }
  // the friend tables, by their own columns (only those that exist in this database)
  const present = await db.sql<{ table_name: string }>`
    select table_name from information_schema.tables
     where table_schema = 'orbit' and table_type = 'BASE TABLE' and table_name = any(${Object.keys(FRIEND_TABLES)}::text[])`;
  for (const { table_name } of present) {
    const cols = FRIEND_TABLES[table_name];
    if (!cols || !/^[a-z_]+$/.test(table_name)) continue;
    const drop = [...SKIP_COLUMNS['*']!, ...(SKIP_COLUMNS[table_name] ?? [])]
      .map((c) => ` - '${c}'`)
      .join('');
    const where = cols.map((c) => `t.${c} = $1::uuid`).join(' or ');
    const rows = await db.query<{ row: Row }>(
      `select to_jsonb(t)${drop} as row from orbit.${table_name} t where ${where}`,
      [userId],
    );
    const own = OWN_WORDS_COLUMNS[table_name];
    data[table_name] = rows.map(({ row }) =>
      own && row[own.writer] !== userId ? { ...row, [own.column]: null } : row,
    );
  }
  return data;
}

export async function accountExport(ctx: Ctx): Promise<Response> {
  const data = await exportUser(ctx.db, ctx.userId!);
  await ctx.db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id)
    values (${ctx.userId!}::uuid, 'user', 'account.export', 'users', ${ctx.userId!})`;
  return json(
    200,
    { exportedAt: ctx.now().toISOString(), format: 'orbit-export-v1', data },
    { 'content-disposition': 'attachment; filename="orbit-export.json"' },
  );
}

export type Cleanup = 'done' | 'skipped' | 'failed';

export interface CleanupDeps {
  db: Db;
  google: GoogleConfig | undefined;
  fetch: typeof fetch;
  unipileKey?: string;
  unipileBase?: string;
  /** COMPOSIO_API_KEY: a Google account connected through Composio is let go there (_shared/composio.ts) */
  composioKey?: string;
  /** Zoom's app keys, when Zoom is set up: the student's Zoom token is revoked with them */
  zoom?: { clientId: string; clientSecret: string };
  /** X's app keys, when X is set up: the student's X token is revoked with them */
  x?: { clientId?: string; clientSecret?: string };
}

export interface CleanupResult {
  gmailStop: Cleanup;
  googleRevoke: Cleanup;
  /** the student's own LinkedIn account at Unipile */
  unipile: Cleanup;
  /** the student's own Instagram account at Unipile */
  instagram: Cleanup;
  zoom: Cleanup;
  x: Cleanup;
}

/** A token kept in Vault, or null when it is gone or cannot be read. */
async function secret(db: Db, id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  try {
    return await sqlVault(db).get(id);
  } catch {
    return null;
  }
}

/** Provider-side cleanup before the rows go. Every step is best-effort and reported, never fatal. */
export async function providerCleanup(deps: CleanupDeps, userId: string): Promise<CleanupResult> {
  const out: CleanupResult = {
    gmailStop: 'skipped',
    googleRevoke: 'skipped',
    unipile: 'skipped',
    instagram: 'skipped',
    zoom: 'skipped',
    x: 'skipped',
  };
  // only this student's own rows: every account id and token named below comes from here
  const accounts = await deps.db.sql<{
    provider: string;
    token_secret_id: string | null;
    external_account_id: string | null;
    access_secret_id: string | null;
    connection_ids: ConnectionIds | null;
  }>`
    select provider, token_secret_id, external_account_id, connection_ids,
           sync_state->provider->>'accessSecretId' as access_secret_id
      from orbit.integration_accounts where user_id = ${userId}::uuid`;
  const googleRows = accounts.filter((a) => a.provider === 'google');
  const linkedin = accounts.find((a) => a.provider === 'linkedin');
  const instagram = accounts.find((a) => a.provider === 'instagram');
  const zoom = accounts.find((a) => a.provider === 'zoom');
  const x = accounts.find((a) => a.provider === 'x');

  // every Google account the student connected, the primary and the ones added later
  if (googleRows.length) {
    const released = [];
    for (const g of googleRows) released.push(await releaseGoogleToken(deps, g.token_secret_id));
    const composio: Cleanup[] = [];
    for (const g of googleRows)
      composio.push(await deleteConnections(deps.composioKey, deps.fetch, g.connection_ids));
    out.gmailStop = worstRelease(released.map((r) => r.gmailStop));
    out.googleRevoke = worstRelease([...released.map((r) => r.googleRevoke), ...composio]);
  }

  // a LinkedIn shared with another Orbit account of the same person stays linked for that account
  const sharedLinkedin = linkedin?.external_account_id
    ? (
        await deps.db.sql`
          select 1 from orbit.integration_accounts a join orbit.users u on u.id = a.user_id
           where a.provider = 'linkedin' and a.external_account_id = ${linkedin.external_account_id}
             and a.user_id <> ${userId}::uuid and u.deleted_at is null`
      ).length > 0
    : false;
  if (sharedLinkedin) out.unipile = 'done';
  else if (linkedin?.external_account_id && deps.unipileKey && deps.unipileBase) {
    try {
      const r = await deps.fetch(
        `${deps.unipileBase}/api/v1/accounts/${encodeURIComponent(linkedin.external_account_id)}`,
        { method: 'DELETE', headers: { 'X-API-KEY': deps.unipileKey, accept: 'application/json' } },
      );
      await r.body?.cancel();
      out.unipile = r.ok || r.status === 404 ? 'done' : 'failed';
    } catch {
      out.unipile = 'failed';
    }
  }

  // the student's own Instagram at Unipile: looked up by the one id on their row, and released only when Unipile
  // says it is an Instagram account Orbit named for this student (the check their own Disconnect makes)
  if (instagram?.external_account_id && deps.unipileKey && deps.unipileBase) {
    const opts = { fetch: deps.fetch, apiKey: deps.unipileKey, baseUrl: deps.unipileBase };
    const id = instagram.external_account_id;
    try {
      const one = await getUnipileAccount(opts, id);
      if (!one.ok) out.instagram = 'failed';
      else if (!one.value)
        out.instagram = 'done'; // already gone at Unipile
      else if (
        (one.value.type ?? '').toUpperCase() === 'INSTAGRAM' &&
        (one.value.name ?? '').toLowerCase() === userId.toLowerCase()
      )
        out.instagram = (await deleteUnipileAccount(opts, id)).ok ? 'done' : 'failed';
      // an id that is not this student's Instagram at Unipile is left alone, and reported as not done
      else out.instagram = 'failed';
    } catch {
      out.instagram = 'failed';
    }
  }

  // Zoom and X: the refresh token is revoked (which ends the access token too); failing that, the access token
  if (zoom && deps.zoom) {
    const cfg = { ...deps.zoom, redirectUri: '', fetch: deps.fetch };
    const tokens = [
      await secret(deps.db, zoom.token_secret_id),
      await secret(deps.db, zoom.access_secret_id),
    ];
    if (tokens.some(Boolean)) {
      let revoked = false;
      for (const token of tokens) if (token && !revoked) revoked = await zoomRevoke(cfg, token);
      out.zoom = revoked ? 'done' : 'failed';
    }
  }
  if (x && deps.x?.clientId && deps.x.clientSecret) {
    const cfg = {
      clientId: deps.x.clientId,
      clientSecret: deps.x.clientSecret,
      redirectUri: '',
      fetch: deps.fetch,
    };
    const refresh = await secret(deps.db, x.token_secret_id);
    const access = await secret(deps.db, x.access_secret_id);
    if (refresh || access) {
      let revoked = false;
      if (refresh) revoked = await xRevoke(cfg, refresh, 'refresh_token');
      if (!revoked && access) revoked = await xRevoke(cfg, access, 'access_token');
      out.x = revoked ? 'done' : 'failed';
    }
  }
  return out;
}

export async function accountDelete(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.req);
  if (body.confirm !== 'DELETE') throw badRequest("send {confirm: 'DELETE'} to delete the account");
  const cleanup = await providerCleanup(
    {
      db: ctx.db,
      google: ctx.google,
      fetch: ctx.fetch,
      unipileKey: ctx.env.unipileKey,
      unipileBase: ctx.env.unipileBase,
      composioKey: ctx.services().env.composioKey,
      zoom: await zoomKeys(ctx.env.zoom, ctx.db).catch(() => undefined),
      x: ctx.env.x,
    },
    ctx.userId!,
  );
  await ctx.db.sql`select orbit.delete_user(${ctx.userId!}::uuid)`;
  return json(200, { deleted: true, cleanup });
}
