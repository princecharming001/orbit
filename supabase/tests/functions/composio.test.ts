/**
 * Google through Composio (_shared/composio.ts, routes/googleConnect.ts) end to end on PGlite with a fake Composio: the
 * proxied fetch and what its failures become, sends, connecting and refusing, sign-in beside it, the import and daily
 * caps, the crons, disconnecting and deleting. Composio's real service is not exercised here.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  COMPOSIO_BASE,
  composioFetch,
  composioTicket,
  narrowScopes,
} from '../../functions/_shared/composio.ts';
import { forgetFeatures } from '../../functions/_shared/features.ts';
import { queueFirstImport } from '../../functions/_shared/firstImport.ts';
import { googleTokenSource, NeedsReauth } from '../../functions/_shared/google.ts';
import { DailyCallsSpent, googleClient } from '../../functions/_shared/googleApi.ts';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { gmailSend } from '../../functions/_shared/sending/transport.ts';
import { makeServices } from '../../functions/_shared/services.ts';
import { createSession } from '../../functions/_shared/session.ts';
import { sqlVault } from '../../functions/_shared/vault.ts';
import { providerCleanup } from '../../functions/orbit-api/account.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import { upsertGoogleUser } from '../../functions/orbit-api/auth.ts';
import { COMPOSIO_IMPORT_MAX } from '../../functions/orbit-worker/handlers/gmail.ts';
import { defaultHandlers } from '../../functions/orbit-worker/worker.ts';
import { CLIENT_ID, fakeGoogle, jsonRes, recordingFetch } from '../helpers/google.ts';
import { clearQueues, connectedUser, drain } from '../helpers/ingest.ts';
import { NOW } from '../helpers/mailFixtures.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

const BASE = 'https://ref.supabase.co/functions/v1/orbit-api';
const APP = 'https://tryorbit.today';
const SECRET = 'c2Vzc2lvbi1zZWNyZXQtcGxhY2Vob2xkZXItMzItYnl0ZXMhIQ==';
const G = 'https://www.googleapis.com/auth/';
const KEY = 'composio-key-placeholder';
const PROXY = `${COMPOSIO_BASE}/tools/execute/proxy`;

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});
beforeEach(async () => {
  await clearQueues(t);
  await t.db.sql`delete from orbit.composio_calls`;
  await t.db.sql`delete from orbit.integration_accounts`;
  await launch(false);
});

async function launch(on: boolean) {
  await t.db.sql`select public.orbit_feature_launch_set('google_via_composio', ${on}, null)`;
  forgetFeatures(t.db);
}

type Proxied = {
  connected_account_id: string;
  user_id: string;
  endpoint: string;
  method: string;
  body?: Record<string, unknown>;
  binary_body?: { base64: string; content_type: string };
};

/** A Composio with connections by id: whose they are, what they may do, and where they stand. */
function fakeComposio(o: {
  google?: (p: Proxied) => { status: number; data?: unknown; headers?: Record<string, string> };
  proxy?: () => Response;
  connections?: Record<string, { status?: string; sub?: string; email?: string; scope?: string }>;
}) {
  let made = 0;
  /** what Google answers from now on, when a test sets it */
  const out: { answer?: typeof o.google; down?: boolean } = {};
  const connections = o.connections ?? {};
  const deleted: string[] = [];
  /** what Composio holds until Orbit says who came back: session → the connection and who it was made for */
  const held: Record<string, { id: string; owner: string }> = {};
  /** the ones whose access was also given back to Google, which ends every connection that account has */
  const revoked: string[] = [];
  const rec = recordingFetch(async (c) => {
    if (c.url === PROXY) {
      if (o.proxy) return o.proxy();
      const p = JSON.parse(c.body) as Proxied;
      const conn = connections[p.connected_account_id];
      if (p.endpoint.includes('/tokeninfo'))
        return jsonRes(200, {
          status: 200,
          data: { sub: conn?.sub, email: conn?.email, email_verified: 'true', scope: conn?.scope },
          headers: {},
        });
      if (p.endpoint.includes('/userinfo'))
        return jsonRes(200, {
          status: 200,
          data: { sub: conn?.sub, name: 'Ada Example', given_name: 'Ada', family_name: 'Example' },
          headers: {},
        });
      if (p.endpoint.endsWith('/calendars/primary'))
        return jsonRes(200, { status: 200, data: { id: conn?.email }, headers: {} });
      const g = (out.answer ?? o.google)?.(p) ?? { status: 200, data: {} };
      return jsonRes(200, { status: g.status, data: g.data, headers: g.headers ?? {} });
    }
    if (c.url === `${COMPOSIO_BASE}/connected_accounts/link`) {
      if (out.down) return jsonRes(500, {});
      const id = `ca_${++made}`;
      return jsonRes(201, {
        redirect_url: `https://connect.composio.dev/link/${id}`,
        connected_account_id: id,
      });
    }
    if (c.url === `${COMPOSIO_BASE}/connected_accounts/complete_auth`) {
      const b = JSON.parse(c.body) as { session_uri: string; user_id: string };
      const h = held[b.session_uri];
      delete held[b.session_uri];
      if (!h) return jsonRes(404, { error: { slug: 'gone' } });
      if (h.owner !== b.user_id) return jsonRes(400, { error: { slug: 'mismatch' } });
      return jsonRes(200, { connected_account_id: h.id, toolkit_slug: 'gmail' });
    }
    const one = c.url.match(/\/connected_accounts\/([^/?]+)/)?.[1];
    if (one && c.method === 'DELETE') {
      deleted.push(one);
      if (c.url.includes('revoke_on_delete=true')) revoked.push(one);
      return jsonRes(200, { success: true });
    }
    if (one) {
      const conn = connections[one];
      return conn ? jsonRes(200, { id: one, status: conn.status ?? 'ACTIVE' }) : jsonRes(404, { error: {} });
    }
    return jsonRes(200, {});
  });
  const proxied = () => rec.calls.filter((c) => c.url === PROXY).map((c) => JSON.parse(c.body) as Proxied);
  return Object.assign(out, {
    fetch: rec.fetch,
    calls: rec.calls,
    connections,
    deleted,
    revoked,
    held,
    proxied,
  });
}

