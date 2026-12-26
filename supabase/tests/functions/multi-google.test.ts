/**
 * Several Google accounts for one Orbit account, end to end on PGlite with fake Google: adding an account (the
 * callback signs nobody in and leaves the primary alone), the refusals, disconnecting, per-account sync jobs and dedupe
 * keys, the push webhook, account deletion, the token source, the worker's account choice, and the ingest that stamps
 * each thread with the account that brought it in. Real Google OAuth is not exercised: the token endpoint is a fake that
 * turns the authorization code into an account (`sub-<code>`, `<code>@example.com`, `refresh-<code>`).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { googleTokenSource, NeedsReauth } from '../../functions/_shared/google.ts';
import { googleAccounts, ownEmails, primaryGoogleId } from '../../functions/_shared/googleAccounts.ts';
import { threadsToFill } from '../../functions/_shared/ingest/fillBodies.ts';
import { loadAccount, loadSelf, patchSyncState } from '../../functions/_shared/ingest/util.ts';
import { sqlQueue } from '../../functions/_shared/queue.ts';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { sendThreadId } from '../../functions/_shared/sending/send.ts';
import { createSession } from '../../functions/_shared/session.ts';
import { sqlVault } from '../../functions/_shared/vault.ts';
import { type ApiDeps, makeApiHandler } from '../../functions/orbit-api/api.ts';
import { upsertGoogleUser } from '../../functions/orbit-api/auth.ts';
import { MAX_GOOGLE_ACCOUNTS } from '../../functions/orbit-api/routes/googleAccounts.ts';
import { worstGoogle } from '../../functions/orbit-notify/notify.ts';
import { gmailPush } from '../../functions/orbit-webhooks/webhooks.ts';
import { JobSkipped, jobAccount } from '../../functions/orbit-worker/handlers/deps.ts';
import { defaultHandlers, type Job } from '../../functions/orbit-worker/worker.ts';
import { FakeGoogle, virtualTime } from '../helpers/fakeApis.ts';
import {
  CLIENT_ID,
  fakeGoogle,
  type FakeGoogle as GoogleKeys,
  jsonRes,
  recordingFetch,
} from '../helpers/google.ts';
import { clearQueues, connectedUser, drain, SCOPES } from '../helpers/ingest.ts';
import { NOW } from '../helpers/mailFixtures.ts';
import { freshDb, makeUser, type TestDb } from '../helpers/pglite.ts';

const BASE = 'https://ref.supabase.co/functions/v1/orbit-api';
const APP = 'https://princecharming001.github.io/orbit';
const BACK = `${APP}/settings/integrations`;
const SECRET = 'c2Vzc2lvbi1zZWNyZXQtcGxhY2Vob2xkZXItMzItYnl0ZXMhIQ==';
const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar.readonly',
];

let t: TestDb;
let keys: GoogleKeys;
beforeAll(async () => {
  t = await freshDb();
  keys = await fakeGoogle();
});
afterAll(async () => {
  await t.pg.close();
});
beforeEach(async () => {
  await clearQueues(t);
});

/** orbit-api against a Google that answers the token endpoint from the code and records every call. */
function harness(over: Partial<ApiDeps> = {}) {
  const rec = recordingFetch(async (c) => {
    if (c.url === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(c.body);
      if (form.get('grant_type') === 'refresh_token')
        return jsonRes(200, { access_token: `at-${form.get('refresh_token')}`, expires_in: 3600 });
      const code = form.get('code') ?? '';
      if (code.startsWith('norefresh'))
        return jsonRes(200, {
          access_token: 'access-placeholder',
          expires_in: 3599,
          scope: `openid ${GOOGLE_SCOPES.join(' ')}`,
          id_token: await keys.idToken({ sub: `sub-${code}`, email: `${code}@example.com` }),
        });
      return jsonRes(200, {
        access_token: 'access-placeholder',
        expires_in: 3599,
        refresh_token: `refresh-${code}`,
        scope: `openid ${GOOGLE_SCOPES.join(' ')}`,
        id_token: await keys.idToken({ sub: `sub-${code}`, email: `${code}@example.com` }),
      });
    }
    return jsonRes(200, {});
  });
  const handler = makeApiHandler({
    env: {
      googleClientId: CLIENT_ID,
      googleClientSecret: 'client-secret-placeholder',
      googleRedirectUri: `${BASE}/auth/google/callback`,
      sessionSecret: SECRET,
      appUrl: APP,
    },
    db: t.db,
    fetch: rec.fetch,
    jwks: keys.jwks,
    take: memoryTake(),
    pullLagMs: 0,
    ...over,
  });
  return { handler, calls: rec.calls };
}

