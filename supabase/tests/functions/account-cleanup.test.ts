/**
 * Account deletion and export, completed (launch audit item 11): the provider cleanup also releases the student's own
 * Instagram account at Unipile and revokes their Zoom and X tokens, and the export includes the friend tables.
 * Unipile, Zoom and X are fakes. The Unipile account is shared with another product, so these tests also pin down
 * what the cleanup must never do: list accounts, or touch an id that is not on this student's own rows.
 * (orbit.delete_user's own sweep is in sql/jobs.test.ts.)
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { createSession } from '../../functions/_shared/session.ts';
import { X_REVOKE_URL } from '../../functions/_shared/social/x/config.ts';
import { sqlVault } from '../../functions/_shared/vault.ts';
import { ZOOM_REVOKE_URL } from '../../functions/_shared/zoom.ts';
import { exportUser, FRIEND_TABLES, providerCleanup } from '../../functions/orbit-api/account.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import { type Call, jsonRes, recordingFetch } from '../helpers/google.ts';
import { freshDb, makeUser, type TestDb } from '../helpers/pglite.ts';

const UNIPILE = 'https://unipile.test';
const BASE = 'https://ref.supabase.co/functions/v1/orbit-api';
const SECRET = 'c2Vzc2lvbi1zZWNyZXQtcGxhY2Vob2xkZXItMzItYnl0ZXMhIQ==';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

/** Unipile as a map of account id to what it says the account is; Zoom and X accept a revoke unless told not to. */
function world(accounts: Record<string, { type: string; name: string }>, over: { revoke?: number } = {}) {
  const deleted: string[] = [];
  const rec = recordingFetch(async (c: Call) => {
    const u = new URL(c.url);
    const one = /^\/api\/v1\/accounts\/([^/]+)$/.exec(u.pathname);
    if (c.url.startsWith(UNIPILE) && one) {
      const id = decodeURIComponent(one[1]!);
      const a = accounts[id];
      if (!a || deleted.includes(id)) return jsonRes(404, { title: 'Account not found' });
      if (c.method === 'DELETE') {
        deleted.push(id);
        return jsonRes(200, { object: 'AccountDeleted' });
      }
      return jsonRes(200, { object: 'Account', id, ...a });
    }
    if (c.url === ZOOM_REVOKE_URL || c.url === X_REVOKE_URL)
      return jsonRes(over.revoke ?? 200, { status: 'success' });
    return jsonRes(200, {});
  });
  const unipile = () => rec.calls.filter((c) => c.url.startsWith(UNIPILE));
  return { ...rec, deleted, unipile };
}

const deps = (w: ReturnType<typeof world>, over: Record<string, unknown> = {}) => ({
  db: t.db,
  google: undefined,
  fetch: w.fetch,
  unipileKey: 'unipile-placeholder',
  unipileBase: UNIPILE,
  zoom: { clientId: 'zoom-client-placeholder', clientSecret: 'zoom-secret-placeholder' },
  x: { clientId: 'x-client-placeholder', clientSecret: 'x-secret-placeholder' },
  ...over,
});

async function account(
  userId: string,
  provider: string,
  over: { external?: string; refresh?: string; access?: string } = {},
) {
  const vault = sqlVault(t.db);
  const refreshId = over.refresh ? await vault.put(`${provider}_refresh:${userId}`, over.refresh) : null;
  const accessId = over.access ? await vault.put(`${provider}_access:${userId}`, over.access) : null;
  await t.db.sql`
    insert into orbit.integration_accounts (user_id, provider, external_account_id, status, token_secret_id, sync_state)
    values (${userId}::uuid, ${provider}, ${over.external ?? null}, 'active', ${refreshId}::uuid,
            ${accessId ? { [provider]: { accessSecretId: accessId } } : {}}::jsonb)`;
}