async function composioUser(o: { calendar?: boolean; complete?: boolean } = {}) {
  const userId = await connectedUser(t.db);
  await t.db.sql`
    update orbit.integration_accounts
       set via = 'composio', connection_ids = ${o.calendar === false ? { mail: 'ca_mail' } : { mail: 'ca_mail', calendar: 'ca_cal' }}::jsonb,
           scopes = ${[`${G}gmail.readonly`, `${G}gmail.send`, `${G}calendar.readonly`, `${G}calendar.events`]}::text[],
           sync_state = ${o.complete ? { gmail: { historyId: '1000', backfill: { phase: 'complete' } } } : {}}::jsonb
     where user_id = ${userId}::uuid`;
  return userId;
}
const source = () =>
  googleTokenSource(
    { clientId: CLIENT_ID, clientSecret: 'x', redirectUri: '' },
    { db: t.db, vault: sqlVault(t.db) },
  );
const calls = async (userId: string) =>
  Number(
    (
      await t.db.sql<{
        calls: number;
      }>`select calls from orbit.composio_calls where user_id = ${userId}::uuid`
    )[0]?.calls ?? 0,
  );

describe('the proxied fetch', () => {
  const auth = (over = {}) => ({
    authorization: `Bearer ${composioTicket({ userId: 'u', ids: { mail: 'ca_mail', calendar: 'ca_cal' }, cap: 5, ...over })}`,
  });
  const URL_ =
    'https://gmail.googleapis.com/gmail/v1/users/me/messages/m1?format=metadata&metadataHeaders=From';

  it('passes a call with a real token through untouched', async () => {
    const c = fakeComposio({});
    const init = { headers: { authorization: 'Bearer ya29.real' } };
    await composioFetch(c.fetch, { apiKey: KEY })(URL_, init);
    expect(c.calls.map((x) => x.url)).toEqual([URL_]);
  });

  it('sends mail and calendar calls through their own connections and answers with what Google said', async () => {
    const c = fakeComposio({ google: () => ({ status: 404, data: { error: { code: 404 } } }) });
    const f = composioFetch(c.fetch, { apiKey: KEY });
    const res = await f(URL_, { headers: auth() });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: 404 } });
    await f('https://www.googleapis.com/calendar/v3/freeBusy', {
      method: 'POST',
      headers: { ...auth(), 'content-type': 'application/json' },
      body: '{"a":1}',
    });
    expect(c.proxied()).toMatchObject([
      { connected_account_id: 'ca_mail', endpoint: URL_, method: 'GET' },
      { connected_account_id: 'ca_cal', method: 'POST', body: { a: 1 } },
    ]);
    // the ticket stays here: neither Composio nor Google sees it
    expect(JSON.stringify(c.calls)).not.toContain('orbit-composio.');
  });

  it('says a part that was never connected is not permitted, without a call', async () => {
    const c = fakeComposio({});
    const res = await composioFetch(c.fetch, { apiKey: KEY })(
      'https://www.googleapis.com/calendar/v3/freeBusy',
      {
        headers: auth({ ids: { mail: 'ca_mail' } }),
      },
    );
    expect(res.status).toBe(403);
    expect(c.calls).toHaveLength(0);
  });

  it('never sends a ticket to Google when there is no key or the ticket is broken', async () => {
    const c = fakeComposio({});
    expect((await composioFetch(c.fetch, {})(URL_, { headers: auth() })).status).toBe(503);
    const bad = { authorization: 'Bearer orbit-composio.%%%' };
    expect((await composioFetch(c.fetch, { apiKey: KEY })(URL_, { headers: bad })).status).toBe(503);
    expect(c.calls).toHaveLength(0);
  });

  it("tells Composio's own failures apart", async () => {
    const via = async (proxy: Response, connections = {}) => {
      const c = fakeComposio({ proxy: () => proxy, connections });
      return composioFetch(c.fetch, { apiKey: KEY })(URL_, { headers: auth() });
    };
    const limited = await via(
      new Response('{"error":{"code":7800}}', { status: 429, headers: { 'retry-after': '7' } }),
    );
    expect([limited.status, limited.headers.get('retry-after')]).toEqual([429, '7']);
    // Orbit's key refused is not the student's connection failing
    expect((await via(jsonRes(401, {}))).status).toBe(503);
    expect((await via(jsonRes(400, {}), { ca_mail: { status: 'EXPIRED' } })).status).toBe(401);
    expect((await via(jsonRes(404, {}))).status).toBe(401);
    expect((await via(jsonRes(400, {}), { ca_mail: { status: 'ACTIVE' } })).status).toBe(502);
    expect((await via(jsonRes(500, {}))).status).toBe(502);
  });

  it('stores the narrow names of the broad permissions', () => {
    expect(narrowScopes(['openid', 'https://mail.google.com/', `${G}calendar`])).toEqual(
      [
        'openid',
        `${G}calendar.events`,
        `${G}calendar.readonly`,
        `${G}gmail.readonly`,
        `${G}gmail.send`,
      ].sort(),
    );
  });
});