const req = (path: string, init: { token?: string; body?: unknown; method?: string } = {}) => {
  const headers = new Headers();
  if (init.token) headers.set('authorization', `Bearer ${init.token}`);
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  return new Request(`${BASE}${path}`, {
    method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
};

/** A student signed in with `code`'s Google account (so their primary is `<code>@example.com`, secret `refresh-<code>`). */
async function signedInAs(code: string, scopes = GOOGLE_SCOPES) {
  const userId = (await upsertGoogleUser(t.db, {
    sub: `sub-${code}`,
    email: `${code}@example.com`,
    name: 'Test User',
    scopes,
    refreshToken: `refresh-${code}`,
  }))!;
  const tokens = await createSession(t.db, { secret: SECRET }, userId);
  return { userId, token: tokens.accessToken, email: `${code}@example.com` };
}

/** The student goes to Google from Settings and comes back with `code`: returns where the callback sent them. */
async function addAccount(
  h: ReturnType<typeof harness>,
  token: string,
  code: string,
  body: { loginHint?: string } = {},
) {
  const start = await h.handler(req('/google/accounts/add/start', { token, body }));
  expect(start.status).toBe(200);
  const url = new URL(((await start.json()) as { url: string }).url);
  const cb = await h.handler(
    req(`/auth/google/callback?code=${code}&state=${url.searchParams.get('state')}`),
  );
  return { url, cb, location: new URL(cb.headers.get('location') ?? 'http://none.invalid/') };
}

const rows = (userId: string) =>
  t.db.sql<{
    id: string;
    email: string;
    is_primary: boolean;
    status: string;
    token_secret_id: string | null;
    external_account_id: string | null;
  }>`select id, email, is_primary, status, token_secret_id, external_account_id from orbit.integration_accounts
      where user_id = ${userId}::uuid and provider = 'google' order by is_primary desc, created_at, id`;

const secretOf = async (id: string | null) => (id ? await sqlVault(t.db).get(id) : null);

// everyday syncs and a mailbox's first import (its own queue since plan 50), in the order they were queued
const jobs = (queue?: string) =>
  t.db.query<{
    message: { kind: string; userId: string; payload: Record<string, unknown>; dedupeKey: string };
  }>(
    queue
      ? `select message from pgmq.q_${queue} order by msg_id`
      : `select message from (select * from pgmq.q_orbit_sync union all select * from pgmq.q_orbit_import) q
          order by enqueued_at, msg_id`,
  );

describe('POST /google/accounts/add/start', () => {
  it('needs a session', async () => {
    const h = harness();
    expect((await h.handler(req('/google/accounts/add/start', { body: {} }))).status).toBe(401);
  });

  it("sends the student to Google's account chooser, and remembers who and why in the state", async () => {
    const h = harness();
    const { userId, token } = await signedInAs('start1');
    const r = await h.handler(
      req('/google/accounts/add/start', { token, body: { loginHint: 'me@school.edu' } }),
    );
    const url = new URL(((await r.json()) as { url: string }).url);
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('prompt')).toContain('select_account');
    expect(url.searchParams.get('login_hint')).toBe('me@school.edu');
    expect(url.searchParams.get('access_type')).toBe('offline');
    const [st] = await t.db.sql<{ user_id: string; purpose: string; redirect_to: string }>`
      select user_id, purpose, redirect_to from orbit.oauth_states where state = ${url.searchParams.get('state')}`;
    expect(st).toEqual({ user_id: userId, purpose: 'add_account', redirect_to: BACK });
  });

  it('ignores a loginHint that is not an address, and refuses a sixth account (but not a reconnect)', async () => {
    const h = harness();
    const { userId, token } = await signedInAs('start2');
    const hinted = await h.handler(
      req('/google/accounts/add/start', { token, body: { loginHint: 'not an address' } }),
    );
    expect(new URL(((await hinted.json()) as { url: string }).url).searchParams.has('login_hint')).toBe(
      false,
    );
    for (let i = 1; i < MAX_GOOGLE_ACCOUNTS; i++)
      await t.db
        .sql`insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
        values (${userId}::uuid, 'google', ${`extra${i}@example.com`}, ${`sub-extra${i}`}, false)`;
    const full = await h.handler(req('/google/accounts/add/start', { token, body: {} }));
    expect(full.status).toBe(409);
    expect(((await full.json()) as { error: { code: string } }).error.code).toBe('too_many');
    const again = await h.handler(
      req('/google/accounts/add/start', { token, body: { loginHint: 'extra2@example.com' } }),
    );
    expect(again.status).toBe(200);
  });
});

describe('the callback for an added account', () => {
  it('adds a second row: no new student, no login code, the primary and its secret untouched', async () => {
    const h = harness();
    const { userId, token } = await signedInAs('me1');
    const [before] = await rows(userId);
    const usersBefore = (await t.db.sql<{ n: number }>`select count(*)::int as n from orbit.users`)[0]!.n;
    const sessionsBefore = (await t.db.sql<{ n: number }>`select count(*)::int as n from orbit.sessions`)[0]!
      .n;

    const { location, cb } = await addAccount(h, token, 'school1');

    expect(cb.status).toBe(302);
    expect(location.origin + location.pathname).toBe(BACK);
    expect(location.searchParams.get('google')).toBe('added');
    // nothing that signs anyone in: no fragment, no new student, no new session
    expect(location.hash).toBe('');
    expect((await t.db.sql<{ n: number }>`select count(*)::int as n from orbit.users`)[0]!.n).toBe(
      usersBefore,
    );
    expect((await t.db.sql<{ n: number }>`select count(*)::int as n from orbit.sessions`)[0]!.n).toBe(
      sessionsBefore,
    );

    const [primary, added] = await rows(userId);
    expect(await rows(userId)).toHaveLength(2);
    expect(primary).toMatchObject({
      id: before!.id,
      is_primary: true,
      token_secret_id: before!.token_secret_id,
    });
    expect(await secretOf(primary!.token_secret_id)).toBe('refresh-me1');
    expect(added).toMatchObject({
      email: 'school1@example.com',
      is_primary: false,
      status: 'active',
      external_account_id: 'sub-school1',
    });
    expect(await secretOf(added!.token_secret_id)).toBe('refresh-school1');
    // the added account has a Vault secret of its own, named by its account id
    const [named] = await t.db.sql<{
      name: string;
    }>`select name from vault.secrets where id = ${added!.token_secret_id}::uuid`;
    expect(named!.name).toBe(`google_refresh:${added!.id}:${userId}`);
    // the sign-in address is still the student's
    const [u] = await t.db.sql<{
      email: string;
      google_sub: string;
    }>`select email, google_sub from orbit.users where id = ${userId}::uuid`;
    expect(u).toEqual({ email: 'me1@example.com', google_sub: 'sub-me1' });
    // the state was used up
    expect(await t.db.sql`select 1 from orbit.oauth_states where user_id = ${userId}::uuid`).toHaveLength(0);
  });

  it('makes the added address the student’s own, and queues its first syncs with the account id in each key', async () => {
    const h = harness();
    const { userId, token } = await signedInAs('me2');
    await addAccount(h, token, 'school2');
    const [, added] = await rows(userId);
    const [ident] = await t.db.sql<{ source: string; is_self: boolean }>`
      select pi.source, p.is_self from orbit.person_identities pi join orbit.people p on p.id = pi.person_id
       where pi.user_id = ${userId}::uuid and pi.kind = 'email' and pi.value_norm = 'school2@example.com'`;
    expect(ident).toEqual({ source: 'google_account', is_self: true });
    expect(await ownEmails(t.db, userId)).toEqual(
      expect.arrayContaining(['me2@example.com', 'school2@example.com']),
    );

    // the two wait in different queues, so queued in the same instant they come back in either order
    const queued = (await jobs())
      .map((r) => r.message)
      .filter((m) => m.userId === userId)
      .sort((x, y) => y.kind.localeCompare(x.kind));
    expect(queued.map((m) => [m.kind, m.payload.accountId, m.dedupeKey])).toEqual([
      ['sync.gmail.backfill', added!.id, `gmail-backfill:${userId}:${added!.id}:recent`],
      ['sync.calendar', added!.id, `calendar-connect:${userId}:${added!.id}`],
    ]);
    expect(queued[0]!.payload).toEqual({ phase: 'recent', accountId: added!.id });
    const [audit] = await t.db.sql<{ action: string; target_id: string }>`
      select action, target_id from orbit.audit_log where user_id = ${userId}::uuid and action = 'google.account_added'`;
    expect(audit).toEqual({ action: 'google.account_added', target_id: added!.id });
  });

  it('folds a person Orbit made from that address into the student’s own person', async () => {
    const h = harness();
    const { userId, token } = await signedInAs('me3');
    const [stranger] = await t.db.sql<{ id: string }>`
      insert into orbit.people (user_id, display_name, name_norm, primary_email)
      values (${userId}::uuid, 'School Me', 'school me', 'school3@example.com') returning id`;
    await t.db
      .sql`insert into orbit.person_identities (user_id, person_id, kind, value_norm, value_raw, source)
      values (${userId}::uuid, ${stranger!.id}::uuid, 'email', 'school3@example.com', 'school3@example.com', 'gmail')`;
    const { location } = await addAccount(h, token, 'school3');
    expect(location.searchParams.get('google')).toBe('added');
    const [ident] = await t.db.sql<{ is_self: boolean }>`
      select p.is_self from orbit.person_identities pi join orbit.people p on p.id = pi.person_id
       where pi.user_id = ${userId}::uuid and pi.kind = 'email' and pi.value_norm = 'school3@example.com'`;
    expect(ident!.is_self).toBe(true);
  });

  it('refuses an address that is another student’s sign-in account, hands nothing back to Google and keeps nothing', async () => {
    const h = harness();
    const other = await signedInAs('taken1');
    const { userId, token } = await signedInAs('me4');
    const { location } = await addAccount(h, token, 'taken1');
    expect(location.searchParams.get('google')).toBe('in_use');
    expect(await rows(userId)).toHaveLength(1);
    expect(await rows(other.userId)).toHaveLength(1);
    // revoking would end the other student's grant too (one Google account gives Orbit one grant)
    expect(h.calls.filter((c) => c.url.endsWith('/revoke'))).toHaveLength(0);
    expect(
      await t.db.sql`select 1 from vault.secrets where name like ${`google_refresh:%:${userId}`}`,
    ).toHaveLength(0);
  });

  it('refuses an address another student already added as one of their accounts', async () => {
    const h = harness();
    const other = await signedInAs('owner1');
    await t.db
      .sql`insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
      values (${other.userId}::uuid, 'google', 'shared1@example.com', 'sub-shared1', false)`;
    const { userId, token } = await signedInAs('me5');
    const { location } = await addAccount(h, token, 'shared1');
    expect(location.searchParams.get('google')).toBe('in_use');
    expect(await rows(userId)).toHaveLength(1);
    expect(h.calls.filter((c) => c.url.endsWith('/revoke'))).toHaveLength(0);
  });

  it('answers already_connected for an account that is connected and working, the sign-in address included, and changes nothing', async () => {
    const h = harness();
    const { userId, token } = await signedInAs('me6');
    expect((await addAccount(h, token, 'school6')).location.searchParams.get('google')).toBe('added');
    const [, added] = await rows(userId);
    const secretBefore = await secretOf(added!.token_secret_id);
    await clearQueues(t);
    expect((await addAccount(h, token, 'school6')).location.searchParams.get('google')).toBe(
      'already_connected',
    );
    expect((await addAccount(h, token, 'me6')).location.searchParams.get('google')).toBe('already_connected');
    const after = await rows(userId);
    expect(after).toHaveLength(2);
    expect(await secretOf(after[1]!.token_secret_id)).toBe(secretBefore);
    expect(await secretOf(after[0]!.token_secret_id)).toBe('refresh-me6');
    expect(h.calls.filter((c) => c.url.endsWith('/revoke'))).toHaveLength(0);
    expect(await jobs()).toHaveLength(0);
  });

  it('signs a signed-out account back in: the same row, its secret replaced, its sync resumed', async () => {
    const h = harness();
    const { userId, token } = await signedInAs('me7');
    await addAccount(h, token, 'school7');
    const [, added] = await rows(userId);
    await t.db
      .sql`update orbit.integration_accounts set status = 'needs_reauth', last_error = 'invalid_grant' where id = ${added!.id}::uuid`;
    await t.db.sql`update vault.secrets set secret = 'stale' where id = ${added!.token_secret_id}::uuid`;
    await clearQueues(t);

    const { location } = await addAccount(h, token, 'school7', { loginHint: 'school7@example.com' });
    expect(location.searchParams.get('google')).toBe('reconnected');
    const after = await rows(userId);
    expect(after).toHaveLength(2);
    expect(after[1]).toMatchObject({ id: added!.id, status: 'active' });
    expect(await secretOf(after[1]!.token_secret_id)).toBe('refresh-school7');
    const [errRow] = await t.db.sql<{
      last_error: string | null;
    }>`select last_error from orbit.integration_accounts where id = ${added!.id}::uuid`;
    expect(errRow!.last_error).toBeNull();
    const queued = (await jobs()).map((r) => r.message);
    expect(queued.map((m) => [m.kind, m.payload.accountId])).toEqual([
      ['sync.gmail.incremental', added!.id],
      ['sync.calendar', added!.id],
    ]);
    // the primary was not part of it
    expect(await secretOf(after[0]!.token_secret_id)).toBe('refresh-me7');
  });

  it('sends the student back with denied, failed or too_many, and only too_many hands the new grant back to Google', async () => {
    const h = harness();
    const { userId, token } = await signedInAs('me8');
    const start = async () =>
      new URL(
        (
          (await (await h.handler(req('/google/accounts/add/start', { token, body: {} }))).json()) as {
            url: string;
          }
        ).url,
      ).searchParams.get('state')!;
    const go = async (qs: string) =>
      (await h.handler(req(`/auth/google/callback?${qs}`))).headers.get('location')!;

    expect(await go(`error=access_denied&state=${await start()}`)).toBe(`${BACK}?google=denied`);
    expect(await go(`state=${await start()}`)).toBe(`${BACK}?google=failed`);
    // Google gave no refresh token: nothing to keep
    expect(await go(`code=norefresh1&state=${await start()}`)).toBe(`${BACK}?google=failed`);
    expect(await rows(userId)).toHaveLength(1);
    expect(h.calls.filter((c) => c.url.endsWith('/revoke'))).toHaveLength(0);

    // the account limit is checked again at the callback (two tabs, say)
    const state = await start();
    for (let i = 1; i < MAX_GOOGLE_ACCOUNTS; i++)
      await t.db
        .sql`insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
        values (${userId}::uuid, 'google', ${`fill${i}@example.com`}, ${`sub-fill${i}`}, false)`;
    expect(await go(`code=toomany1&state=${state}`)).toBe(`${BACK}?google=too_many`);
    expect(await rows(userId)).toHaveLength(MAX_GOOGLE_ACCOUNTS);
    const revoked = h.calls.filter((c) => c.url.endsWith('/revoke'));
    expect(revoked.map((c) => new URLSearchParams(c.body).get('token'))).toEqual(['refresh-toomany1']);
  });

  it('an unknown or used-up state is the sign-in flow’s invalid_state, and signs nobody in', async () => {
    const h = harness();
    const r = await h.handler(req('/auth/google/callback?code=zzz&state=nope'));
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toContain('error=invalid_state');
  });

  it('signing in again later updates the primary only, whatever accounts were added', async () => {
    const h = harness();
    const { userId, token } = await signedInAs('me9');
    await addAccount(h, token, 'school9');
    const [, added] = await rows(userId);
    const addedSecret = await secretOf(added!.token_secret_id);
    await t.db
      .sql`update vault.secrets set secret = 'old-primary' where id = ${(await rows(userId))[0]!.token_secret_id}::uuid`;

    const start = await h.handler(req(`/auth/google/start?redirect=${encodeURIComponent(APP)}`));
    const state = new URL(start.headers.get('location')!).searchParams.get('state');
    const cb = await h.handler(req(`/auth/google/callback?code=me9&state=${state}`));
    expect(new URL(cb.headers.get('location')!).hash).toContain('code=');

    const after = await rows(userId);
    expect(after).toHaveLength(2);
    expect(await secretOf(after[0]!.token_secret_id)).toBe('refresh-me9');
    expect(after[1]).toMatchObject({ id: added!.id, is_primary: false });
    expect(await secretOf(after[1]!.token_secret_id)).toBe(addedSecret);
  });
});

describe('POST /google/accounts/disconnect', () => {
  it('refuses the primary, an id that is not an id, and another student’s account', async () => {
    const h = harness();
    const { userId, token } = await signedInAs('dis1');
    const [primary] = await rows(userId);
    const r = await h.handler(req('/google/accounts/disconnect', { token, body: { id: primary!.id } }));
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe('primary_account');
    expect(await rows(userId)).toHaveLength(1);
    expect(
      (await h.handler(req('/google/accounts/disconnect', { token, body: { id: 'nope' } }))).status,
    ).toBe(400);
    expect((await h.handler(req('/google/accounts/disconnect', { token, body: {} }))).status).toBe(400);

    const other = await signedInAs('dis1other');
    await t.db
      .sql`insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
      values (${other.userId}::uuid, 'google', 'theirs@example.com', 'sub-theirs', false)`;
    const [, theirs] = await rows(other.userId);
    expect(
      (await h.handler(req('/google/accounts/disconnect', { token, body: { id: theirs!.id } }))).status,
    ).toBe(404);
    expect(await rows(other.userId)).toHaveLength(2);
    expect(h.calls.filter((c) => c.url.endsWith('/revoke'))).toHaveLength(0);
  });

  it('removes an added account: its token is revoked and its watch stopped, its secret and row go, its mail stays', async () => {
    const h = harness();
    const { userId, token } = await signedInAs('dis2');
    await addAccount(h, token, 'school-dis2');
    const [primary, added] = await rows(userId);
    const [thread] = await t.db.sql<{ id: string }>`
      insert into orbit.threads (user_id, provider, external_id, account_id)
      values (${userId}::uuid, 'gmail', 'th-dis2', ${added!.id}::uuid) returning id`;
    h.calls.length = 0;

    const r = await h.handler(req('/google/accounts/disconnect', { token, body: { id: added!.id } }));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });

    expect(await rows(userId)).toHaveLength(1);
    expect(
      await t.db.sql`select 1 from vault.secrets where id = ${added!.token_secret_id}::uuid`,
    ).toHaveLength(0);
    // the primary's secret is still there and still its own
    expect(await secretOf(primary!.token_secret_id)).toBe('refresh-dis2');
    const calls = h.calls.map((c) => `${c.method} ${c.url}`);
    expect(calls).toContain('POST https://gmail.googleapis.com/gmail/v1/users/me/stop');
    expect(calls).toContain('POST https://oauth2.googleapis.com/revoke');
    const revoke = h.calls.find((c) => c.url.endsWith('/revoke'))!;
    expect(new URLSearchParams(revoke.body).get('token')).toBe('refresh-school-dis2');
    // the imported mail stays, no longer tied to an account
    const [kept] = await t.db.sql<{
      account_id: string | null;
    }>`select account_id from orbit.threads where id = ${thread!.id}::uuid`;
    expect(kept).toEqual({ account_id: null });
    const [audit] = await t.db.sql<{ action: string }>`
      select action from orbit.audit_log where user_id = ${userId}::uuid and action = 'google.account_disconnected'`;
    expect(audit).toBeDefined();
  });

  it('removes the row even when Google cannot be reached', async () => {
    const down = recordingFetch(() => {
      throw new Error('network down');
    });
    const h = harness({ fetch: down.fetch });
    const { userId, token } = await signedInAs('dis3');
    await t.db
      .sql`insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary, token_secret_id)
      values (${userId}::uuid, 'google', 'gone@example.com', 'sub-gone', false, ${await sqlVault(t.db).put('google_refresh:x:y', 'r')}::uuid)`;
    const [, added] = await rows(userId);
    const r = await h.handler(req('/google/accounts/disconnect', { token, body: { id: added!.id } }));
    expect(r.status).toBe(200);
    expect(await rows(userId)).toHaveLength(1);
  });
});

