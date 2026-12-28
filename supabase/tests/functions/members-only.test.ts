/**
 * Members only: someone signed in who has not paid (or used a code, or been grandfathered) gets nothing that costs
 * money or does work for them. Sign-in no longer starts the first Gmail import (becoming a member does), the worker
 * drops their background jobs as skipped, and orbit-claude, orbit-connectors, orbit-research and orbit-notify refuse
 * them 402 `membership_required` while serving members as before. This database makes nobody a member by default.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cachedMember, requestMember, sqlMember } from '../../functions/_shared/membership.ts';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { memorySharedCache } from '../../functions/_shared/research/web';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import { waiverHash } from '../../functions/orbit-api/routes/membership.ts';
import { makeHandler as makeClaudeHandler } from '../../functions/orbit-claude/proxy.ts';
import {
  memoryTake as connectorsTake,
  makeHandler as makeConnectorsHandler,
} from '../../functions/orbit-connectors/connectors.ts';
import { makeNotifyHandler, sweep } from '../../functions/orbit-notify/notify.ts';
import {
  accountToken,
  makeHandler as makeResearchHandler,
  memoryStore,
  memoryTake as researchTake,
} from '../../functions/orbit-research/research.ts';
import { MEMBERSHIP_LINK } from '../../functions/orbit-webhooks/stripe.ts';
import { makeWebhookHandler } from '../../functions/orbit-webhooks/webhooks.ts';
import { runTick } from '../../functions/orbit-worker/worker.ts';
import { BASE as API_BASE, APP, SECRET, signedInUser } from '../helpers/agents.ts';
import { CLIENT_ID, type FakeGoogle, fakeGoogle, jsonRes, recordingFetch } from '../helpers/google.ts';
import { freshDb, makeUser, type TestDb } from '../helpers/pglite.ts';

const ORIGIN = 'https://tryorbit.today';
// the real time, to the second: the sessions the helper makes are checked against the handlers' clocks
const NOW = new Date(Math.floor(Date.now() / 1000) * 1000);
const QUEUES = [
  'orbit_send',
  'orbit_classify',
  'orbit_sync',
  'orbit_cadence',
  'orbit_import',
  'orbit_extension',
  'orbit_score',
  'orbit_enrich',
];

let t: TestDb;
let g: FakeGoogle;
beforeAll(async () => {
  t = await freshDb(undefined, { members: false });
  g = await fakeGoogle();
});
afterAll(async () => {
  await t.pg.close();
});
beforeEach(async () => {
  for (const q of QUEUES) await t.pg.exec(`delete from pgmq.q_${q}; delete from pgmq.a_${q};`);
  await t.pg.exec('delete from orbit.job_runs; delete from orbit.dead_letters;');
});

const join = (userId: string, status = 'paid') =>
  t.db.sql`insert into orbit.memberships (user_id, status) values (${userId}::uuid, ${status})`;
const queued = async (kind: string) =>
  (
    await t.db.query<{ user_id: string; key: string | null }>(
      // everyday syncs, and a mailbox's first import on its own queue (plan 50)
      `select message->>'userId' as user_id, message->>'dedupeKey' as key
         from (select * from pgmq.q_orbit_sync union all select * from pgmq.q_orbit_import) q
        where message->>'kind' = '${kind}'`,
    )
  ).map((r) => r.user_id);
const send = (queue: string, msg: unknown) =>
  t.db.sql`select pgmq.send(${queue}, ${JSON.stringify(msg)}::jsonb)`;
const runs = () =>
  t.db.sql<{ kind: string; status: string; error: string | null }>`
    select kind, status, error from orbit.job_runs order by id`;

describe('the first Gmail import', () => {
  function api(over: { waiverCodeHash?: string } = {}) {
    const rec = recordingFetch(async (c) => {
      if (c.url === 'https://oauth2.googleapis.com/token') {
        const form = new URLSearchParams(c.body);
        return jsonRes(200, {
          access_token: 'access-placeholder',
          expires_in: 3599,
          refresh_token: 'refresh-placeholder',
          scope: 'openid https://www.googleapis.com/auth/gmail.readonly',
          id_token: await g.idToken({
            sub: `sub-${form.get('code')}`,
            email: `${form.get('code')}@example.com`,
          }),
        });
      }
      return jsonRes(200, {});
    });
    return makeApiHandler({
      env: {
        googleClientId: CLIENT_ID,
        googleClientSecret: 'client-secret-placeholder',
        googleRedirectUri: `${API_BASE}/auth/google/callback`,
        sessionSecret: SECRET,
        appUrl: APP,
        ...over,
      },
      db: t.db,
      fetch: rec.fetch,
      jwks: g.jwks,
      take: memoryTake(),
    });
  }
  async function signIn(handler: (r: Request) => Promise<Response>, code: string) {
    const start = await handler(
      new Request(`${API_BASE}/auth/google/start?redirect=${encodeURIComponent(APP)}`),
    );
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const cb = await handler(new Request(`${API_BASE}/auth/google/callback?code=${code}&state=${state}`));
    expect(new URL(cb.headers.get('location')!).hash).toContain('code=');
    const [u] = await t.db.sql<{
      id: string;
    }>`select id from orbit.users where email = ${`${code}@example.com`}`;
    return u!.id;
  }

  it('is not queued when someone who has not paid signs in', async () => {
    const userId = await signIn(api(), `newcomer${Date.now()}`);
    expect(await queued('sync.gmail.backfill')).not.toContain(userId);
    expect(await queued('sync.gmail.backfill')).toEqual([]);
  });

  it('is queued at sign-in for a member, as before', async () => {
    const code = `member${Date.now()}`;
    const handler = api();
    const userId = await signIn(handler, code);
    await join(userId);
    await signIn(handler, code);
    expect(await queued('sync.gmail.backfill')).toEqual([userId]);
  });

  it('is queued when a code makes them a member', async () => {
    const SALT = 'salt-for-tests';
    const CODE = 'test-waiver-not-real';
    const handler = api({ waiverCodeHash: `${SALT}:${await waiverHash(SALT, CODE)}` });
    const { userId, token } = await signedInUser(t);
    expect(await queued('sync.gmail.backfill')).toEqual([]);
    const r = await handler(
      new Request(`${API_BASE}/membership/code`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ code: CODE }),
      }),
    );
    expect(r.status).toBe(200);
    expect(await queued('sync.gmail.backfill')).toEqual([userId]);
  });

  it('is queued when a checkout makes them a member, and only once', async () => {
    const { userId } = await signedInUser(t);
    const SECRET_WH = 'whsec_test_placeholder';
    const hook = makeWebhookHandler({
      db: t.db,
      pubsubToken: 'x',
      unipileSecret: 'y',
      stripeSecret: async () => SECRET_WH,
      now: () => NOW,
    });
    const raw = JSON.stringify({
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_members_only',
          client_reference_id: userId,
          payment_link: MEMBERSHIP_LINK,
          payment_status: 'paid',
          amount_total: 3000,
        },
      },
    });
    const ts = Math.floor(NOW.getTime() / 1000);
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(SECRET_WH),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${raw}`));
    const sig = `t=${ts},v1=${[...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
    const post = () =>
      hook(
        new Request('https://ref.supabase.co/functions/v1/orbit-webhooks/stripe', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'stripe-signature': sig },
          body: raw,
        }),
      );
    expect((await post()).status).toBe(200);
    // Stripe sends it again: still one import
    expect((await post()).status).toBe(200);
    expect(await queued('sync.gmail.backfill')).toEqual([userId]);
  });

  it('is not queued for a member who gave no Gmail access', async () => {
    const { userId, token } = await signedInUser(t, { scopes: ['openid'] });
    const SALT = 'salt-for-tests';
    const CODE = 'test-waiver-not-real';
    const handler = api({ waiverCodeHash: `${SALT}:${await waiverHash(SALT, CODE)}` });
    await handler(
      new Request(`${API_BASE}/membership/code`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ code: CODE }),
      }),
    );
    expect(await queued('sync.gmail.backfill')).not.toContain(userId);
  });
});

describe('the worker', () => {
  it('drops a non-member’s job as skipped, never as an error or a dead letter', async () => {
    const outsider = await makeUser(t.db);
    const ran = vi.fn(async () => {});
    await send('orbit_sync', { kind: 'sync.gmail.backfill', userId: outsider, payload: {}, dedupeKey: 'k1' });
    const s = await runTick({ db: t.db, handlers: { 'sync.gmail.backfill': ran } });
    expect(s).toMatchObject({ processed: 1, skipped: 1, failed: 0, deadLettered: 0 });
    expect(ran).not.toHaveBeenCalled();
    expect(await runs()).toEqual([{ kind: 'sync.gmail.backfill', status: 'skipped', error: 'not_member' }]);
    expect(await t.db.sql`select 1 from orbit.dead_letters`).toHaveLength(0);
    // a skip never holds back the same job once they are a member
    await join(outsider);
    await send('orbit_sync', { kind: 'sync.gmail.backfill', userId: outsider, payload: {}, dedupeKey: 'k1' });
    await runTick({ db: t.db, handlers: { 'sync.gmail.backfill': ran } });
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it('skips a member whose payment was taken back', async () => {
    const refunded = await makeUser(t.db);
    await join(refunded);
    await t.db.sql`update orbit.memberships set revoked_at = now(), revoked_reason = 'refunded'
                    where user_id = ${refunded}::uuid`;
    const ran = vi.fn(async () => {});
    await send('orbit_score', { kind: 'score.user', userId: refunded, payload: {} });
    await runTick({ db: t.db, handlers: { 'score.user': ran } });
    expect(ran).not.toHaveBeenCalled();
    expect((await runs())[0]).toMatchObject({ status: 'skipped', error: 'not_member' });
  });

  it('runs members’ jobs, the owner’s without a row, jobs with no student, and the clean-up kinds', async () => {
    const member = await makeUser(t.db);
    await join(member, 'grandfathered');
    const owner = await makeUser(t.db);
    const outsider = await makeUser(t.db);
    const ran = vi.fn(async () => {});
    await send('orbit_enrich', { kind: 'noop', userId: member, payload: {} });
    await send('orbit_enrich', { kind: 'noop', userId: owner, payload: {} });
    await send('orbit_enrich', { kind: 'noop', userId: null, payload: {} });
    await send('orbit_score', { kind: 'friend_shares_refresh', userId: outsider, payload: {} });
    const s = await runTick({
      db: t.db,
      ownerId: owner.toUpperCase(),
      handlers: { noop: ran, friend_shares_refresh: ran },
    });
    expect(s).toMatchObject({ ok: 4, skipped: 0 });
    expect(ran).toHaveBeenCalledTimes(4);
  });
});

describe('the shared check', () => {
  it('counts a membership not taken back, and the owner without one', async () => {
    const a = await makeUser(t.db);
    const b = await makeUser(t.db);
    await join(a);
    expect(await sqlMember(t.db)(a)).toBe(true);
    expect(await sqlMember(t.db)(b)).toBe(false);
    expect(await sqlMember(t.db, b)(b)).toBe(true);
    const [row] = await t.db.sql<{ yes: boolean; no: boolean }>`
      select public.orbit_is_member(${a}::uuid) as yes, public.orbit_is_member(${b}::uuid) as no`;
    expect(row).toEqual({ yes: true, no: false });
  });

  it('remembers a yes, never a no', async () => {
    const answers = [false, true, false];
    const lookup = vi.fn(async () => answers.shift()!);
    const m = cachedMember(lookup, () => 0);
    expect(await m('u')).toBe(false);
    expect(await m('u')).toBe(true);
    expect(await m('u')).toBe(true);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('refuses without a session, with a forged one, and when the lookup fails', async () => {
    const { userId, token } = await signedInUser(t);
    const req = (h: Record<string, string>) => new Request('https://x.test/', { headers: h });
    const gate = { sessionSecret: SECRET, member: async () => true };
    expect(await requestMember(req({}), gate)).toMatchObject({ status: 401 });
    expect(await requestMember(req({ 'x-orbit-session': `${token}x` }), gate)).toMatchObject({ status: 401 });
    expect(
      await requestMember(req({ 'x-orbit-session': token }), { ...gate, sessionSecret: undefined }),
    ).toMatchObject({ status: 503 });
    expect(
      await requestMember(req({ 'x-orbit-session': token }), {
        ...gate,
        member: async () => {
          throw new Error('down');
        },
      }),
    ).toMatchObject({ status: 503 });
    expect(await requestMember(req({ authorization: `Bearer ${token}` }), gate)).toEqual({
      ok: true,
      userId,
    });
  });
});

describe('orbit-claude', () => {
  function proxy() {
    const upstream = vi.fn(async () => jsonRes(200, { id: 'msg', type: 'message', content: [], usage: {} }));
    const handler = makeClaudeHandler({
      apiKey: 'sk-ant-placeholder',
      origins: (o) => o === ORIGIN,
      take: async () => ({ allowed: true }),
      sessionSecret: SECRET,
      member: sqlMember(t.db),
      fetch: upstream as unknown as typeof fetch,
    });
    const ask = (headers: Record<string, string> = {}) =>
      handler(
        new Request('https://ref.supabase.co/functions/v1/orbit-claude/v1/messages', {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers },
          body: JSON.stringify({
            model: 'claude-opus-5-5',
            max_tokens: 100,
            messages: [{ role: 'user', content: 'hi' }],
          }),
        }),
      );
    return { ask, upstream };
  }

  it('refuses a signed-in non-member 402 and asks Anthropic nothing', async () => {
    const { token } = await signedInUser(t);
    const p = proxy();
    const r = await p.ask({ 'x-orbit-session': token });
    expect(r.status).toBe(402);
    expect(r.headers.get('x-orbit-limit')).toBe('membership');
    expect(((await r.json()) as { error: { type: string } }).error.type).toBe('membership_required');
    expect(p.upstream).not.toHaveBeenCalled();
  });

  it('serves a member', async () => {
    const { userId, token } = await signedInUser(t);
    await join(userId);
    const p = proxy();
    expect((await p.ask({ 'x-orbit-session': token })).status).toBe(200);
    expect(p.upstream).toHaveBeenCalledTimes(1);
  });
});

describe('orbit-connectors', () => {
  function connectors() {
    const handler = makeConnectorsHandler({
      unipileKey: 'unipile-placeholder',
      unipileBase: 'https://unipile.test',
      villageKey: undefined,
      villageBase: undefined,
      origins: (o) => o === ORIGIN,
      take: connectorsTake(),
      members: { sessionSecret: SECRET, member: sqlMember(t.db) },
      fetch: (async () => jsonRes(500, {})) as unknown as typeof fetch,
    });
    return (path: string, headers: Record<string, string> = {}) =>
      handler(
        new Request(`https://ref.supabase.co/functions/v1/orbit-connectors${path}`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers },
          body: '{}',
        }),
      );
  }

  it('refuses a signed-in non-member 402, and anyone without a session 401', async () => {
    const { token } = await signedInUser(t);
    const call = connectors();
    const r = await call('/paths', { 'x-orbit-session': token });
    expect(r.status).toBe(402);
    expect(await r.json()).toMatchObject({ code: 'membership_required' });
    expect((await call('/connect/start', { 'x-orbit-session': token })).status).toBe(402);
    expect((await call('/connect/start')).status).toBe(401);
    // what is set up stays readable to anyone
    expect((await call('/providers')).status).toBe(200);
  });

  it('lets a member through to the route', async () => {
    const { userId, token } = await signedInUser(t);
    await join(userId);
    // Village has no key here: past the membership check, the route answers that it is not set up
    const r = await connectors()('/paths', { 'x-orbit-session': token });
    expect(r.status).toBe(503);
    expect(r.headers.get('x-orbit-connector')).toBe('unconfigured');
  });
});

describe('orbit-research', () => {
  const KEY = 'service-role-key-for-tests';
  function research() {
    const handler = makeResearchHandler({
      origins: (o) => o === ORIGIN,
      signingKey: KEY,
      browserKept: async () => true,
      salt: 'test',
      take: researchTake(() => NOW.getTime()),
      store: memoryStore(() => NOW.getTime()),
      cache: memorySharedCache(() => NOW.getTime()),
      members: { sessionSecret: SECRET, member: sqlMember(t.db) },
      now: () => NOW,
    });
    return (path: string, body: unknown, headers: Record<string, string> = {}) =>
      handler(
        new Request(`https://ref.supabase.co/functions/v1/orbit-research${path}`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers },
          body: JSON.stringify(body),
        }),
      );
  }

  it('refuses a signed-in non-member 402 and anyone without a session 401, and keeps "remove me" public', async () => {
    const { token } = await signedInUser(t);
    const call = research();
    const status = { accountId: 'acc_1', token: await accountToken('acc_1', KEY) };
    const r = await call('/status', status, { 'x-orbit-session': token });
    expect(r.status).toBe(402);
    expect(await r.json()).toMatchObject({ ok: false, reason: 'membership_required' });
    expect((await call('/quick', status)).status).toBe(401);
    expect([401, 402]).not.toContain((await call('/remove', { name: 'Dana Liu', company: 'Ramp' })).status);
  });

  it('serves a member', async () => {
    const { userId, token } = await signedInUser(t);
    await join(userId);
    const r = await research()(
      '/status',
      { accountId: 'acc_1', token: await accountToken('acc_1', KEY) },
      { 'x-orbit-session': token },
    );
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true });
  });
});

describe('orbit-notify', () => {
  const notify = () =>
    makeNotifyHandler({
      db: t.db,
      origins: (o) => o === ORIGIN,
      sessionSecret: SECRET,
      secret: async () => undefined,
      appUrl: ORIGIN,
      now: () => NOW,
    });
  const call = (path: string, token: string) =>
    notify()(
      new Request(`https://ref.supabase.co/functions/v1/orbit-notify${path}`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: '{}',
      }),
    );

  it('refuses a non-member 402 and serves a member', async () => {
    const outsider = await signedInUser(t);
    const r = await call('/notify/status', outsider.token);
    expect(r.status).toBe(402);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe('membership_required');
    expect((await call('/notify/contact', outsider.token)).status).toBe(402);
    const member = await signedInUser(t);
    await join(member.userId);
    expect((await call('/notify/status', member.token)).status).toBe(200);
  });

  it('the sweep looks only at members', async () => {
    const outsider = await signedInUser(t);
    const member = await signedInUser(t);
    await join(member.userId);
    for (const u of [outsider, member])
      await t.db.sql`update orbit.users set onboarding = '{"completed_at":"2026-01-01T00:00:00Z"}'::jsonb
                      where id = ${u.userId}::uuid`;
    const looked = (
      await sweep({ origins: () => true, secret: async () => undefined, appUrl: ORIGIN, db: t.db }, t.db, NOW)
    ).map((r) => r.userId);
    expect(looked).toContain(member.userId);
    expect(looked).not.toContain(outsider.userId);
  });
});

describe('one campus address (every student behind it is counted alone)', () => {
  const campus = (token: string) => ({ 'x-orbit-session': token, 'x-forwarded-for': '9.9.9.9' });
  async function members() {
    const [a, b] = [await signedInUser(t), await signedInUser(t)];
    await join(a.userId);
    await join(b.userId);
    return [campus(a.token), campus(b.token)] as const;
  }

  it('orbit-claude', async () => {
    const [a, b] = await members();
    const handler = makeClaudeHandler({
      apiKey: 'sk-ant-placeholder',
      origins: (o) => o === ORIGIN,
      take: connectorsTake(),
      limits: { perMinute: 1, perDay: 100, globalPerDay: 100 },
      sessionSecret: SECRET,
      member: sqlMember(t.db),
      fetch: (async () =>
        jsonRes(200, { id: 'msg', type: 'message', content: [], usage: {} })) as unknown as typeof fetch,
    });
    const p = (headers: Record<string, string>) =>
      handler(
        new Request('https://ref.supabase.co/functions/v1/orbit-claude/v1/messages', {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers },
          body: JSON.stringify({
            model: 'claude-opus-5-5',
            max_tokens: 100,
            messages: [{ role: 'user', content: 'hi' }],
          }),
        }),
      );
    expect((await p(a)).status).toBe(200);
    expect((await p(a)).status).toBe(429);
    expect((await p(b)).status).toBe(200);
  });

  it('orbit-connectors', async () => {
    const [a, b] = await members();
    const handler = makeConnectorsHandler({
      unipileKey: 'unipile-placeholder',
      unipileBase: 'https://unipile.test',
      villageKey: undefined,
      villageBase: undefined,
      origins: (o) => o === ORIGIN,
      take: connectorsTake(),
      limits: { perMinute: 1, perDay: 100 },
      members: { sessionSecret: SECRET, member: sqlMember(t.db) },
      fetch: (async () => jsonRes(500, {})) as unknown as typeof fetch,
    });
    const call = async (headers: Record<string, string>) =>
      (
        await handler(
          new Request('https://ref.supabase.co/functions/v1/orbit-connectors/connect/start', {
            method: 'POST',
            headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers },
            body: '{}',
          }),
        )
      ).status;
    expect(await call(a)).not.toBe(429);
    expect(await call(a)).toBe(429);
    expect(await call(b)).not.toBe(429);
  });

  it('orbit-research counts members alone, and everyone else by address', async () => {
    const [a, b] = await members();
    const key = 'service-role-key-for-tests';
    const handler = makeResearchHandler({
      origins: (o) => o === ORIGIN,
      signingKey: key,
      browserKept: async () => true,
      salt: 'test',
      take: researchTake(() => NOW.getTime()),
      store: memoryStore(() => NOW.getTime()),
      cache: memorySharedCache(() => NOW.getTime()),
      members: { sessionSecret: SECRET, member: sqlMember(t.db) },
      visitorPerMinute: 1,
      now: () => NOW,
    });
    const body = JSON.stringify({ accountId: 'acc_1', token: await accountToken('acc_1', key) });
    const call = async (headers: Record<string, string>) =>
      (
        await handler(
          new Request('https://ref.supabase.co/functions/v1/orbit-research/status', {
            method: 'POST',
            headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers },
            body,
          }),
        )
      ).status;
    expect(await call(a)).toBe(200);
    expect(await call(a)).toBe(429);
    expect(await call(b)).toBe(200);
    const stranger = { 'x-forwarded-for': '9.9.9.9' };
    expect(await call(stranger)).toBe(401);
    expect(await call(stranger)).toBe(429);
  });
});