describe('an account connected through Composio', () => {
  it('reads through the proxy, counts each call and marks the account when the connection ended', async () => {
    const userId = await composioUser();
    const c = fakeComposio({ google: () => ({ status: 200, data: { historyId: '9' } }) });
    const client = googleClient({
      tokens: source(),
      db: t.db,
      fetch: composioFetch(c.fetch, { apiKey: KEY, db: t.db }),
    });
    const url = 'https://gmail.googleapis.com/gmail/v1/users/me/profile';
    expect(await client.request(userId, { url, units: 1 })).toEqual({ historyId: '9' });
    expect(await calls(userId)).toBe(1);

    const gone = fakeComposio({
      proxy: () => jsonRes(400, {}),
      connections: { ca_mail: { status: 'REVOKED' } },
    });
    const broken = googleClient({
      tokens: source(),
      db: t.db,
      fetch: composioFetch(gone.fetch, { apiKey: KEY }),
    });
    await expect(broken.request(userId, { url, units: 1 })).rejects.toBeInstanceOf(NeedsReauth);
    const [a] = await t.db.sql`select status from orbit.integration_accounts where user_id = ${userId}::uuid`;
    expect(a!.status).toBe('needs_reauth');
  });

  it("stops background work at the day's cap, and never what a student asked for", async () => {
    const userId = await composioUser({ complete: true });
    await t.db
      .sql`insert into orbit.composio_calls values (${userId}::uuid, (now() at time zone 'utc')::date, 150)`;
    const c = fakeComposio({});
    const r = { url: 'https://gmail.googleapis.com/gmail/v1/users/me/profile', units: 1 };
    const make = (capped: boolean) =>
      googleClient({
        tokens: source(),
        db: t.db,
        fetch: composioFetch(c.fetch, { apiKey: KEY, db: t.db, capped }),
      });
    await expect(make(true).request(userId, r)).rejects.toBeInstanceOf(DailyCallsSpent);
    expect(c.proxied()).toHaveLength(0);
    await make(false).request(userId, r);
    expect(c.proxied()).toHaveLength(1);
  });

  it('sends once: a failure at Composio is not tried again, and a message with files goes as its bytes', async () => {
    const userId = await composioUser();
    const services = (f: typeof fetch) =>
      makeServices(
        {
          env: {
            composioKey: KEY,
            googleClientId: CLIENT_ID,
            googleClientSecret: 'x',
            googleRedirectUri: BASE,
          },
          fetch: f,
        },
        { db: t.db },
      );
    const bad = fakeComposio({ proxy: () => jsonRes(500, {}) });
    expect(await gmailSend(services(bad.fetch), userId, 'cmF3', null)).toMatchObject({
      ok: false,
      ambiguous: true,
    });
    expect(bad.proxied()).toHaveLength(1);

    const good = fakeComposio({ google: () => ({ status: 200, data: { id: 'm1', threadId: 't1' } }) });
    const s = services(good.fetch);
    expect(await gmailSend(s, userId, 'cmF3', 't1')).toEqual({
      ok: true,
      providerMessageId: 'm1',
      threadId: 't1',
    });
    expect(good.proxied()[0]!.body).toEqual({ raw: 'cmF3', threadId: 't1' });
    await gmailSend(s, userId, '', null, 'Subject: Café\r\n\r\nhi');
    const up = good.proxied()[1]!;
    expect(up.binary_body!.content_type).toContain('multipart/related');
    expect(Buffer.from(up.binary_body!.base64, 'base64').toString('utf8')).toContain('Subject: Café');
  });
});