describe('POST /google/sync and /sync/status with several accounts', () => {
  async function twoAccounts(code: string) {
    const s = await signedInAs(code);
    await t.db
      .sql`insert into orbit.integration_accounts (user_id, provider, email, scopes, external_account_id, is_primary)
      values (${s.userId}::uuid, 'google', ${`${code}-b@example.com`}, ${GOOGLE_SCOPES}::text[], ${`sub-${code}-b`}, false)`;
    const [primary, second] = await rows(s.userId);
    await clearQueues(t);
    return { ...s, primary: primary!.id, second: second!.id };
  }

  it('queues one job per account, each under its own key, and says already_running to a repeat', async () => {
    const h = harness();
    const a = await twoAccounts('sync1');
    const r = await h.handler(req('/google/sync', { token: a.token, body: { mode: 'incremental' } }));
    expect(await r.json()).toEqual({ queued: true });
    const q = (await jobs()).map((x) => x.message).filter((m) => m.userId === a.userId);
    const mail = q.filter((m) => m.kind === 'sync.gmail.incremental');
    const cal = q.filter((m) => m.kind === 'sync.calendar');
    expect(mail.map((m) => m.payload.accountId).sort()).toEqual([a.primary, a.second].sort());
    expect(cal.map((m) => m.payload.accountId).sort()).toEqual([a.primary, a.second].sort());
    expect(new Set(q.map((m) => m.dedupeKey)).size).toBe(4);
    for (const m of q) expect(m.dedupeKey).toContain(m.payload.accountId as string);
    const again = await h.handler(req('/google/sync', { token: a.token, body: { mode: 'incremental' } }));
    expect(await again.json()).toEqual({ queued: false, reason: 'already_running' });
  });

  it('syncs just the account it is told to, and refuses an id that is not an id or not the student’s', async () => {
    const h = harness();
    const a = await twoAccounts('sync2');
    const r = await h.handler(
      req('/google/sync', { token: a.token, body: { mode: 'incremental', accountId: a.second } }),
    );
    expect(await r.json()).toEqual({ queued: true });
    const q = (await jobs()).map((x) => x.message).filter((m) => m.userId === a.userId);
    expect(new Set(q.map((m) => m.payload.accountId))).toEqual(new Set([a.second]));
    expect(
      (await h.handler(req('/google/sync', { token: a.token, body: { accountId: 'nope' } }))).status,
    ).toBe(400);
    const stranger = await h.handler(
      req('/google/sync', { token: a.token, body: { accountId: crypto.randomUUID() } }),
    );
    expect(await stranger.json()).toEqual({ queued: false, reason: 'not_connected' });
  });

  it('a backfill is one per account too, and restarts only the accounts that finished', async () => {
    const h = harness();
    const a = await twoAccounts('sync3');
    await t.db.sql`update orbit.integration_accounts
      set sync_state = '{"gmail":{"backfill":{"phase":"complete"}}}'::jsonb where id = ${a.primary}::uuid`;
    const r = await h.handler(req('/google/sync', { token: a.token, body: { mode: 'backfill' } }));
    expect(await r.json()).toEqual({ queued: true });
    const q = (await jobs())
      .map((x) => x.message)
      .filter((m) => m.kind === 'sync.gmail.backfill' && m.userId === a.userId);
    const byAccount = Object.fromEntries(q.map((m) => [m.payload.accountId as string, m.payload]));
    expect(byAccount[a.primary]).toEqual({ phase: 'recent', restart: true, accountId: a.primary });
    expect(byAccount[a.second]).toEqual({ phase: 'recent', accountId: a.second });
  });

  it('/sync/status lists every account with its id and whether it is the primary, the primary first', async () => {
    const h = harness();
    const a = await twoAccounts('status1');
    const r = await h.handler(req('/sync/status', { token: a.token, body: {} }));
    const body = (await r.json()) as {
      integrations: {
        id?: string;
        isPrimary?: boolean;
        provider: string;
        email?: string | null;
        status: string;
      }[];
    };
    const google = body.integrations.filter((i) => i.provider === 'google');
    expect(google.map((i) => [i.id, i.isPrimary, i.email])).toEqual([
      [a.primary, true, 'status1@example.com'],
      [a.second, false, 'status1-b@example.com'],
    ]);
  });
});