describe('the provider cleanup before an account is deleted', () => {
  it('releases the student’s own Instagram and LinkedIn at Unipile and revokes their Zoom and X tokens', async () => {
    const u = await makeUser(t.db);
    await account(u, 'linkedin', { external: 'li-mine' });
    await account(u, 'instagram', { external: 'ig-mine' });
    await account(u, 'zoom', { refresh: 'zoom-refresh-placeholder', access: 'zoom-access-placeholder' });
    await account(u, 'x', { refresh: 'x-refresh-placeholder', access: 'x-access-placeholder' });
    const w = world({
      'li-mine': { type: 'LINKEDIN', name: u },
      'ig-mine': { type: 'INSTAGRAM', name: u },
      'someone-else': { type: 'INSTAGRAM', name: 'another-product-user' },
    });
    const out = await providerCleanup(deps(w), u);
    expect(out).toEqual({
      gmailStop: 'skipped',
      googleRevoke: 'skipped',
      unipile: 'done',
      instagram: 'done',
      zoom: 'done',
      x: 'done',
    });
    expect([...w.deleted].sort()).toEqual(['ig-mine', 'li-mine']);
    // Unipile was asked about these two ids and nothing else: no list, no other account
    expect(w.unipile().map((c) => `${c.method} ${new URL(c.url).pathname}${new URL(c.url).search}`)).toEqual([
      'DELETE /api/v1/accounts/li-mine',
      'GET /api/v1/accounts/ig-mine',
      'DELETE /api/v1/accounts/ig-mine',
    ]);
    // the refresh token is the one revoked (it ends the access token too), with the app's own keys
    const zoom = w.calls.filter((c) => c.url === ZOOM_REVOKE_URL);
    expect(zoom).toHaveLength(1);
    expect(new URLSearchParams(zoom[0]!.body).get('token')).toBe('zoom-refresh-placeholder');
    expect(zoom[0]!.headers.authorization).toMatch(/^Basic /);
    const x = w.calls.filter((c) => c.url === X_REVOKE_URL);
    expect(x).toHaveLength(1);
    expect(new URLSearchParams(x[0]!.body).get('token')).toBe('x-refresh-placeholder');
    expect(new URLSearchParams(x[0]!.body).get('token_type_hint')).toBe('refresh_token');
  });

  it('never releases a Unipile account that is not this student’s Instagram, whatever id is on their row', async () => {
    const u = await makeUser(t.db);
    const other = await makeUser(t.db);
    // ids that do not belong to this student: another product's account, another student's, another kind of account
    for (const [id, says] of [
      ['other-product', { type: 'INSTAGRAM', name: 'another-product-user' }],
      ['other-student', { type: 'INSTAGRAM', name: other }],
      ['not-instagram', { type: 'WHATSAPP', name: u }],
    ] as const) {
      await t.db.sql`delete from orbit.integration_accounts where user_id = ${u}::uuid`;
      await account(u, 'instagram', { external: id });
      const w = world({ [id]: says });
      const out = await providerCleanup(deps(w), u);
      expect(out.instagram, id).toBe('failed');
      expect(w.deleted, id).toEqual([]);
      expect(w.unipile().map((c) => c.method)).toEqual(['GET']);
    }
    // one that Unipile no longer has is done, with nothing deleted
    await t.db.sql`delete from orbit.integration_accounts where user_id = ${u}::uuid`;
    await account(u, 'instagram', { external: 'gone' });
    const w = world({});
    expect((await providerCleanup(deps(w), u)).instagram).toBe('done');
    expect(w.unipile().map((c) => c.method)).toEqual(['GET']);
  });

  it('touches nothing of another student: only the ids on the deleted student’s own rows are named', async () => {
    const u = await makeUser(t.db);
    const other = await makeUser(t.db);
    await account(u, 'instagram', { external: 'ig-u' });
    await account(other, 'instagram', { external: 'ig-other' });
    await account(other, 'linkedin', { external: 'li-other' });
    await account(other, 'zoom', { refresh: 'zoom-other-placeholder' });
    const w = world({
      'ig-u': { type: 'INSTAGRAM', name: u },
      'ig-other': { type: 'INSTAGRAM', name: other },
      'li-other': { type: 'LINKEDIN', name: other },
    });
    const out = await providerCleanup(deps(w), u);
    expect(out).toMatchObject({ instagram: 'done', unipile: 'skipped', zoom: 'skipped', x: 'skipped' });
    expect(w.deleted).toEqual(['ig-u']);
    expect(w.calls.some((c) => c.url.includes('ig-other') || c.url.includes('li-other'))).toBe(false);
    expect(w.calls.filter((c) => c.url === ZOOM_REVOKE_URL)).toHaveLength(0);
  });

  it('falls back to the access token, reports a refusal, and skips what is not set up or not connected', async () => {
    const u = await makeUser(t.db);
    await account(u, 'zoom', { access: 'zoom-access-only-placeholder' });
    await account(u, 'x', { refresh: 'x-refresh-placeholder' });
    const ok = world({});
    expect(await providerCleanup(deps(ok), u)).toMatchObject({ zoom: 'done', x: 'done' });
    expect(new URLSearchParams(ok.calls.find((c) => c.url === ZOOM_REVOKE_URL)!.body).get('token')).toBe(
      'zoom-access-only-placeholder',
    );
    // the provider says no: reported, and never fatal
    const refused = world({}, { revoke: 400 });
    expect(await providerCleanup(deps(refused), u)).toMatchObject({ zoom: 'failed', x: 'failed' });
    // no app keys: nothing is called
    const bare = world({});
    expect(await providerCleanup(deps(bare, { zoom: undefined, x: undefined }), u)).toMatchObject({
      zoom: 'skipped',
      x: 'skipped',
    });
    expect(bare.calls).toHaveLength(0);
    // a student with nothing connected
    const none = await makeUser(t.db);
    const quiet = world({});
    expect(await providerCleanup(deps(quiet), none)).toEqual({
      gmailStop: 'skipped',
      googleRevoke: 'skipped',
      unipile: 'skipped',
      instagram: 'skipped',
      zoom: 'skipped',
      x: 'skipped',
    });
    expect(quiet.calls).toHaveLength(0);
  });

  it('POST /account/delete runs it all, then no row names the student', async () => {
    const u = await makeUser(t.db);
    await account(u, 'instagram', { external: 'ig-route' });
    await account(u, 'zoom', { refresh: 'zoom-refresh-placeholder' });
    await account(u, 'x', { refresh: 'x-refresh-placeholder' });
    await t.db
      .sql`insert into public.orbit_unipile_links (ref, account_id) values ('orbit_ref_route', 'ig-route')`;
    await t.db
      .sql`insert into public.orbit_proxy_spend (subject, usd, requests) values (${`user:${u}`}, 1, 1)`;
    const w = world({ 'ig-route': { type: 'INSTAGRAM', name: u } });
    const handler = makeApiHandler({
      env: {
        sessionSecret: SECRET,
        appUrl: 'https://tryorbit.today',
        unipileKey: 'unipile-placeholder',
        unipileBase: UNIPILE,
        zoom: { clientId: 'zoom-client-placeholder', clientSecret: 'zoom-secret-placeholder' },
        x: {
          clientId: 'x-client-placeholder',
          clientSecret: 'x-secret-placeholder',
          studentMonthlyUsd: 15,
          orbitMonthlyUsd: 50,
          listLimit: 600,
          offered: false,
        },
      },
      db: t.db,
      fetch: w.fetch,
      take: memoryTake(),
    });
    const { accessToken } = await createSession(t.db, { secret: SECRET }, u);
    const r = await handler(
      new Request(`${BASE}/account/delete`, {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: 'DELETE' }),
      }),
    );
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      deleted: true,
      cleanup: {
        gmailStop: 'skipped',
        googleRevoke: 'skipped',
        unipile: 'skipped',
        instagram: 'done',
        zoom: 'done',
        x: 'done',
      },
    });
    expect(w.deleted).toEqual(['ig-route']);
    expect(await t.db.sql`select 1 from orbit.users where id = ${u}::uuid`).toHaveLength(0);
    expect(await t.db.sql`select 1 from vault.secrets where name like ${`%:${u}`}`).toHaveLength(0);
    expect(
      await t.db.sql`select 1 from public.orbit_unipile_links where ref = 'orbit_ref_route'`,
    ).toHaveLength(0);
    expect(
      await t.db.sql`select 1 from public.orbit_proxy_spend where subject like ${`user:${u}%`}`,
    ).toHaveLength(0);
  });
});

