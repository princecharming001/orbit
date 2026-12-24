import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CAPS,
  checkBudget,
  MONTHLY_TOTAL_USD,
  recordUsage,
  reserveUsage,
  USER_TOTAL_USD,
} from '../../functions/_shared/budget.ts';
import {
  base64url,
  fromBase64,
  fromBase64url,
  isUuid,
  randomToken,
  sha256Bytes,
  timingSafeEqual,
} from '../../functions/_shared/crypto.ts';
import { pgTypes, toParam, toText } from '../../functions/_shared/db.ts';
import {
  authUrl,
  exchangeCode,
  type GoogleConfig,
  GoogleError,
  googleTokenSource,
  NeedsReauth,
  pkcePair,
  refreshAccessToken,
  revokeToken,
  verifyIdToken,
} from '../../functions/_shared/google.ts';
import {
  errorResponse,
  HttpError,
  json,
  makeLogger,
  originPolicy,
  readJson,
  requestId,
} from '../../functions/_shared/http.ts';
import { clientIp, defaultOrigins } from '../../functions/_shared/origins.ts';
import { createHunter } from '../../functions/_shared/providers/hunter';
import { queueFor, sqlQueue } from '../../functions/_shared/queue.ts';
import { memoryTake, sqlTake, userBuckets } from '../../functions/_shared/ratelimit.ts';
import {
  authenticate,
  createLoginCode,
  createSession,
  redeemLoginCode,
  refreshSession,
  revokeSession,
  sessionKey,
  sessionSecretUsable,
  signAccess,
  verifyAccess,
} from '../../functions/_shared/session.ts';
import { forgetSwitches, providersOff } from '../../functions/_shared/switches.ts';
import { sqlVault } from '../../functions/_shared/vault.ts';
import { CLIENT_ID, type FakeGoogle, fakeGoogle, jsonRes, recordingFetch } from '../helpers/google.ts';
import { freshDb, makeUser, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
let g: FakeGoogle;
beforeAll(async () => {
  t = await freshDb();
  g = await fakeGoogle();
});
afterAll(async () => {
  await t.pg.close();
});

const SECRET = 'c2Vzc2lvbi1zZWNyZXQtcGxhY2Vob2xkZXItMzItYnl0ZXMhIQ==';

describe('crypto', () => {
  it('round-trips base64url and makes 43-character tokens', () => {
    const bytes = new Uint8Array([0, 255, 62, 63, 1]);
    expect(fromBase64url(base64url(bytes))).toEqual(bytes);
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(randomToken());
    expect(fromBase64('***')).toBeUndefined();
    expect(fromBase64(SECRET)!.length).toBeGreaterThanOrEqual(32);
  });

  it('compares secrets', async () => {
    expect(await timingSafeEqual('abc', 'abc')).toBe(true);
    expect(await timingSafeEqual('abc', 'abd')).toBe(false);
    expect(await timingSafeEqual('abc', 'abcd')).toBe(false);
    expect(await timingSafeEqual(null, 'abc')).toBe(false);
    expect(await timingSafeEqual('', '')).toBe(false);
  });

  it('recognizes uuids', () => {
    expect(isUuid(crypto.randomUUID())).toBe(true);
    expect(isUuid('x')).toBe(false);
    expect(isUuid(5)).toBe(false);
  });
});

describe('db helpers', () => {
  it('turns template strings into numbered parameters', () => {
    const tpl = (s: TemplateStringsArray, ..._v: unknown[]) => toText(s);
    expect(tpl`select ${1}, ${2}::int`).toBe('select $1, $2::int');
  });

  it('serializes arrays, objects and dates the same way for both adapters', () => {
    expect(toParam(['a', 'b "c"', null, 'd\\e'])).toBe('{"a","b \\"c\\"",NULL,"d\\\\e"}');
    expect(toParam({ a: 1 })).toBe('{"a":1}');
    expect(toParam(new Date('2026-01-01T00:00:00Z'))).toBe('2026-01-01T00:00:00.000Z');
    expect(toParam(undefined)).toBeNull();
    expect(toParam(5)).toBe(5);
  });

  it('sends JSON text to Postgres once, not encoded a second time', () => {
    const text = toParam({ kind: 'score.user', userId: 'u' });
    expect(pgTypes.json.serialize(text)).toBe('{"kind":"score.user","userId":"u"}');
    expect(pgTypes.json.serialize({ a: 1 })).toBe('{"a":1}');
    expect(pgTypes.json.from).toEqual([114, 3802]);
  });

  it('round-trips awkward text arrays through Postgres', async () => {
    const values = ['plain', 'with "quotes"', 'back\\slash', 'comma,brace{}', ''];
    const [r] = await t.db.sql<{ a: string[] }>`select ${values}::text[] as a`;
    expect(r!.a).toEqual(values);
  });

  it('rolls a transaction back on error, and a nested one to its savepoint', async () => {
    const u = await makeUser(t.db);
    await expect(
      t.db.begin(async (tx) => {
        await tx.sql`update orbit.users set school = 'MIT' where id = ${u}::uuid`;
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await t.db.begin(async (tx) => {
      await tx.sql`update orbit.users set degree = 'BS' where id = ${u}::uuid`;
      await tx
        .begin(async (inner) => {
          await inner.sql`update orbit.users set school = 'Stanford' where id = ${u}::uuid`;
          throw new Error('inner');
        })
        .catch(() => undefined);
    });
    const [row] = await t.db.sql<{ school: string | null; degree: string }>`
      select school, degree from orbit.users where id = ${u}::uuid`;
    expect(row).toEqual({ school: null, degree: 'BS' });
  });
});

describe('http', () => {
  it('allows Orbit origins plus the configured app', () => {
    const p = originPolicy('https://orbit.example.com/app');
    expect(p('https://princecharming001.github.io')).toBe(true);
    expect(p('http://localhost:5173')).toBe(true);
    expect(p('https://orbit.example.com')).toBe(true);
    expect(p('https://evil.example.com')).toBe(false);
    expect(defaultOrigins('https://princecharming001.github.io')).toBe(true);
    expect(defaultOrigins('https://tryorbit.today')).toBe(true);
    expect(defaultOrigins('https://www.tryorbit.today')).toBe(true);
    expect(defaultOrigins('https://tryorbit.today.evil.com')).toBe(false);
  });

  it('maps errors to JSON without leaking internals', async () => {
    const e = errorResponse(new HttpError(429, 'rate_limited', 'slow down', { 'retry-after': '30' }));
    expect(e.status).toBe(429);
    expect(e.headers.get('retry-after')).toBe('30');
    expect(await e.json()).toEqual({ error: { code: 'rate_limited', message: 'slow down' } });
    const boom = errorResponse(new Error('password=hunter2'));
    expect(boom.status).toBe(500);
    expect(await boom.text()).not.toContain('hunter2');
    expect(json(200, { a: 1 }).headers.get('cache-control')).toBe('no-store');
  });

  it('reads JSON bodies strictly', async () => {
    const r = (body: string) => new Request('https://x', { method: 'POST', body });
    expect(await readJson(r('{"a":1}'))).toEqual({ a: 1 });
    await expect(readJson(r('[1]'))).rejects.toThrow(HttpError);
    await expect(readJson(r('nope'))).rejects.toThrow(HttpError);
    await expect(readJson(r(''))).rejects.toThrow(HttpError);
    expect(await readJson(r(''), { optional: true })).toEqual({});
    await expect(readJson(r('{"a":"xxxxxxxx"}'), { maxBytes: 5 })).rejects.toMatchObject({ status: 413 });
  });

  it('keeps a sane request id and makes one otherwise', () => {
    expect(requestId(new Request('https://x', { headers: { 'x-request-id': 'abc-12345' } }))).toBe(
      'abc-12345',
    );
    expect(requestId(new Request('https://x', { headers: { 'x-request-id': 'bad id<>' } }))).toMatch(
      /^[0-9a-f-]{36}$/,
    );
    // the platform's own header wins over x-forwarded-for, whose first entry the caller can write
    expect(
      clientIp(
        new Request('https://x', {
          headers: { 'x-forwarded-for': '6.6.6.6, 5.6.7.8', 'cf-connecting-ip': '1.2.3.4' },
        }),
      ),
    ).toBe('1.2.3.4');
    expect(clientIp(new Request('https://x', { headers: { 'x-forwarded-for': '6.6.6.6, 5.6.7.8' } }))).toBe(
      '5.6.7.8',
    );
  });

  it('logs one JSON line per call with the user id hashed', async () => {
    const lines: string[] = [];
    const log = makeLogger(
      'salt',
      (l) => lines.push(l),
      () => new Date('2026-10-14T00:00:00Z'),
    );
    const userId = crypto.randomUUID();
    await log.log({
      fn: 'orbit-api',
      route: '/sync/pull',
      status: 200,
      duration_ms: 12,
      userId,
      request_id: 'r1',
    });
    const line = JSON.parse(lines[0]!);
    expect(line).toMatchObject({
      ts: '2026-10-14T00:00:00.000Z',
      fn: 'orbit-api',
      route: '/sync/pull',
      status: 200,
    });
    expect(line.user_id_hash).toMatch(/^[0-9a-f]{16}$/);
    expect(lines[0]).not.toContain(userId);
  });
});

describe('rate limits', () => {
  it('counts in memory and in the shared SQL store', async () => {
    // the real clock: the SQL store drops counters whose window has passed, so a fixed date stops counting
    const now = new Date();
    const bs = userBuckets('test', `u${Math.random()}`, now, { perMinute: 2, perDay: 10 });
    for (const take of [memoryTake(() => now.getTime()), sqlTake(t.db)]) {
      expect((await take(bs)).allowed).toBe(true);
      expect((await take(bs)).allowed).toBe(true);
      const third = await take(bs);
      expect(third.allowed).toBe(false);
      expect(third.over).toContain(':min:');
    }
  });
});

describe('sessions', () => {
  const cfg = { secret: SECRET };

  it('signs and verifies HS256 access tokens with aud orbit and a one-hour life', async () => {
    const claims = { userId: crypto.randomUUID(), sessionId: crypto.randomUUID() };
    const { token, expiresAt } = await signAccess(cfg, claims);
    const [header, payload] = token
      .split('.')
      .slice(0, 2)
      .map((p) => JSON.parse(new TextDecoder().decode(fromBase64url(p))));
    expect(header).toMatchObject({ alg: 'HS256' });
    expect(payload).toMatchObject({ sub: claims.userId, sid: claims.sessionId, aud: 'orbit' });
    expect(payload.exp - payload.iat).toBe(3600);
    expect(Date.parse(expiresAt)).toBe(payload.exp * 1000);
    expect(await verifyAccess(cfg, token)).toEqual(claims);
    await expect(verifyAccess({ secret: `${SECRET}x` }, token)).rejects.toMatchObject({ status: 401 });
    await expect(
      verifyAccess({ ...cfg, now: () => new Date(Date.now() + 3601_000) }, token),
    ).rejects.toMatchObject({
      status: 401,
    });
    const [h, p, sig] = token.split('.') as [string, string, string];
    const flipped = sig[10] === 'A' ? 'B' : 'A';
    const tampered = `${h}.${p}.${sig.slice(0, 10)}${flipped}${sig.slice(11)}`;
    await expect(verifyAccess(cfg, tampered)).rejects.toMatchObject({ status: 401 });
  });

  it('uses the decoded bytes of a base64 secret and refuses short secrets', () => {
    expect(sessionKey(SECRET).length).toBeGreaterThanOrEqual(32);
    expect(sessionSecretUsable('short')).toBe(false);
    expect(sessionSecretUsable(SECRET)).toBe(true);
  });

  it('stores only the hash of the refresh token, rotates it, and revokes it', async () => {
    const u = await makeUser(t.db);
    const s = await createSession(t.db, cfg, u, 'test-agent');
    const stored = await t.db.sql<{
      refresh_hash: string;
    }>`select refresh_hash from orbit.sessions where id = ${s.sessionId}::uuid`;
    expect(stored[0]!.refresh_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored[0]!.refresh_hash).not.toBe(s.refreshToken);
    const r = await refreshSession(t.db, cfg, s.refreshToken);
    expect(r?.sessionId).toBe(s.sessionId);
    expect(r?.refreshToken).not.toBe(s.refreshToken);
    expect(await authenticate(t.db, cfg, `Bearer ${r!.accessToken}`)).toMatchObject({ userId: u });
    expect(await revokeSession(t.db, r!.refreshToken)).toBe(true);
    await expect(authenticate(t.db, cfg, `Bearer ${r!.accessToken}`)).rejects.toMatchObject({ status: 401 });
    await expect(authenticate(t.db, cfg, null)).rejects.toMatchObject({ status: 401 });
  });

  it('a refresh whose answer was lost, or a second tab, gets the same new token instead of ending the session', async () => {
    const u = await makeUser(t.db);
    const s = await createSession(t.db, cfg, u);
    const a = await refreshSession(t.db, cfg, s.refreshToken);
    const again = await refreshSession(t.db, cfg, s.refreshToken);
    expect(again?.refreshToken).toBe(a!.refreshToken);
    // the chain goes on from the new token, and then the first one is spent
    const b = await refreshSession(t.db, cfg, a!.refreshToken);
    expect(b?.refreshToken).not.toBe(a!.refreshToken);
    expect(await refreshSession(t.db, cfg, s.refreshToken)).toBeNull();
    expect((await refreshSession(t.db, cfg, a!.refreshToken))?.refreshToken).toBe(b!.refreshToken);
  });

  it('a replaced token is only good for three days, and never after sign-out', async () => {
    const u = await makeUser(t.db);
    const s = await createSession(t.db, cfg, u);
    const a = await refreshSession(t.db, cfg, s.refreshToken);
    const late = { ...cfg, now: () => new Date(Date.now() + 4 * 86_400_000) };
    expect(await refreshSession(t.db, late, s.refreshToken)).toBeNull();
    expect(await refreshSession(t.db, late, a!.refreshToken)).not.toBeNull();
    const s2 = await createSession(t.db, cfg, u);
    await refreshSession(t.db, cfg, s2.refreshToken);
    expect(await revokeSession(t.db, s2.refreshToken)).toBe(true);
    expect(await refreshSession(t.db, cfg, s2.refreshToken)).toBeNull();
  });

  it('expires refresh tokens after 30 days', async () => {
    const u = await makeUser(t.db);
    const s = await createSession(t.db, cfg, u);
    const later = { ...cfg, now: () => new Date(Date.now() + 31 * 86_400_000) };
    expect(await refreshSession(t.db, later, s.refreshToken)).toBeNull();
  });

  it('login codes work once, within two minutes', async () => {
    const u = await makeUser(t.db);
    const now = new Date();
    const code = await createLoginCode(t.db, u, now);
    expect(await redeemLoginCode(t.db, code, now)).toBe(u);
    expect(await redeemLoginCode(t.db, code, now)).toBeNull();
    const late = await createLoginCode(t.db, u, now);
    expect(await redeemLoginCode(t.db, late, new Date(now.getTime() + 121_000))).toBeNull();
  });
});

describe('google', () => {
  const cfg = (over: Partial<GoogleConfig> = {}): GoogleConfig => ({
    clientId: CLIENT_ID,
    clientSecret: 'secret-placeholder',
    redirectUri: 'https://ref.supabase.co/functions/v1/orbit-api/auth/google/callback',
    jwks: g.jwks,
    ...over,
  });

  it('makes an S256 PKCE pair and the consent URL', async () => {
    const { verifier, challenge } = await pkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(base64url(await sha256Bytes(verifier)));
    const u = new URL(
      authUrl(cfg(), { state: 's', challenge, scopes: ['openid', 'email'], loginHint: 'a@b.c' }),
    );
    expect(u.searchParams.get('scope')).toBe('openid email');
    expect(u.searchParams.get('login_hint')).toBe('a@b.c');
    expect(u.searchParams.get('code_challenge')).toBe(challenge);
  });

  it('exchanges a code and maps Google errors', async () => {
    const ok = recordingFetch(() =>
      jsonRes(200, { access_token: 'a', expires_in: 3600, refresh_token: 'r' }),
    );
    const t1 = await exchangeCode(cfg({ fetch: ok.fetch }), 'code1', 'verifier1');
    expect(t1.refresh_token).toBe('r');
    const form = new URLSearchParams(ok.calls[0]!.body);
    expect(Object.fromEntries(form)).toMatchObject({
      grant_type: 'authorization_code',
      code: 'code1',
      code_verifier: 'verifier1',
      client_id: CLIENT_ID,
    });
    const bad = recordingFetch(() => jsonRes(400, { error: 'invalid_grant' }));
    await expect(exchangeCode(cfg({ fetch: bad.fetch }), 'c', 'v')).rejects.toBeInstanceOf(GoogleError);
  });

  it('verifies id_tokens: signature, audience, issuer and expiry', async () => {
    const claims = await verifyIdToken(cfg(), await g.idToken({ sub: '123' }));
    expect(claims).toMatchObject({
      sub: '123',
      email: 'maya@example.com',
      emailVerified: true,
      givenName: 'Maya',
    });
    await expect(verifyIdToken(cfg(), await g.idToken({}, { aud: 'other' }))).rejects.toThrow();
    await expect(
      verifyIdToken(cfg(), await g.idToken({}, { iss: 'https://evil.example.com' })),
    ).rejects.toThrow();
    await expect(verifyIdToken(cfg(), await g.idToken({}, { expSec: -60 }))).rejects.toThrow();
    const other = await fakeGoogle();
    await expect(verifyIdToken(cfg(), await other.idToken())).rejects.toThrow();
  });

  it('turns invalid_grant into NeedsReauth', async () => {
    const f = recordingFetch(() => jsonRes(400, { error: 'invalid_grant' }));
    await expect(refreshAccessToken(cfg({ fetch: f.fetch }), 'r')).rejects.toBeInstanceOf(NeedsReauth);
  });

  it('mints access tokens from the Vault refresh token, caches them, and marks the account on invalid_grant', async () => {
    const u = await makeUser(t.db);
    const vault = sqlVault(t.db);
    const sid = await vault.put(`google_refresh:${u}`, 'refresh-placeholder');
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, token_secret_id)
      values (${u}::uuid, 'google', ${sid}::uuid)`;
    let clock = Date.now();
    let answer = jsonRes(200, { access_token: 'at-1', expires_in: 3600 });
    const f = recordingFetch(() => answer.clone());
    const src = googleTokenSource(cfg({ fetch: f.fetch, now: () => new Date(clock) }), { db: t.db, vault });
    expect(await src.accessToken(u)).toBe('at-1');
    expect(await src.accessToken(u)).toBe('at-1');
    expect(f.calls).toHaveLength(1);
    expect(new URLSearchParams(f.calls[0]!.body).get('refresh_token')).toBe('refresh-placeholder');
    clock += 56 * 60_000; // past lifetime minus 5 minutes
    answer = jsonRes(400, { error: 'invalid_grant' });
    await expect(src.accessToken(u)).rejects.toBeInstanceOf(NeedsReauth);
    const [row] = await t.db.sql<{ status: string }>`
      select status from orbit.integration_accounts where user_id = ${u}::uuid`;
    expect(row!.status).toBe('needs_reauth');
    await expect(src.accessToken(u)).rejects.toBeInstanceOf(NeedsReauth);
    expect(f.calls).toHaveLength(2);
  });

  it('revokes tokens', async () => {
    const f = recordingFetch(() => new Response(null, { status: 200 }));
    expect(await revokeToken({ fetch: f.fetch }, 'tok')).toBe(true);
    expect(f.calls[0]).toMatchObject({ url: 'https://oauth2.googleapis.com/revoke', method: 'POST' });
  });
});

describe('queue', () => {
  it('routes kinds to queues and runs the pgmq calls', async () => {
    expect(queueFor('send.draft')).toBe('orbit_send');
    expect(queueFor('sync.gmail.backfill')).toBe('orbit_import');
    expect(queueFor('sync.gmail.incremental')).toBe('orbit_sync');
    expect(() => queueFor('mystery')).toThrow();
    const q = sqlQueue(t.db);
    const id = await q.enqueue({ kind: 'noop', userId: null, payload: {}, dedupeKey: 'queue-test' });
    expect(id).toBeGreaterThan(0);
    expect(await q.enqueue({ kind: 'noop', userId: null, payload: {}, dedupeKey: 'queue-test' })).toBeNull();
    const [m] = await q.read('orbit_enrich', 30, 10);
    expect(m).toMatchObject({ msgId: id, readCt: 1, message: { kind: 'noop', dedupeKey: 'queue-test' } });
    expect(await q.read('orbit_enrich', 30, 10)).toHaveLength(0);
    await q.setVt('orbit_enrich', id!, 0);
    expect(await q.read('orbit_enrich', 30, 10)).toHaveLength(1);
    await q.archive('orbit_enrich', id!);
    expect(await t.db.sql`select 1 from pgmq.a_orbit_enrich where msg_id = ${id}::bigint`).toHaveLength(1);
    const id2 = (await q.enqueue({ kind: 'noop', userId: null, payload: {} }, { delaySec: 0 }))!;
    await q.delete('orbit_enrich', id2);
    expect(await t.db.sql`select 1 from pgmq.q_orbit_enrich`).toHaveLength(0);
  });
});

describe('budget (§13.5)', () => {
  it('plan 43: leaves X out of the month and total caps, since X has limits of its own', async () => {
    const u = await makeUser(t.db);
    const now = new Date();
    await recordUsage(t.db, { userId: u, provider: 'x', operation: 'list_read', units: 3000, costUsd: 30 });
    expect(await checkBudget(t.db, u, { provider: 'exa', costUsd: 0.01 }, now)).toEqual({ ok: true });
    await recordUsage(t.db, { userId: u, provider: 'exa', operation: 'search', units: 1, costUsd: 24.99 });
    expect(await checkBudget(t.db, u, { provider: 'village', costUsd: 0.02 }, now)).toMatchObject({
      ok: false,
      cap: 'monthly_total_usd',
    });
  });

  it('stops Claude at $1.50 a day and resets at midnight UTC', async () => {
    const u = await makeUser(t.db);
    const now = new Date();
    expect(await checkBudget(t.db, u, { provider: 'anthropic' }, now)).toEqual({ ok: true });
    await recordUsage(t.db, {
      userId: u,
      provider: 'anthropic',
      operation: 'compose',
      units: 1,
      costUsd: 1.5,
    });
    const v = await checkBudget(t.db, u, { provider: 'anthropic' }, now);
    expect(v).toMatchObject({ ok: false, reason: 'budget_exceeded', cap: 'claude_daily_usd', limit: 1.5 });
    if (!v.ok) expect(new Date(v.resetsAt).getUTCHours()).toBe(0);
    // other providers are unaffected
    expect(await checkBudget(t.db, u, { provider: 'exa', costUsd: 0.01 }, now)).toEqual({ ok: true });
  });

  it('counts credits and views per operation', async () => {
    const u = await makeUser(t.db);
    await recordUsage(t.db, {
      userId: u,
      provider: 'unipile',
      operation: 'profile_view',
      units: 40,
      costUsd: 0,
    });
    expect(
      await checkBudget(t.db, u, { provider: 'unipile', operation: 'profile_view', units: 1 }),
    ).toMatchObject({
      ok: false,
      cap: 'unipile_profile_views_daily',
    });
    expect(await checkBudget(t.db, u, { provider: 'unipile', operation: 'search', units: 1 })).toEqual({
      ok: true,
    });
    await recordUsage(t.db, { userId: u, provider: 'village', operation: 'paths', units: 46, costUsd: 0.92 });
    expect(await checkBudget(t.db, u, { provider: 'village', units: 5 })).toMatchObject({
      cap: 'village_daily_credits',
    });
    expect(await checkBudget(t.db, u, { provider: 'village', units: 4 })).toEqual({ ok: true });
    expect(CAPS.map((c) => c.id)).toContain('apollo_match_daily_credits');
  });

  it('caps a user at $100 in total, counting what the chat spent through orbit-claude', async () => {
    // a stop against a runaway account, well above the month cap a normal student never reaches
    expect(USER_TOTAL_USD).toBe(100);
    expect(MONTHLY_TOTAL_USD).toBeLessThan(USER_TOTAL_USD);
    const u = await makeUser(t.db);
    // last year's server spend still counts: the cap does not reset
    await t.db.sql`insert into orbit.usage_ledger (user_id, provider, operation, units, cost_usd, created_at)
      values (${u}::uuid, 'exa', 'search', 1, 60::numeric, now() - interval '400 days')`;
    expect(await checkBudget(t.db, u, { provider: 'anthropic', costUsd: 0.5 })).toEqual({ ok: true });
    await t.db.sql`select public.orbit_spend_add(${`user:${u}`}, 39.9::numeric)`;
    expect(await checkBudget(t.db, u, { provider: 'anthropic', costUsd: 0.05 })).toEqual({ ok: true });
    expect(await checkBudget(t.db, u, { provider: 'anthropic', costUsd: 0.5 })).toMatchObject({
      ok: false,
      cap: 'user_total_usd',
      limit: 100,
    });
    // the chat's proxy sees the same total
    const [row] = await t.db.sql<{
      total: string;
    }>`select public.orbit_spend_total(${`user:${u}`})::text as total`;
    expect(Number(row!.total)).toBeCloseTo(99.9, 5);
    const [other] = await t.db.sql<{
      total: string;
    }>`select public.orbit_spend_total('client:abcdefghijklmnop')::text as total`;
    expect(Number(other!.total)).toBe(0);
  });
});

describe('cost guards (plan 34)', () => {
  it('A4: Hunter stops at 40 credits a month for everyone together; attempts are kept and do not count', async () => {
    const now = new Date();
    const a = await makeUser(t.db);
    const b = await makeUser(t.db);
    // 39 credits across two students this month, over several days' worth of rows (the per-day cap is per user)
    await t.db.sql`insert into orbit.usage_ledger (user_id, provider, operation, units, cost_usd, created_at)
      select ${a}::uuid, 'hunter', 'find', 1, 0, ${now.toISOString()}::timestamptz - make_interval(secs => g)
        from generate_series(1, 9) g`;
    await t.db.sql`insert into orbit.usage_ledger (user_id, provider, operation, units, cost_usd, created_at)
      select null, 'hunter', 'find', 1, 0, date_trunc('month', ${now.toISOString()}::timestamptz) + interval '1 minute'
        from generate_series(1, 30) g`;
    // a miss is a row with 0 credits: visible, not counted
    await recordUsage(t.db, {
      userId: b,
      provider: 'hunter',
      operation: 'find:attempt',
      units: 0,
      costUsd: 0,
    });
    expect(await checkBudget(t.db, b, { provider: 'hunter', operation: 'find', units: 1 }, now)).toEqual({
      ok: true,
    });
    const first = await reserveUsage(
      t.db,
      { userId: b, provider: 'hunter', operation: 'find', units: 1, costUsd: 0 },
      now,
    );
    expect(first.ok).toBe(true);
    // the reserved credit already counts: the 41st is refused before any call
    const v = await checkBudget(t.db, b, { provider: 'hunter', operation: 'find', units: 1 }, now);
    expect(v).toMatchObject({ ok: false, cap: 'hunter_monthly_credits_global', limit: 40 });
    if (!v.ok) expect(new Date(v.resetsAt).getUTCDate()).toBe(1);
    // the call missed: settled to an attempt, and the credit is free again
    if (first.ok) await first.settle({ units: 0, operation: 'find:attempt' });
    expect(await checkBudget(t.db, b, { provider: 'hunter', operation: 'find', units: 1 }, now)).toEqual({
      ok: true,
    });
    const [n] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.usage_ledger where provider = 'hunter' and operation = 'find:attempt'`;
    expect(n!.n).toBe(2);
    await t.db.sql`delete from orbit.usage_ledger where provider = 'hunter'`;
  });

  it('A3: the chat spend today counts toward the combined day cap, not the server-only one', async () => {
    const u = await makeUser(t.db);
    const now = new Date();
    await t.db
      .sql`select public.orbit_spend_add(${`user:${u}:${now.toISOString().slice(0, 10)}`}, 4.4::numeric)`;
    // a heavy chat day leaves server drafting open until chat and server together pass $4.50
    expect(await checkBudget(t.db, u, { provider: 'anthropic', costUsd: 0.05 }, now)).toEqual({ ok: true });
    expect(await checkBudget(t.db, u, { provider: 'anthropic', costUsd: 0.2 }, now)).toMatchObject({
      ok: false,
      cap: 'claude_total_daily_usd',
    });
    // yesterday's chat does not count today
    const tomorrow = new Date(now.getTime() + 86_400_000);
    expect(await checkBudget(t.db, u, { provider: 'anthropic', costUsd: 0.2 }, tomorrow)).toEqual({
      ok: true,
    });
  });

  it('the monthly Claude allowance: chat and server together reach $10, the owner has none', async () => {
    const u = await makeUser(t.db);
    const owner = await makeUser(t.db);
    const now = new Date();
    const month = now.toISOString().slice(0, 7);
    // $8.60 of chat this month (spread over days, so no day cap trips) and $1 of server Claude work today
    await t.db.sql`select public.orbit_spend_add(${`user:${u}:m:${month}`}, 8.6::numeric)`;
    await recordUsage(t.db, { userId: u, provider: 'anthropic', operation: 'compose', units: 1, costUsd: 1 });
    // the proxy reads one total for the month: its chat plus the server's Claude spend
    const [tot] = await t.db.sql<{ usd: string }>`
      select public.orbit_spend_total(${`user:${u}:m:${month}`})::text as usd`;
    expect(Number(tot!.usd)).toBeCloseTo(9.6, 5);
    // other providers and other months do not count toward it
    await recordUsage(t.db, { userId: u, provider: 'hunter', operation: 'find', units: 1, costUsd: 0.5 });
    const [same] = await t.db.sql<{ usd: string }>`
      select public.orbit_spend_total(${`user:${u}:m:${month}`})::text as usd`;
    expect(Number(same!.usd)).toBeCloseTo(9.6, 5);
    const [other] = await t.db.sql<{
      usd: string;
    }>`select public.orbit_spend_total(${`user:${u}:m:1999-01`})::text as usd`;
    expect(Number(other!.usd)).toBe(0);
    // the server's next Claude call stays under $10 only while it is small
    expect(await checkBudget(t.db, u, { provider: 'anthropic', costUsd: 0.3 }, now)).toEqual({ ok: true });
    const v = await checkBudget(t.db, u, { provider: 'anthropic', costUsd: 0.5 }, now);
    expect(v).toMatchObject({ ok: false, cap: 'claude_monthly_usd', limit: 10 });
    if (!v.ok) expect(new Date(v.resetsAt).getUTCDate()).toBe(1);
    // the owner, named in the secrets table, is never held to it
    await t.db.sql`select public.orbit_spend_add(${`user:${owner}:m:${month}`}, 40::numeric)`;
    expect(await checkBudget(t.db, owner, { provider: 'anthropic', costUsd: 0.1 }, now)).toMatchObject({
      ok: false,
      cap: 'claude_monthly_usd',
    });
    await t.db.sql`
      insert into orbit_private.secrets (name, value) values ('ORBIT_OWNER_ID', ${owner})
      on conflict (name) do update set value = excluded.value`;
    expect(await checkBudget(t.db, owner, { provider: 'anthropic', costUsd: 0.1 }, now)).toEqual({
      ok: true,
    });
    await t.db.sql`delete from orbit_private.secrets where name = 'ORBIT_OWNER_ID'`;
  });

  it('A5: a switched-off provider answers budget_exceeded and never calls out', async () => {
    forgetSwitches(t.db);
    expect([...(await providersOff(t.db))]).toEqual([]);
    await t.db.sql`update orbit_private.provider_switches set enabled = false where provider = 'hunter'`;
    // cached for 5 minutes: the flip shows once the cache is past its time
    expect((await providersOff(t.db)).has('hunter')).toBe(false);
    forgetSwitches(t.db);
    expect((await providersOff(t.db)).has('hunter')).toBe(true);
    const [one] = await t.db.sql<{ on: boolean }>`select public.orbit_provider_enabled('hunter') as on`;
    expect(one!.on).toBe(false);
    const [none] = await t.db.sql<{ on: boolean }>`select public.orbit_provider_enabled('nobody') as on`;
    expect(none!.on).toBe(true);
    let calls = 0;
    const hunter = createHunter({
      fetch: async () => {
        calls++;
        return new Response('{}');
      },
      apiKey: 'k',
      gate: async () => !(await providersOff(t.db)).has('hunter'),
    });
    const r = await hunter.verifyEmail('a@b.com');
    expect(r).toMatchObject({ ok: false, kind: 'budget_exceeded', reason: 'off' });
    expect(calls).toBe(0);
    await t.db.sql`update orbit_private.provider_switches set enabled = true where provider = 'hunter'`;
    forgetSwitches(t.db);
  });
});