describe('deleting an Orbit account lets go of every Google account', () => {
  it('revokes every refresh token and stops every watch, and removes every secret', async () => {
    const h = harness();
    const { userId, token } = await signedInAs('del1');
    await addAccount(h, token, 'school-del1');
    const secrets = (await rows(userId)).map((r) => r.token_secret_id);
    h.calls.length = 0;
    const r = await h.handler(req('/account/delete', { token, body: { confirm: 'DELETE' } }));
    expect(r.status).toBe(200);
    expect(((await r.json()) as { cleanup: Record<string, string> }).cleanup).toMatchObject({
      gmailStop: 'done',
      googleRevoke: 'done',
    });
    const revoked = h.calls
      .filter((c) => c.url.endsWith('/revoke'))
      .map((c) => new URLSearchParams(c.body).get('token'))
      .sort();
    expect(revoked).toEqual(['refresh-del1', 'refresh-school-del1']);
    expect(h.calls.filter((c) => c.url.endsWith('/users/me/stop'))).toHaveLength(2);
    for (const id of secrets)
      expect(await t.db.sql`select 1 from vault.secrets where id = ${id}::uuid`).toHaveLength(0);
    expect(await t.db.sql`select 1 from orbit.users where id = ${userId}::uuid`).toHaveLength(0);
  });
});