describe('the export', () => {
  it('includes the friend tables, which name the student by other columns, and leaves out the invite code', async () => {
    const u = await makeUser(t.db);
    const friend = await makeUser(t.db);
    const stranger = await makeUser(t.db);
    const [lo, hi] = [u, friend].sort();
    const [p] = await t.db.sql<{ id: string }>`
      insert into orbit.people (user_id, display_name, name_norm, linkedin_slug)
      values (${u}::uuid, 'Ann Lee', 'ann lee', 'ann-lee') returning id`;
    const [fp] = await t.db.sql<{ id: string }>`
      insert into orbit.people (user_id, display_name, name_norm, linkedin_slug)
      values (${friend}::uuid, 'Bo Park', 'bo park', 'bo-park') returning id`;
    const [f] = await t.db.sql<{ id: string }>`
      insert into orbit.friendships (a, b, status, requested_by)
      values (${lo}::uuid, ${hi}::uuid, 'active', ${u}::uuid) returning id`;
    // a friendship that is not the student's at all
    const [slo, shi] = [friend, stranger].sort();
    await t.db.sql`
      insert into orbit.friendships (a, b, status, requested_by)
      values (${slo}::uuid, ${shi}::uuid, 'active', ${friend}::uuid)`;
    await t.db.sql`
      insert into orbit.friend_invites (from_user_id, to_email, code, expires_at)
      values (${u}::uuid, 'bo@example.com', 'invite-code-placeholder-1', now() + interval '7 days'),
             (${friend}::uuid, 'x@example.com', 'invite-code-placeholder-2', now() + interval '7 days')`;
    await t.db.sql`
      insert into orbit.friend_share_settings (friendship_id, owner_user_id, mode)
      values (${f!.id}::uuid, ${u}::uuid, 'all'), (${f!.id}::uuid, ${friend}::uuid, 'all')`;
    await t.db.sql`
      insert into orbit.friend_shares (owner_user_id, person_id, display_name, linkedin_slug, closeness)
      values (${u}::uuid, ${p!.id}::uuid, 'Ann Lee', 'ann-lee', 2),
             (${friend}::uuid, ${fp!.id}::uuid, 'Bo Park', 'bo-park', 2)`;
    await t.db.sql`
      insert into orbit.friend_intro_asks (friendship_id, asker_user_id, friend_user_id, target_person_id, note)
      values (${f!.id}::uuid, ${u}::uuid, ${friend}::uuid, ${fp!.id}::uuid, 'Could you introduce me to Bo?'),
             (${f!.id}::uuid, ${friend}::uuid, ${u}::uuid, ${p!.id}::uuid, 'Could you introduce me to Ann?')`;

    const data = await exportUser(t.db, u);
    for (const table of Object.keys(FRIEND_TABLES)) expect(data, table).toHaveProperty(table);
    expect(data.friendships).toHaveLength(1);
    expect(data.friendships![0]).toMatchObject({ id: f!.id, status: 'active' });
    expect(data.friend_invites).toHaveLength(1);
    expect(data.friend_invites![0]).toMatchObject({ to_email: 'bo@example.com' });
    expect(data.friend_invites![0]).not.toHaveProperty('code');
    expect(JSON.stringify(data)).not.toContain('invite-code-placeholder');
    expect(data.friend_share_settings).toHaveLength(1);
    expect(data.friend_share_settings![0]).toMatchObject({ owner_user_id: u, mode: 'all' });
    // the student's own projection, not the friend's
    expect(data.friend_shares!.map((r) => r.display_name)).toEqual(['Ann Lee']);
    // an ask has two sides: the one they made and the one they received are both theirs to see
    expect(data.friend_intro_asks!.map((r) => r.note).sort()).toEqual([
      'Could you introduce me to Ann?',
      'Could you introduce me to Bo?',
    ]);
    // and the tables with a user_id column are exported as before
    expect(data.users![0]).toMatchObject({ id: u });
    expect(data.people!.map((r) => r.display_name)).toEqual(['Ann Lee']);

    // someone with no friends gets the tables, empty
    const alone = await exportUser(t.db, stranger);
    expect(alone.friend_invites).toEqual([]);
    expect(alone.friendships).toHaveLength(1);
  });
});