describe('connecting', () => {
  const FULL = 'openid email https://mail.google.com/';
  async function harness(o: { env?: Record<string, string>; ownerId?: string } = {}) {
    const keys = await fakeGoogle();
    const c = fakeComposio({});
    const handler = makeApiHandler({
      env: {
        googleClientId: CLIENT_ID,
        googleClientSecret: 'client-secret-placeholder',
        googleRedirectUri: `${BASE}/auth/google/callback`,
        sessionSecret: SECRET,
        appUrl: APP,
        functionsUrl: 'https://ref.supabase.co/functions/v1',
        ownerId: o.ownerId,
      },
      db: t.db,
      fetch: c.fetch,
      jwks: keys.jwks,
      take: memoryTake(),
      agent: {
        env: { composioKey: KEY, composioMailConfig: 'ac_mail', composioCalendarConfig: 'ac_cal', ...o.env },
      },
    });
    const post = async (path: string, token: string, body: unknown = {}) => {
      const res = await handler(
        new Request(`${BASE}${path}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
      return { status: res.status, body: (await res.json()) as Record<string, any> };
    };
    return { handler, post, c };
  }
  async function student(name: string, scopes = ['openid', 'email', 'profile']) {
    const userId = (await upsertGoogleUser(t.db, {
      sub: `sub-${name}`,
      email: `${name}@example.com`,
      name: 'Test Student',
      scopes,
      refreshToken: `refresh-${name}`,
    }))!;
    await t.db
      .sql`insert into orbit.memberships (user_id, status, source) values (${userId}::uuid, 'paid', 'code')
                   on conflict do nothing`.catch(() => undefined);
    const token = (await createSession(t.db, { secret: SECRET }, userId)).accessToken;
    return { userId, token, sub: `sub-${name}`, email: `${name}@example.com` };
  }
  const stateOf = (h: Awaited<ReturnType<typeof harness>>) => {
    const link = h.c.calls.filter((x) => x.url.endsWith('/connected_accounts/link')).at(-1)!;
    return new URL(JSON.parse(link.body).callback_url).searchParams.get('connect')!;
  };
  const row = async (userId: string) =>
    (
      await t.db.sql<any>`select via, status, scopes, connection_ids, token_secret_id
        from orbit.integration_accounts where user_id = ${userId}::uuid`
    )[0];
  const jobs = async () =>
    (
      await t.db.sql<{ kind: string }>`select message->>'kind' as kind from pgmq.q_orbit_sync
        union all select message->>'kind' from pgmq.q_orbit_import`
    ).map((r) => r.kind);

  it('is hidden until the owner launches it', async () => {
    const h = await harness();
    const s = await student('hidden');
    expect((await h.post('/google/connect/start', s.token)).status).toBe(404);
  });

  it('connects mail, then the calendar, and queues the import', async () => {
    await launch(true);
    const h = await harness();
    const s = await student('maya');
    const start = await h.post('/google/connect/start', s.token, { from: 'onboarding' });
    expect(start.body).toMatchObject({ url: 'https://connect.composio.dev/link/ca_1', service: 'mail' });
    h.c.connections.ca_1 = { status: 'INITIATED', sub: s.sub, email: s.email, scope: FULL };
    const state = stateOf(h);
    expect((await h.post('/google/connect/finish', s.token, { state })).body).toEqual({ status: 'waiting' });
    h.c.connections.ca_1.status = 'ACTIVE';
    expect((await h.post('/google/connect/finish', s.token, { state })).body).toEqual({
      status: 'connected',
      next: 'calendar',
    });
    expect(await row(s.userId)).toMatchObject({
      via: 'composio',
      status: 'active',
      connection_ids: { mail: 'ca_1' },
    });
    expect(await jobs()).toEqual(['sync.gmail.backfill']);
    // one use
    expect((await h.post('/google/connect/finish', s.token, { state })).body.status).toBe('expired');

    expect((await h.post('/google/connect/start', s.token)).body.service).toBe('calendar');
    h.c.connections.ca_2 = { email: s.email };
    expect((await h.post('/google/connect/finish', s.token, { state: stateOf(h) })).body).toEqual({
      status: 'connected',
    });
    const a = await row(s.userId);
    expect(a.connection_ids).toEqual({ mail: 'ca_1', calendar: 'ca_2' });
    expect(a.scopes).toEqual(expect.arrayContaining([`${G}gmail.send`, `${G}calendar.events`]));
    expect(await jobs()).toContain('sync.calendar');
    expect((await h.post('/google/connect/start', s.token)).status).toBe(409);
  });

  it('refuses another mailbox, an unticked permission, and someone else finishing', async () => {
    await launch(true);
    const h = await harness();
    const s = await student('ana');
    const other = await student('eve');
    await h.post('/google/connect/start', s.token);
    h.c.connections.ca_1 = { sub: 'sub-else', email: 'else@example.com', scope: FULL };
    const state = stateOf(h);
    expect((await h.post('/google/connect/finish', other.token, { state })).body.status).toBe('expired');
    expect((await h.post('/google/connect/finish', s.token, { state })).body).toEqual({
      status: 'wrong_account',
      email: s.email,
    });
    await h.post('/google/connect/start', s.token);
    h.c.connections.ca_2 = { sub: s.sub, email: s.email, scope: 'openid email' };
    expect((await h.post('/google/connect/finish', s.token, { state: stateOf(h) })).body.status).toBe(
      'missing_permission',
    );
    expect(h.c.deleted).toEqual(['ca_1', 'ca_2']);
    expect(h.c.revoked).toEqual([]);
    expect(await row(s.userId)).toMatchObject({ via: 'google', connection_ids: null });
  });

  it('stops at the most students, and takes one connection for both when set up that way', async () => {
    await launch(true);
    await composioUser();
    const s = await student('late');
    expect(
      (await (await harness({ env: { composioMaxStudents: '1' } })).post('/google/connect/start', s.token))
        .body.error.code,
    ).toBe('full');
    const h = await harness({ env: { composioGoogleConfig: 'ac_all' } });
    expect((await h.post('/google/connect/start', s.token)).body.service).toBe('google');
    h.c.connections.ca_1 = { sub: s.sub, email: s.email, scope: `${FULL} ${G}calendar` };
    expect((await h.post('/google/connect/finish', s.token, { state: stateOf(h) })).body).toEqual({
      status: 'connected',
    });
    expect((await row(s.userId)).connection_ids).toEqual({ mail: 'ca_1', calendar: 'ca_1' });
  });

  it('proves a school with another Google account, joins, and keeps nothing of it', async () => {
    await launch(true);
    const h = await harness();
    const s = await student('personal');
    const before = await row(s.userId);
    const start = await h.post('/google/connect/start', s.token, { group: 'stanford' });
    expect(start.body.service).toBe('calendar');
    const link = h.c.calls.filter((x) => x.url.endsWith('/connected_accounts/link')).at(-1)!;
    expect(new URL(JSON.parse(link.body).callback_url).pathname).toBe('/friends');
    h.c.connections.ca_1 = { status: 'INITIATED', email: 'maya@cs.stanford.edu' };
    const state = stateOf(h);
    expect((await h.post('/google/connect/finish', s.token, { state })).body.status).toBe('waiting');
    h.c.connections.ca_1.status = 'ACTIVE';
    expect((await h.post('/google/connect/finish', s.token, { state })).body).toEqual({
      status: 'joined',
      group: 'stanford',
    });
    const groups = (await h.post('/friends/groups', s.token)).body.groups as Record<string, unknown>[];
    expect(groups.find((g) => g.slug === 'stanford')).toMatchObject({ joined: true, verifiedBy: 'email' });
    expect(groups.find((g) => g.slug === 'berkeley')).toMatchObject({ joined: false });
    // let go, not revoked; their own account is as it was and nothing is imported
    expect(h.c.deleted).toEqual(['ca_1']);
    expect(h.c.revoked).toEqual([]);
    expect(await row(s.userId)).toEqual(before);
    expect((await jobs()).filter((k) => /gmail|calendar/.test(k))).toEqual([]);
  });

  it('lets nobody into a school on another address, a look-alike, a held one, or for an open group', async () => {
    await launch(true);
    const h = await harness();
    const s = await student('outsider');
    const holder = await student('holder');
    await t.db.sql`update orbit.users set email = 'kept@stanford.edu' where id = ${holder.userId}::uuid`;
    const tries = [
      ['me@gmail.com', 'wrong_school'],
      ['me@notstanford.edu', 'wrong_school'],
      ['me@berkeley.edu', 'wrong_school'],
      ['Kept@stanford.edu', 'in_use'],
    ] as const;
    for (const [i, [email, status]] of tries.entries()) {
      await h.post('/google/connect/start', s.token, { group: 'stanford' });
      h.c.connections[`ca_${i + 1}`] = { email };
      const state = stateOf(h);
      if (!i)
        expect((await h.post('/google/connect/finish', holder.token, { state })).body.status).toBe('expired');
      expect((await h.post('/google/connect/finish', s.token, { state })).body.status).toBe(status);
    }
    expect(h.c.deleted).toEqual(['ca_1', 'ca_2', 'ca_3', 'ca_4']);
    const [m] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.group_members where user_id = ${s.userId}::uuid and status = 'member'`;
    expect(m!.n).toBe(0);
    for (const group of ['hustlers', 'nowhere', 7])
      expect((await h.post('/google/connect/start', s.token, { group })).status).toBe(400);
  });

  it('drops a calendar connection that ended when mail is connected again', async () => {
    await launch(true);
    const h = await harness();
    const s = await student('again');
    await t.db.sql`
      update orbit.integration_accounts set via = 'composio', status = 'needs_reauth',
             connection_ids = '{"mail":"ca_old","calendar":"ca_dead"}'::jsonb,
             scopes = ${[`${G}gmail.readonly`, `${G}gmail.send`, `${G}calendar.events`]}::text[]
       where user_id = ${s.userId}::uuid`;
    await h.post('/google/connect/start', s.token);
    h.c.connections.ca_1 = { sub: s.sub, email: s.email, scope: FULL };
    h.c.connections.ca_dead = { status: 'EXPIRED' };
    expect((await h.post('/google/connect/finish', s.token, { state: stateOf(h) })).body.next).toBe(
      'calendar',
    );
    expect((await row(s.userId)).connection_ids).toEqual({ mail: 'ca_1' });
    expect(h.c.deleted.sort()).toEqual(['ca_dead', 'ca_old']);
    // giving the old one back to Google would end the new one with it
    expect(h.c.revoked).toEqual([]);
  });

  it('asks for a name only at sign-in once launched, and a sign-in never undoes a connection', async () => {
    const h = await harness();
    const scope = async () => {
      const res = await h.handler(new Request(`${BASE}/auth/google/start?redirect=${APP}`));
      return new URL(res.headers.get('location')!).searchParams.get('scope')!;
    };
    expect(await scope()).toContain('gmail.readonly');
    await launch(true);
    expect(await scope()).toBe('openid email profile');

    const s = await student('back');
    await t.db
      .sql`update orbit.integration_accounts set via = 'composio', connection_ids = '{"mail":"ca_m"}'::jsonb,
                   scopes = ${[`${G}gmail.readonly`]}::text[] where user_id = ${s.userId}::uuid`;
    await student('back');
    expect(await row(s.userId)).toMatchObject({ via: 'composio', scopes: [`${G}gmail.readonly`] });

    // a student who gave Orbit's own app their mail keeps it through a name-only sign-in
    const old = await student('old', ['openid', `${G}gmail.readonly`]);
    const before = await row(old.userId);
    await upsertGoogleUser(t.db, {
      sub: old.sub,
      email: old.email,
      scopes: ['openid'],
      refreshToken: 'weaker',
      nameOnly: true,
    });
    expect(await row(old.userId)).toEqual(before);
    expect(await sqlVault(t.db).get(before.token_secret_id)).toBe('refresh-old');
  });

  describe('signing in through Composio', () => {
    beforeEach(async () => {
      await launch(true);
      await t.db
        .sql`insert into orbit_private.secrets (name, value) values ('ORBIT_COMPOSIO_VERIFIER', 'on') on conflict (name) do update set value = excluded.value`;
    });
    afterEach(async () => {
      await t.db
        .sql`insert into orbit_private.secrets (name, value) values ('ORBIT_COMPOSIO_VERIFIER', 'off') on conflict (name) do update set value = excluded.value`;
    });
    type H = Awaited<ReturnType<typeof harness>>;
    const get = (h: H, path: string, cookie?: string) =>
      h.handler(new Request(`${BASE}${path}`, { headers: cookie ? { cookie } : {} }));
    /** Leaves for Google: the cookie this browser now has, and the one-time session the consenting browser will get. */
    async function leave(h: H, who: { sub: string; email: string; scope?: string }) {
      const res = await get(h, `/auth/google/start?redirect=${APP}`);
      const link = res.headers.get('location')!;
      const id = link.split('/').at(-1)!;
      const made = h.c.calls.filter((x) => x.url.endsWith('/connected_accounts/link')).at(-1)!;
      h.c.connections[id] = { scope: FULL, ...who };
      const session = `session-${id}`;
      h.c.held[session] = { id, owner: JSON.parse(made.body).user_id };
      return { link, id, session, cookie: res.headers.get('set-cookie')!.split(';')[0]!, res, made };
    }
    const land = async (h: H, session?: string, cookie?: string) => {
      const res = await get(h, `/auth/composio/callback${session ? `?session_uri=${session}` : ''}`, cookie);
      const to = new URL(res.headers.get('location')!);
      return { to, f: new URLSearchParams(to.hash.slice(1)), res };
    };
    const users = async (sub: string) =>
      (await t.db.sql<any>`select id, email, full_name from orbit.users where google_sub = ${sub}`)[0];

    it('signs a new student in and connects their Gmail on one screen, with nothing read before they pay', async () => {
      const h = await harness();
      const a = await leave(h, { sub: 'sub-new', email: 'new@example.com' });
      expect(a.link).toContain('connect.composio.dev');
      expect(a.res.headers.get('set-cookie')).toMatch(/HttpOnly; Secure; SameSite=Lax/);
      // what Composio's page can show says nothing that would let someone else finish
      expect(a.made.body).not.toContain(a.cookie.split('=')[1]!);
      // this database makes everyone a member; this student has not paid
      await t.db.sql`
        create or replace function pg_temp.nobody() returns trigger language plpgsql as
          $$ begin delete from orbit.memberships where user_id = new.id; return null; end $$`;
      await t.db
        .sql`create trigger zz_unpaid after insert on orbit.users for each row execute function pg_temp.nobody()`;
      const { to, f, res } = await land(h, a.session, a.cookie).finally(
        () => t.db.sql`drop trigger zz_unpaid on orbit.users`,
      );
      expect(to.origin + to.pathname).toBe(`${APP}/auth/done`);
      expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
      const session = await h.handler(
        new Request(`${BASE}/auth/session`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: f.get('code') }),
        }),
      );
      expect(((await session.json()) as any).user).toMatchObject({
        email: 'new@example.com',
        fullName: 'Ada Example',
      });
      const u = await users('sub-new');
      const saved = await row(u.id);
      expect(saved).toMatchObject({ via: 'composio', status: 'active', connection_ids: { mail: a.id } });
      expect(saved.scopes).toContain(`${G}gmail.send`);
      expect(await jobs()).toEqual([]);
      // the day they pay, the same connection is what gets read
      expect(await queueFirstImport(t.db, u.id)).toBe(true);
      // Composio knows the connection by the name it was made under, not by the student's Orbit id
      const token = await source().accessToken(u.id);
      await composioFetch(h.c.fetch, { apiKey: KEY })(
        'https://gmail.googleapis.com/gmail/v1/users/me/profile',
        {
          headers: { authorization: `Bearer ${token}` },
        },
      );
      expect(h.c.proxied().at(-1)!.user_id).toBe(JSON.parse(a.made.body).user_id);
    });

    it('lets nobody in on a link someone else finished', async () => {
      const h = await harness();
      const a = await leave(h, { sub: 'sub-victim', email: 'victim@example.com' });
      // the victim's browser comes back from a copied link without the cookie: refused, and the session is not spent
      expect((await land(h, a.session)).f.get('error')).toBe('invalid_state');
      expect(h.c.held[a.session]).toBeDefined();
      // the one who sent it has the cookie and never the session
      const guess = await land(h, undefined, a.cookie);
      expect(guess.f.get('code')).toBeNull();
      // that was their one try
      expect((await land(h, a.session, a.cookie)).f.get('error')).toBe('invalid_state');
      // another trip's session under this cookie is not theirs either
      const b = await leave(h, { sub: 'sub-victim', email: 'victim@example.com' });
      const mine = await leave(h, { sub: 'sub-thief', email: 'thief@example.com' });
      expect((await land(h, b.session, mine.cookie)).f.get('code')).toBeNull();
      expect(await users('sub-victim')).toBeUndefined();
      expect(await users('sub-thief')).toBeUndefined();
    });

    it('signs in once for each trip, and not after it is too old', async () => {
      const h = await harness();
      const a = await leave(h, { sub: 'sub-once', email: 'once@example.com' });
      expect((await land(h, a.session, a.cookie)).f.get('code')).toBeTruthy();
      expect((await land(h, a.session, a.cookie)).f.get('error')).toBe('invalid_state');
      const b = await leave(h, { sub: 'sub-once', email: 'once@example.com' });
      await t.db.sql`update orbit.oauth_states set expires_at = now() - interval '1 minute'`;
      expect((await land(h, b.session, b.cookie)).f.get('error')).toBe('invalid_state');
    });

    it('renews the mail of someone who comes back, and lets the old connection go', async () => {
      const h = await harness();
      const one = await leave(h, { sub: 'sub-again', email: 'again@example.com' });
      await land(h, one.session, one.cookie);
      const u = await users('sub-again');
      await t.db
        .sql`update orbit.integration_accounts set connection_ids = connection_ids || '{"calendar":"ca_cal"}'::jsonb
                      where user_id = ${u.id}::uuid`;
      h.c.connections.ca_cal = {};
      const two = await leave(h, { sub: 'sub-again', email: 'again@example.com' });
      await land(h, two.session, two.cookie);
      expect((await row(u.id)).connection_ids).toMatchObject({ mail: two.id, calendar: 'ca_cal' });
      expect(h.c.deleted).toEqual([one.id]);
      expect(h.c.revoked).toEqual([]);
      expect((await users('sub-again')).id).toBe(u.id);
    });

    it('lets in someone who left the Gmail boxes unticked, and leaves mail that already works alone', async () => {
      const h = await harness();
      const a = await leave(h, { sub: 'sub-shy', email: 'shy@example.com', scope: 'openid email' });
      expect((await land(h, a.session, a.cookie)).f.get('code')).toBeTruthy();
      expect(h.c.deleted).toEqual([a.id]);
      expect((await row((await users('sub-shy')).id)).via).toBe('google');

      const old = await student('direct', ['openid', `${G}gmail.readonly`, `${G}gmail.send`]);
      const before = await row(old.userId);
      const b = await leave(h, { sub: old.sub, email: old.email });
      expect((await land(h, b.session, b.cookie)).f.get('code')).toBeTruthy();
      expect(await row(old.userId)).toEqual(before);
    });

    it('connects from inside the app by the same way back', async () => {
      const h = await harness();
      const s = await student('inside');
      const started = await h.post('/google/connect/start', s.token, { from: 'onboarding' });
      const go = new URL(started.body.url);
      expect(go.pathname).toContain('/orbit-api/auth/composio/go');
      const res = await get(h, `/auth/composio/go${go.search}`);
      const id = res.headers.get('location')!.split('/').at(-1)!;
      const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
      h.c.connections[id] = { sub: s.sub, email: s.email, scope: FULL };
      h.c.held.sess = { id, owner: s.userId };
      const { to } = await land(h, 'sess', cookie);
      expect(to.pathname).toBe('/onboarding/mail');
      const state = to.searchParams.get('connect')!;
      expect((await h.post('/google/connect/finish', s.token, { state })).body).toMatchObject({
        status: 'connected',
      });
    });

    it('proves a school by the same way back, to the groups page', async () => {
      const h = await harness();
      const s = await student('byway');
      const started = await h.post('/google/connect/start', s.token, { group: 'stanford' });
      const go = new URL(started.body.url);
      expect(go.pathname).toContain('/orbit-api/auth/composio/go');
      const res = await get(h, `/auth/composio/go${go.search}`);
      const id = res.headers.get('location')!.split('/').at(-1)!;
      const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
      h.c.connections[id] = { email: 'byway@stanford.edu' };
      h.c.held.school = { id, owner: s.userId };
      const { to } = await land(h, 'school', cookie);
      expect(to.pathname).toBe('/friends');
      const state = to.searchParams.get('connect')!;
      expect((await h.post('/google/connect/finish', s.token, { state })).body).toEqual({
        status: 'joined',
        group: 'stanford',
      });
      expect(h.c.deleted).toEqual([id]);
    });

    it('falls back to Orbit’s own name-only screen when Composio cannot make a link', async () => {
      const h = await harness({ env: { composioMailConfig: 'ac_mail' } });
      h.c.down = true;
      const res = await get(h, `/auth/google/start?redirect=${APP}`);
      const to = new URL(res.headers.get('location')!);
      expect(to.host).toBe('accounts.google.com');
      expect(to.searchParams.get('scope')).toBe('openid email profile');
    });
  });

  it('says it is on only once there are keys, and puts a scheduled chat on the calendar', async () => {
    await launch(true);
    const s = await student('host');
    const features = async (env?: Record<string, string>) => {
      const h = await harness({ env });
      const res = await h.handler(
        new Request(`${BASE}/auth/me`, { headers: { authorization: `Bearer ${s.token}` } }),
      );
      return ((await res.json()) as { features: string[] }).features;
    };
    expect(await features({ composioKey: '' })).toEqual([]);
    expect(await features()).toEqual(['google_via_composio']);

    const h = await harness();
    const invite = {
      summary: 'Coffee chat: Test / Ana',
      startAt: '2027-01-05T17:00:00.000Z',
      endAt: '2027-01-05T17:30:00.000Z',
      timeZone: 'America/New_York',
      attendee: { email: 'ana@example.com', name: 'Ana' },
      meet: true,
      requestId: 'meet-1',
    };
    // an account that is not connected this way sends its own invites
    expect((await h.post('/calendar/invite', s.token, invite)).status).toBe(409);
    await t.db
      .sql`update orbit.integration_accounts set via = 'composio', connection_ids = '{"calendar":"ca_c"}'::jsonb
                    where user_id = ${s.userId}::uuid`;
    h.c.answer = () => ({
      status: 200,
      data: { id: 'ev1', summary: invite.summary, hangoutLink: 'https://meet.google.com/abc' },
    });
    expect((await h.post('/calendar/invite', s.token, invite)).body).toEqual({
      eventId: 'ev1',
      title: invite.summary,
      meetUrl: 'https://meet.google.com/abc',
    });
    const [sent] = h.c.proxied();
    expect(sent).toMatchObject({ connected_account_id: 'ca_c', method: 'POST' });
    expect(sent!.endpoint).toContain('sendUpdates=all&conferenceDataVersion=1');
    expect(sent!.body!.attendees).toEqual([{ email: 'ana@example.com', displayName: 'Ana' }]);
    const bad = { ...invite, attendee: { email: 'nobody' } };
    expect((await h.post('/calendar/invite', s.token, bad)).status).toBe(400);
  });

  it('disconnects the mail and leaves the sign-in, and lets go of it when the account is deleted', async () => {
    const h = await harness();
    const s = await student('leaver');
    const set = () => t.db.sql`
      update orbit.integration_accounts set via = 'composio', connection_ids = '{"mail":"ca_m","calendar":"ca_c"}'::jsonb
       where user_id = ${s.userId}::uuid`;
    await set();
    const [a] = await t.db.sql`select id from orbit.integration_accounts where user_id = ${s.userId}::uuid`;
    expect((await h.post('/google/accounts/disconnect', s.token, { id: a!.id })).status).toBe(200);
    expect(h.c.deleted.sort()).toEqual(['ca_c', 'ca_m']);
    expect(h.c.revoked.sort()).toEqual(['ca_c', 'ca_m']);
    expect(await row(s.userId)).toMatchObject({ via: 'google', connection_ids: null, status: 'active' });

    await set();
    const c = fakeComposio({});
    const out = await providerCleanup(
      { db: t.db, google: undefined, fetch: c.fetch, composioKey: KEY },
      s.userId,
    );
    expect(c.deleted.sort()).toEqual(['ca_c', 'ca_m']);
    expect(c.revoked.sort()).toEqual(['ca_c', 'ca_m']);
    expect(out.googleRevoke).toBe('done');
  });
});