describe('the push webhook', () => {
  it('queues one job for each account holding the address, keyed by the account', async () => {
    const q = sqlQueue(t.db);
    const a = await signedInAs('push1');
    const b = await signedInAs('push2');
    // push2's address is also one of push1's added accounts (their own mailbox, a second row)
    await t.db
      .sql`insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
      values (${a.userId}::uuid, 'google', 'both@example.com', 'sub-both-a', false),
             (${b.userId}::uuid, 'google', 'both@example.com', 'sub-both-b', false)`;
    const body = {
      message: { data: btoa(JSON.stringify({ emailAddress: 'Both@Example.com', historyId: '4242' })) },
    };
    const first = await gmailPush(t.db, q, body);
    expect([a.userId, b.userId]).toContain(first);
    const [accA] = (await rows(a.userId)).slice(1);
    const [accB] = (await rows(b.userId)).slice(1);
    const queued = (await jobs()).map((r) => r.message);
    expect(queued).toHaveLength(2);
    expect(queued.map((m) => m.dedupeKey).sort()).toEqual(
      [`gmail:${accA!.id}:4242`, `gmail:${accB!.id}:4242`].sort(),
    );
    expect(queued.find((m) => m.userId === a.userId)!.payload).toEqual({
      historyId: '4242',
      reason: 'push',
      accountId: accA!.id,
    });
    // the same push twice is the same jobs
    await gmailPush(t.db, q, body);
    expect(await jobs()).toHaveLength(2);
  });

  it('one student’s several accounts each get their own push, whatever the history id', async () => {
    const q = sqlQueue(t.db);
    const a = await signedInAs('push3');
    await t.db
      .sql`insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
      values (${a.userId}::uuid, 'google', 'push3-b@example.com', 'sub-push3-b', false)`;
    const send = (email: string) =>
      gmailPush(t.db, q, {
        message: { data: btoa(JSON.stringify({ emailAddress: email, historyId: '9' })) },
      });
    await send('push3@example.com');
    await send('push3-b@example.com');
    const queued = (await jobs()).map((r) => r.message);
    expect(queued).toHaveLength(2);
    expect(new Set(queued.map((m) => m.payload.accountId)).size).toBe(2);
    expect(new Set(queued.map((m) => m.dedupeKey)).size).toBe(2);
  });

  it('skips an account that needs signing in again, and an address nobody holds', async () => {
    const q = sqlQueue(t.db);
    const a = await signedInAs('push4');
    await t.db
      .sql`update orbit.integration_accounts set status = 'needs_reauth' where user_id = ${a.userId}::uuid`;
    expect(
      await gmailPush(t.db, q, {
        message: { data: btoa(JSON.stringify({ emailAddress: 'push4@example.com', historyId: '1' })) },
      }),
    ).toBeNull();
    expect(await jobs()).toHaveLength(0);
  });
});

