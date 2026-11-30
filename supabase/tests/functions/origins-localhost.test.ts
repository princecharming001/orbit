/**
 * Localhost in production (launch audit, P2): http://localhost and http://127.0.0.1 are one of Orbit's origins, and
 * a place a sign-in may return to, only while ORBIT_ALLOW_LOCALHOST=1. The test harness sets it (vitest.config.ts);
 * production does not. These tests take it away to check what production does, then put it back.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { originPolicy } from '../../functions/_shared/http.ts';
import {
  ALLOW_LOCALHOST_ENV,
  defaultOrigins,
  isLocalOrigin,
  localhostAllowed,
} from '../../functions/_shared/origins.ts';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import { safeRedirect } from '../../functions/orbit-api/auth.ts';
import { makeHandler as makeClaudeProxy } from '../../functions/orbit-claude/proxy.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

const BASE = 'https://ref.supabase.co/functions/v1/orbit-api';
const APP = 'https://tryorbit.today';
const SECRET = 'c2Vzc2lvbi1zZWNyZXQtcGxhY2Vob2xkZXItMzItYnl0ZXMhIQ==';
const LOCAL = ['http://localhost:5173', 'http://localhost', 'http://127.0.0.1:4173'];

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});
const harnessValue = process.env[ALLOW_LOCALHOST_ENV];
afterEach(() => {
  if (harnessValue === undefined) delete process.env[ALLOW_LOCALHOST_ENV];
  else process.env[ALLOW_LOCALHOST_ENV] = harnessValue;
});
const set = (value: string | undefined) => {
  if (value === undefined) delete process.env[ALLOW_LOCALHOST_ENV];
  else process.env[ALLOW_LOCALHOST_ENV] = value;
};

describe('ORBIT_ALLOW_LOCALHOST', () => {
  it('is named ORBIT_ALLOW_LOCALHOST, is on in the test harness, and is on only for exactly 1', () => {
    expect(ALLOW_LOCALHOST_ENV).toBe('ORBIT_ALLOW_LOCALHOST');
    expect(harnessValue).toBe('1');
    expect(localhostAllowed()).toBe(true);
    for (const off of [undefined, '', '0', 'true', 'yes', ' 1', '11']) {
      set(off);
      expect(localhostAllowed(), String(off)).toBe(false);
    }
    set('1');
    expect(localhostAllowed()).toBe(true);
  });

  it('without it (production) localhost is not one of Orbit’s origins; with it, it is', () => {
    const policy = originPolicy('https://orbit.example.com/app');
    set(undefined);
    for (const o of LOCAL) {
      expect(isLocalOrigin(o), o).toBe(true);
      expect(defaultOrigins(o), o).toBe(false);
      expect(policy(o), o).toBe(false);
    }
    // the published origins and the configured app are untouched by the setting
    for (const o of [
      'https://tryorbit.today',
      'https://www.tryorbit.today',
      'https://princecharming001.github.io',
    ])
      expect(defaultOrigins(o), o).toBe(true);
    expect(policy('https://orbit.example.com')).toBe(true);
    set('1');
    for (const o of LOCAL) expect(defaultOrigins(o), o).toBe(true);
    // never anything that only looks local
    for (const o of [
      'https://localhost:5173',
      'http://localhost.evil.com',
      'http://127.0.0.1.evil.com',
      'http://10.0.0.1',
    ])
      expect(defaultOrigins(o), o).toBe(false);
  });

  it('without it a sign-in cannot return to localhost; with it, it can', async () => {
    set(undefined);
    expect(safeRedirect('http://localhost:5173/', APP)).toBeUndefined();
    expect(safeRedirect('http://127.0.0.1:5173/', APP)).toBeUndefined();
    expect(safeRedirect(`${APP}/chat`, APP)).toBe(`${APP}/chat`);
    const handler = makeApiHandler({
      env: {
        googleClientId: 'client-id-placeholder.apps.googleusercontent.com',
        googleClientSecret: 'client-secret-placeholder',
        googleRedirectUri: `${BASE}/auth/google/callback`,
        sessionSecret: SECRET,
        appUrl: APP,
      },
      db: t.db,
      take: memoryTake(),
    });
    const start = (redirect: string) =>
      handler(new Request(`${BASE}/auth/google/start?redirect=${encodeURIComponent(redirect)}`));
    // production: the sign-in is not started for a local page, and comes back to the app with the reason
    const refused = await start('http://localhost:5173');
    expect(refused.status).toBe(302);
    expect(refused.headers.get('location')).toBe(`${APP}/auth/done#error=bad_redirect`);
    expect(
      await t.db.sql`select 1 from orbit.oauth_states where redirect_to like 'http://localhost%'`,
    ).toHaveLength(0);

    set('1');
    expect(safeRedirect('http://localhost:5173/', APP)).toBe('http://localhost:5173');
    const ok = await start('http://localhost:5173');
    expect(new URL(ok.headers.get('location')!).hostname).toBe('accounts.google.com');
  });

  it('without it the API and the Claude proxy answer a local page as any other site: no CORS, 403', async () => {
    const api = makeApiHandler({ env: { sessionSecret: SECRET, appUrl: APP }, db: t.db, take: memoryTake() });
    const proxy = makeClaudeProxy({
      apiKey: 'server-key-placeholder',
      origins: defaultOrigins,
      take: async () => ({ allowed: true }),
      fetch: (async () => new Response('{}', { status: 200 })) as typeof fetch,
    });
    const preflight = (h: (r: Request) => Promise<Response>, url: string, origin: string) =>
      h(new Request(url, { method: 'OPTIONS', headers: { origin } }));

    set(undefined);
    const a = await preflight(api, `${BASE}/sync/pull`, 'http://localhost:5173');
    expect(a.status).toBe(403);
    expect(a.headers.get('access-control-allow-origin')).toBeNull();
    const c = await preflight(
      proxy,
      'https://ref.supabase.co/functions/v1/orbit-claude/v1/messages',
      'http://localhost:5173',
    );
    expect(c.status).toBe(403);
    expect(c.headers.get('access-control-allow-origin')).toBeNull();
    const post = await api(
      new Request(`${BASE}/client-error`, {
        method: 'POST',
        headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
        body: '{"name":"Error","message":"x"}',
      }),
    );
    expect(post.status).toBe(403);
    // the real site is unaffected
    expect((await preflight(api, `${BASE}/sync/pull`, APP)).status).toBe(204);

    set('1');
    const dev = await preflight(api, `${BASE}/sync/pull`, 'http://localhost:5173');
    expect(dev.status).toBe(204);
    expect(dev.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(
      (
        await preflight(
          proxy,
          'https://ref.supabase.co/functions/v1/orbit-claude/v1/messages',
          'http://localhost:5173',
        )
      ).status,
    ).toBe(204);
  });
});