describe('the call diet', () => {
  it('imports recent mail only, up to the cap', async () => {
    const userId = await composioUser();
    let ms = 0;
    const g = { list: 0, meta: 0, queries: [] as string[] };
    const c = fakeComposio({
      google: (p) => {
        const u = new URL(p.endpoint);
        if (u.pathname.endsWith('/profile'))
          return { status: 200, data: { historyId: '5', emailAddress: 'a@b.c' } };
        if (u.pathname.endsWith('/sendAs')) return { status: 200, data: { sendAs: [] } };
        if (u.pathname.endsWith('/messages')) {
          g.queries.push(u.searchParams.get('q')!);
          const page = Number(u.searchParams.get('pageToken') ?? 0);
          return {
            status: 200,
            data: {
              messages: Array.from({ length: 250 }, (_, i) => ({
                id: `m${page}-${i}`,
                threadId: `t${page}-${i}`,
              })),
              nextPageToken: String(page + 1),
              resultSizeEstimate: 9000,
            },
          };
        }
        if (/\/messages\/m/.test(u.pathname)) {
          g.meta++;
          return { status: 404, data: { error: { code: 404 } } };
        }
        return { status: 200, data: { items: [], messages: [] } };
      },
    });
    const handlers = defaultHandlers({
      google: source(),
      fetch: c.fetch,
      composioKey: KEY,
      clock: () => ms,
      sleep: async (n) => {
        ms += n;
      },
    });
    await t.db
      .sql`select orbit.enqueue('orbit_import', ${{ kind: 'sync.gmail.backfill', userId, payload: { phase: 'recent' }, dedupeKey: `b:${userId}` }}::jsonb)`;
    await drain(
      t,
      {
        'sync.gmail.backfill': handlers['sync.gmail.backfill']!,
        'score.user': async () => {},
        'sync.calendar': async () => {},
      },
      () => new Date(NOW),
    );
    const [a] = await t.db
      .sql<any>`select sync_state from orbit.integration_accounts where user_id = ${userId}::uuid`;
    expect(a.sync_state.gmail.backfill).toMatchObject({
      phase: 'complete',
      done: COMPOSIO_IMPORT_MAX,
      total: COMPOSIO_IMPORT_MAX,
      capped: true,
    });
    expect(g.meta).toBe(COMPOSIO_IMPORT_MAX);
    expect(g.queries.every((q) => q.startsWith('newer_than:90d') && q.includes('-category:promotions'))).toBe(
      true,
    );
    // no push subscription is asked for: the topic is Orbit's, the app is Composio's
    expect(c.proxied().some((p) => p.endpoint.endsWith('/watch'))).toBe(false);
  });

  it('polls a Composio mailbox every six hours, its calendar nightly, and others as before', async () => {
    const mine = await composioUser({ complete: true });
    const theirs = await connectedUser(t.db);
    await t.db.sql`update orbit.users set last_seen_at = now() where id in (${mine}::uuid, ${theirs}::uuid)`;
    const set = (ago: string) =>
      t.db.sql`update orbit.integration_accounts set last_synced_at = now() - ${ago}::interval`;
    const queued = async (fn: 'enqueue_incremental_syncs' | 'enqueue_nightly') => {
      await clearQueues(t);
      if (fn === 'enqueue_nightly') await t.db.sql`select orbit.enqueue_nightly()`;
      else await t.db.sql`select orbit.enqueue_incremental_syncs()`;
      const rows = await t.db.sql<{ kind: string; u: string }>`
        select message->>'kind' as kind, message->>'userId' as u from pgmq.q_orbit_sync`;
      const of = (u: string) =>
        rows
          .filter((r) => r.u === u)
          .map((r) => r.kind)
          .filter((k) => k !== 'sync.contacts')
          .sort();
      return { mine: of(mine), theirs: of(theirs) };
    };
    await set('1 hour');
    expect(await queued('enqueue_incremental_syncs')).toEqual({
      mine: [],
      theirs: ['sync.calendar', 'sync.gmail.incremental'],
    });
    await set('7 hours');
    expect((await queued('enqueue_incremental_syncs')).mine).toEqual(['sync.gmail.incremental']);
    expect(await queued('enqueue_nightly')).toEqual({
      mine: ['sync.calendar'],
      theirs: ['sync.calendar', 'sync.gmail.incremental'],
    });
  });
});