describe('which account a job works for', () => {
  const job = (userId: string | null, payload: Record<string, unknown> = {}): Job => ({
    queue: 'orbit_sync',
    msgId: 1,
    readCt: 1,
    kind: 'sync.gmail.incremental',
    userId,
    payload,
  });
  const ctx = () => ({ db: t.db, queue: sqlQueue(t.db), now: () => new Date() });

  it('is the named account, the primary when none is named, and a skip for one that is gone or not the student’s', async () => {
    const s = await signedInAs('job1');
    await t.db
      .sql`insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
      values (${s.userId}::uuid, 'google', 'job1-b@example.com', 'sub-job1-b', false)`;
    const [primary, second] = await rows(s.userId);
    expect((await jobAccount(job(s.userId), ctx())).acct.id).toBe(primary!.id);
    expect((await jobAccount(job(s.userId, { accountId: second!.id }), ctx())).acct).toMatchObject({
      id: second!.id,
      isPrimary: false,
    });
    await expect(jobAccount(job(s.userId, { accountId: crypto.randomUUID() }), ctx())).rejects.toBeInstanceOf(
      JobSkipped,
    );
    await expect(jobAccount(job(s.userId, { accountId: 'x' }), ctx())).rejects.toBeInstanceOf(JobSkipped);
    await expect(jobAccount(job(null), ctx())).rejects.toBeInstanceOf(JobSkipped);
    // another student's account id is not this student's
    const other = await signedInAs('job1other');
    const [theirs] = await rows(other.userId);
    await expect(jobAccount(job(s.userId, { accountId: theirs!.id }), ctx())).rejects.toBeInstanceOf(
      JobSkipped,
    );
    // a disconnected account's queued jobs are skipped, not failed
    await t.db.sql`delete from orbit.integration_accounts where id = ${second!.id}::uuid`;
    await expect(jobAccount(job(s.userId, { accountId: second!.id }), ctx())).rejects.toBeInstanceOf(
      JobSkipped,
    );
  });

  it('loadAccount and patchSyncState touch only the row they name; unnamed they mean the primary', async () => {
    const s = await signedInAs('job2');
    await t.db
      .sql`insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
      values (${s.userId}::uuid, 'google', 'job2-b@example.com', 'sub-job2-b', false)`;
    const [primary, second] = await rows(s.userId);
    const when = new Date('2026-10-01T00:00:00Z');

    await patchSyncState(
      t.db,
      s.userId,
      'google',
      'gmail',
      { historyId: '22' },
      { accountId: second!.id, lastSyncedAt: when, lastError: 'boom' },
    );
    let p = (await loadAccount(t.db, s.userId, 'google'))!;
    let b = (await loadAccount(t.db, s.userId, 'google', second!.id))!;
    expect(p.id).toBe(primary!.id);
    expect(p.syncState).toEqual({});
    expect(b.syncState).toEqual({ gmail: { historyId: '22' } });
    const state = async (id: string) =>
      (
        await t.db.sql<{ last_synced_at: Date | null; last_error: string | null }>`
        select last_synced_at, last_error from orbit.integration_accounts where id = ${id}::uuid`
      )[0]!;
    expect((await state(primary!.id)).last_synced_at).toBeNull();
    expect((await state(primary!.id)).last_error).toBeNull();
    expect((await state(second!.id)).last_error).toBe('boom');
    expect(new Date((await state(second!.id)).last_synced_at!).toISOString()).toBe(when.toISOString());

    await patchSyncState(t.db, s.userId, 'google', 'gmail', { historyId: '11' });
    p = (await loadAccount(t.db, s.userId, 'google'))!;
    b = (await loadAccount(t.db, s.userId, 'google', second!.id))!;
    expect(p.syncState).toEqual({ gmail: { historyId: '11' } });
    expect(b.syncState).toEqual({ gmail: { historyId: '22' } });
    // an account that is not the student's is nobody's
    expect(await loadAccount(t.db, s.userId, 'google', crypto.randomUUID())).toBeNull();
    const other = await signedInAs('job2other');
    const [theirs] = await rows(other.userId);
    expect(await loadAccount(t.db, s.userId, 'google', theirs!.id)).toBeNull();
    await patchSyncState(
      t.db,
      s.userId,
      'google',
      'gmail',
      { historyId: 'hijack' },
      { accountId: theirs!.id },
    );
    expect((await loadAccount(t.db, other.userId, 'google'))!.syncState).toEqual({});
  });
});

describe('access tokens per account', () => {
  it('mints each account’s token from its own refresh token, and marks only the account Google refuses', async () => {
    const s = await signedInAs('tok1');
    await t.db
      .sql`insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary, token_secret_id, status)
      values (${s.userId}::uuid, 'google', 'tok1-b@example.com', 'sub-tok1-b', false,
              ${await sqlVault(t.db).put(`google_refresh:b:${s.userId}`, 'refresh-tok1-b')}::uuid, 'active')`;
    const [primary, second] = await rows(s.userId);
    const refused = new Set<string>();
    const f = recordingFetch((c) => {
      const rt = new URLSearchParams(c.body).get('refresh_token') ?? '';
      return refused.has(rt)
        ? jsonRes(400, { error: 'invalid_grant' })
        : jsonRes(200, { access_token: `at-${rt}`, expires_in: 3600 });
    });
    let clock = Date.now();
    const src = googleTokenSource(
      {
        clientId: CLIENT_ID,
        clientSecret: 'secret-placeholder',
        redirectUri: `${BASE}/auth/google/callback`,
        fetch: f.fetch,
        now: () => new Date(clock),
      },
      { db: t.db, vault: sqlVault(t.db) },
    );
    expect(await src.accessToken(s.userId)).toBe('at-refresh-tok1');
    expect(await src.accessToken(s.userId, primary!.id)).toBe('at-refresh-tok1');
    expect(await src.accessToken(s.userId, second!.id)).toBe('at-refresh-tok1-b');
    expect(f.calls).toHaveLength(2); // each cached once
    // an account id that is not the student's gets nothing
    await expect(src.accessToken(s.userId, crypto.randomUUID())).rejects.toBeInstanceOf(NeedsReauth);

    clock += 56 * 60_000;
    refused.add('refresh-tok1-b');
    await expect(src.accessToken(s.userId, second!.id)).rejects.toBeInstanceOf(NeedsReauth);
    const after = await rows(s.userId);
    expect(after.map((r) => [r.email, r.status])).toEqual([
      ['tok1@example.com', 'active'],
      ['tok1-b@example.com', 'needs_reauth'],
    ]);
    // the primary goes on working
    expect(await src.accessToken(s.userId)).toBe('at-refresh-tok1');
    await expect(src.accessToken(s.userId, second!.id)).rejects.toBeInstanceOf(NeedsReauth);
  });
});

describe('what the rest of the server reads from the accounts', () => {
  it('lists the primary first and names it', async () => {
    const s = await signedInAs('read1');
    await t.db
      .sql`insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
      values (${s.userId}::uuid, 'google', 'read1-b@example.com', 'sub-read1-b', false)`;
    const list = await googleAccounts(t.db, s.userId);
    expect(list.map((a) => [a.email, a.isPrimary])).toEqual([
      ['read1@example.com', true],
      ['read1-b@example.com', false],
    ]);
    expect(await primaryGoogleId(t.db, s.userId)).toBe(list[0]!.id);
  });

  it('sends a reply without the thread id when another account brought the thread in, and with it otherwise', async () => {
    const s = await signedInAs('send1');
    await t.db
      .sql`insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
      values (${s.userId}::uuid, 'google', 'send1-b@example.com', 'sub-send1-b', false)`;
    const [primary, second] = await rows(s.userId);
    await t.db.sql`insert into orbit.threads (user_id, provider, external_id, account_id) values
      (${s.userId}::uuid, 'gmail', 'th-primary', ${primary!.id}::uuid),
      (${s.userId}::uuid, 'gmail', 'th-second', ${second!.id}::uuid),
      (${s.userId}::uuid, 'gmail', 'th-legacy', null)`;
    expect(await sendThreadId(t.db, s.userId, 'th-primary')).toBe('th-primary');
    expect(await sendThreadId(t.db, s.userId, 'th-legacy')).toBe('th-legacy');
    expect(await sendThreadId(t.db, s.userId, 'th-second')).toBeNull();
    expect(await sendThreadId(t.db, s.userId, null)).toBeNull();
  });

  it('only fills the bodies of the threads the account brought in (an unstamped thread is the primary’s)', async () => {
    const s = await signedInAs('fill1');
    await t.db
      .sql`insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
      values (${s.userId}::uuid, 'google', 'fill1-b@example.com', 'sub-fill1-b', false)`;
    const [primary, second] = await rows(s.userId);
    const ids: string[] = [];
    for (const [ext, acct] of [
      ['t-primary', primary!.id],
      ['t-second', second!.id],
      ['t-legacy', null],
    ] as const) {
      const [th] = await t.db.sql<{ id: string }>`
        insert into orbit.threads (user_id, provider, external_id, is_networking, account_id)
        values (${s.userId}::uuid, 'gmail', ${ext}, true, ${acct}::uuid) returning id`;
      await t.db
        .sql`insert into orbit.messages (user_id, thread_id, provider, external_id, direction, sent_at, account_id)
        values (${s.userId}::uuid, ${th!.id}::uuid, 'gmail', ${`m-${ext}`}, 'in', now(), ${acct}::uuid)`;
      ids.push(th!.id);
    }
    const names = async (account?: { id: string; primary: boolean }) =>
      (await threadsToFill(t.db, s.userId, ids, account)).map((x) => x.externalId).sort();
    expect(await names({ id: second!.id, primary: false })).toEqual(['t-second']);
    expect(await names({ id: primary!.id, primary: true })).toEqual(['t-legacy', 't-primary']);
    expect(await names()).toEqual(['t-legacy', 't-primary', 't-second']);
  });

  it('reports the worst account when several are connected', () => {
    const row = (status: string, phase?: string) => ({
      provider: 'google' as const,
      status,
      sync_state: (phase ? { gmail: { backfill: { phase } } } : {}) as Record<
        string,
        Record<string, unknown>
      >,
    });
    expect(worstGoogle([row('active', 'complete'), row('needs_reauth')])!.status).toBe('needs_reauth');
    expect(worstGoogle([row('active', 'complete'), row('error')])!.status).toBe('error');
    const slow = row('active', 'recent');
    expect(worstGoogle([row('active', 'complete'), slow])).toBe(slow);
    // an account that was revoked counts for nothing, unless it is all there is
    expect(worstGoogle([row('revoked'), row('active', 'complete')])!.status).toBe('active');
    expect(worstGoogle([row('revoked')])!.status).toBe('revoked');
    expect(worstGoogle([])).toBeUndefined();
  });
});

describe('ingest, per account, through the worker', () => {
  it('a second account’s backfill reads its own mailbox, stamps what it brings in, and leaves the primary’s state alone', async () => {
    const u = await connectedUser(t.db, { email: 'maya@example.com' });
    await t.db
      .sql`insert into orbit.integration_accounts (user_id, provider, email, scopes, status, external_account_id, is_primary)
      values (${u}::uuid, 'google', 'maya.school@state.edu', ${SCOPES}::text[], 'active', 'sub-school', false)`;
    const [primary, second] = await rows(u);
    expect(primary!.is_primary).toBe(true);
    // what the add flow does with the address (claimAddress), so mail from it is the student's own
    const self = await loadSelf(t.db, u);
    await t.db
      .sql`insert into orbit.person_identities (user_id, person_id, kind, value_norm, value_raw, source)
      values (${u}::uuid, ${self.selfId}::uuid, 'email', 'maya.school@state.edu', 'maya.school@state.edu', 'google_account')`;

    const time = virtualTime(NOW);
    const google = new FakeGoogle(time, 'maya.school@state.edu');
    const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
    google.add(
      {
        id: 'sch-1',
        threadId: 'T-school',
        from: 'Sam Rivera <sam.rivera@acme.com>',
        to: ['Maya Chen <maya.school@state.edu>'],
        subject: 'Intro from the career center',
        body: 'Hi Maya, the career center suggested we talk about the analyst program. Are you free this week?',
        at: day(3),
      },
      {
        id: 'sch-2',
        threadId: 'T-school',
        from: 'Maya Chen <maya.school@state.edu>',
        to: ['Sam Rivera <sam.rivera@acme.com>'],
        subject: 'Re: Intro from the career center',
        body: 'Hi Sam, yes, Thursday works. Thanks for reaching out.',
        at: day(2),
        labels: ['SENT'],
      },
    );
    const asked: (string | undefined)[] = [];
    const handlers = defaultHandlers({
      google: {
        async accessToken(_user, accountId) {
          asked.push(accountId);
          return 'access-token';
        },
        invalidate() {},
      },
      fetch: google.fetch,
      clock: time.clock,
      sleep: time.sleep,
      random: () => 0,
    });
    await t.db.sql`select orbit.enqueue('orbit_sync', ${{
      kind: 'sync.gmail.backfill',
      userId: u,
      payload: { phase: 'recent', accountId: second!.id },
      dedupeKey: `gmail-backfill:${u}:${second!.id}:recent`,
    }}::jsonb, 0)`;
    await drain(t, handlers, time.now);

    // every Google call was made as the second account
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked)).toEqual(new Set([second!.id]));
    const th = await t.db.sql<{ external_id: string; account_id: string | null }>`
      select external_id, account_id from orbit.threads where user_id = ${u}::uuid and provider = 'gmail'`;
    expect(th).toEqual([{ external_id: 'T-school', account_id: second!.id }]);
    const msgs = await t.db.sql<{ account_id: string | null }>`
      select account_id from orbit.messages where user_id = ${u}::uuid and provider = 'gmail'`;
    expect(msgs).toHaveLength(2);
    expect(msgs.every((m) => m.account_id === second!.id)).toBe(true);

    const second2 = (await loadAccount(t.db, u, 'google', second!.id))!;
    const primary2 = (await loadAccount(t.db, u, 'google', primary!.id))!;
    expect((second2.syncState.gmail as { backfill: { phase: string } }).backfill.phase).toBe('complete');
    expect(primary2.syncState).toEqual({});
    const [st] = await t.db.sql<{
      last_synced_at: Date | null;
    }>`select last_synced_at from orbit.integration_accounts where id = ${primary!.id}::uuid`;
    expect(st!.last_synced_at).toBeNull();
    // the follow-up jobs the backfill queued all name the account
    const runs = await t.db.sql<{ kind: string; dedupe_key: string | null }>`
      select kind, dedupe_key from orbit.job_runs where user_id = ${u}::uuid`;
    for (const r of runs.filter((x) => /^(calendar|contacts)-connect/.test(x.dedupe_key ?? '')))
      expect(r.dedupe_key).toContain(second!.id);
    // mail between the student's own accounts is the student's: the second address is their own, not a new person
    const strangers = await t.db.sql<{ primary_email: string | null }>`
      select primary_email from orbit.people where user_id = ${u}::uuid and not is_self and merged_into is null`;
    expect(strangers.map((p) => p.primary_email)).not.toContain('maya.school@state.edu');
  });

  it('a job for an account that was disconnected in the meantime is skipped, not failed', async () => {
    const u = await connectedUser(t.db, { email: 'maya.skip@example.com' });
    const time = virtualTime(NOW);
    const google = new FakeGoogle(time, 'maya.skip@example.com');
    const handlers = defaultHandlers({
      google: { accessToken: async () => 'at', invalidate() {} },
      fetch: google.fetch,
      clock: time.clock,
      sleep: time.sleep,
      random: () => 0,
    });
    await t.db.sql`select orbit.enqueue('orbit_sync', ${{
      kind: 'sync.gmail.incremental',
      userId: u,
      payload: { reason: 'poll', accountId: crypto.randomUUID() },
      dedupeKey: `gone:${u}`,
    }}::jsonb, 0)`;
    await drain(t, handlers, time.now);
    const [run] = await t.db.sql<{ status: string; error: string | null }>`
      select status, error from orbit.job_runs where user_id = ${u}::uuid and kind = 'sync.gmail.incremental'`;
    expect(run!.status).toBe('skipped');
    expect(google.calls).toHaveLength(0);
  });

  it('makeUser rows without accounts have no primary to find', async () => {
    const u = await makeUser(t.db);
    expect(await primaryGoogleId(t.db, u)).toBeUndefined();
    expect(await googleAccounts(t.db, u)).toEqual([]);
  });
});
