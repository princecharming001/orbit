/** Connecting an assistant to Orbit, end to end over HTTP, and what each token may do. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decideRequest, disconnectApp, listApps } from '../../../supabase/functions/_shared/connect/apps.ts';
import { forgetConnectSwitches } from '../../../supabase/functions/_shared/connect/switches.ts';
import { signedInUser } from '../../../supabase/tests/helpers/agents.ts';
import { freshDb, type TestDb } from '../../../supabase/tests/helpers/pglite.ts';
import { callerOf } from '../src/auth.ts';
import { runTool } from '../src/tool.ts';
import { TOOLS } from '../src/tools/index.ts';
import { assistant, Browser, begin, connect, finish, type Running, start, token } from './helpers.ts';

let t: TestDb;
let r: Running;
beforeAll(async () => {
  t = await freshDb();
  r = await start(t);
});
afterAll(async () => {
  await r.stop();
  await t.pg.close();
});

const mcp = (authorization?: string) =>
  fetch(`${r.deps.url}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });

describe('before signing in', () => {
  it('says where to sign in, the way assistants look for it', async () => {
    const res = await mcp();
    expect(res.status).toBe(401);
    const header = res.headers.get('www-authenticate')!;
    const where = /resource_metadata="([^"]+)"/.exec(header)![1]!;
    const resource = (await (await fetch(where)).json()) as Record<string, unknown>;
    expect(resource.resource).toBe(`${r.deps.url}/mcp`);
    expect(resource.authorization_servers).toEqual([r.deps.url]);
    const as = (await (await fetch(`${r.deps.url}/.well-known/oauth-authorization-server`)).json()) as Record<
      string,
      unknown
    >;
    expect(as).toMatchObject({
      issuer: r.deps.url,
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
    });
    expect(as.token_endpoint_auth_methods_supported).toContain('none');
    expect(as.registration_endpoint).toBe(`${r.deps.url}/reg`);
    expect(as.grant_types_supported).toEqual(expect.arrayContaining(['authorization_code', 'refresh_token']));
  });

  it('answers a health check', async () => {
    expect((await fetch(`${r.deps.url}/healthz`)).status).toBe(200);
  });

  it('refuses a made-up token', async () => {
    const res = await mcp(`Bearer ${'x'.repeat(43)}`);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('invalid_token');
  });
});

describe('signing in', () => {
  it('asks on Orbit’s page, connects, and runs tools on the newer and the older protocol', async () => {
    const { userId } = await signedInUser(t);
    await t.db.sql`insert into orbit.goals (user_id, kind, title, targets) values
      (${userId}::uuid, 'recruiting', 'Summer internship', '{"organizations":["Stripe"]}'::jsonb)`;
    const k = await connect(r, userId);
    expect(k.scope.split(' ')).toEqual(expect.arrayContaining(['read', 'draft', 'send']));
    for (const era of ['new', 'old'] as const) {
      const a = await assistant(r, k.access_token, era);
      expect((await a.client.listTools()).tools.map((x) => x.name)).toContain('get_goals');
      const goals = await a.call('get_goals');
      expect(goals.isError).toBe(false);
      expect(goals.text).toContain('Summer internship');
      expect(goals.text).toContain('Stripe');
      await a.client.close();
    }
    const apps = await listApps(t.db, userId);
    expect(apps).toMatchObject([{ name: 'Claude', host: 'claude', scopes: ['read', 'draft', 'send'] }]);
    await r.settle();
    const [log] = await t.db.sql<{ n: number; text: string }>`
      select count(*)::int as n, string_agg(to_jsonb(c)::text, '') as text from orbit_private.connect_calls c
       where user_id = ${userId}::uuid`;
    expect(log!.n).toBe(2);
    expect(log!.text).not.toContain('internship');
  });

  it('keeps nothing in the table that could sign anyone in', async () => {
    const { userId } = await signedInUser(t);
    const k = await connect(r, userId);
    const [all] = await t.db.sql<{ text: string }>`
      select string_agg(to_jsonb(o)::text, '') as text from orbit_private.connect_oauth o`;
    expect(all!.text).not.toContain(k.access_token);
    expect(all!.text).not.toContain(k.refresh_token);
  });

  it('asks again every time, even in a browser that just connected', async () => {
    const { userId } = await signedInUser(t);
    const browser = new Browser();
    const k = await connect(r, userId, { browser });
    const again = await begin(r, { browser, clientId: k.clientId });
    expect(again.second?.location).toMatch(/^https:\/\/tryorbit\.today\/connect\?request=/);
  });

  it('does not connect a browser that did not start it, or on a link someone else sent', async () => {
    const victim = await signedInUser(t);
    const attacker = await begin(r);
    // the student opened the attacker's link, signed in to Orbit and said yes
    const { ticket } = await decideRequest(t.db, victim.userId, attacker.uid, true, r.deps.now());
    const end = await finish(r, new Browser(), attacker.uid, ticket);
    expect(end.status).toBe(400);
    expect(end.text).toContain('expired');
    expect(await listApps(t.db, victim.userId)).toHaveLength(0);
  });

  it('takes no for an answer', async () => {
    const { userId } = await signedInUser(t);
    const b = await begin(r);
    const { ticket } = await decideRequest(t.db, userId, b.uid, false, r.deps.now());
    const end = await finish(r, b.browser, b.uid, ticket);
    expect(end.url?.searchParams.get('error')).toBe('access_denied');
    expect(end.url?.searchParams.get('state')).toBe('st4te');
    expect(await listApps(t.db, userId)).toHaveLength(0);
  });

  it('signs in an app on the student’s own computer, as Claude Code does, on whatever port', async () => {
    const { userId } = await signedInUser(t);
    await connect(r, userId, { redirect: 'http://localhost:3118/callback' });
    expect((await listApps(t.db, userId))[0]).toMatchObject({ host: 'other' });
  });

  it('signs in ChatGPT by the page it describes itself on, though that page also offers a signed way in', async () => {
    // https://chatgpt.com/oauth/client.json, as it stood in December 2026
    const id = 'https://chatgpt.com/oauth/client.json';
    const redirect = 'https://chatgpt.com/connector_platform_oauth_redirect';
    const about = {
      client_id: id,
      client_uri: 'https://chatgpt.com/',
      client_ip_ranges_uri: 'https://openai.com/chatgpt-connectors-oauth.json',
      redirect_uris: [redirect],
      client_name: 'ChatGPT',
      logo_uri: 'https://persistent.oaistatic.com/sonic/misc/openai-logo.png',
      token_endpoint_auth_method: 'private_key_jwt',
      token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
      grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'],
      response_types: ['code'],
      token_endpoint_auth_signing_alg: 'RS256',
      jwks_uri: 'https://chatgpt.com/oauth/jwks.json',
    };
    const real = globalThis.fetch;
    const asked = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url, init) =>
        String(url) === id ? Response.json(about) : real(url as string, init),
      );
    try {
      const { userId } = await signedInUser(t);
      // it names the server without /mcp
      const k = await connect(r, userId, { clientId: id, redirect, resource: r.deps.url });
      expect(await listApps(t.db, userId)).toMatchObject([{ name: 'ChatGPT', host: 'chatgpt' }]);
      const a = await assistant(r, k.access_token);
      expect((await a.call('get_goals')).isError).toBe(false);
      const again = await token(r, {
        grant_type: 'refresh_token',
        client_id: id,
        refresh_token: k.refresh_token,
      });
      expect(again.status).toBe(200);
    } finally {
      asked.mockRestore();
    }
  });

  it('connects an app that names the server without its path, with a slash at the end or not', async () => {
    const { userId } = await signedInUser(t);
    for (const end of ['', '/', '/mcp', '/mcp/']) {
      const k = await connect(r, userId, { resource: `${r.deps.url}${end}` });
      expect((await mcp(`Bearer ${k.access_token}`)).status, end).toBe(200);
    }
  });

  it('gives an app that asks for nothing in particular what Orbit offers', async () => {
    const { userId } = await signedInUser(t);
    const k = await connect(r, userId, { scope: null });
    expect(k.scope.split(' ')).toEqual(expect.arrayContaining(['read', 'draft', 'send']));
  });

  it('refuses a sign-in meant for another service', async () => {
    const b = await begin(r, { resource: 'https://other.example/mcp' });
    const to = new URL(b.first.location ?? 'x:');
    expect(to.searchParams.get('error') ?? b.first.status).toBeTruthy();
    expect(b.uid).toBe('');
  });
});

describe('membership', () => {
  const leave = (userId: string) => t.db.sql`
    update orbit.memberships set revoked_at = now(), revoked_reason = 'ended' where user_id = ${userId}::uuid`;
  const join = (userId: string) => t.db.sql`
    update orbit.memberships set revoked_at = null, revoked_reason = null where user_id = ${userId}::uuid`;

  it('gives no access to someone who is not a member, whatever the page answered', async () => {
    const { userId } = await signedInUser(t);
    const b = await begin(r);
    const { ticket } = await decideRequest(t.db, userId, b.uid, true, r.deps.now());
    await leave(userId);
    const end = await finish(r, b.browser, b.uid, ticket);
    expect(end.url?.searchParams.get('error')).toBe('access_denied');
    expect(end.url?.searchParams.get('error_description')).toContain('membership');
    expect(end.url?.searchParams.get('code')).toBeNull();
    expect(await listApps(t.db, userId)).toHaveLength(0);
  });

  it('stops every tool the moment a membership ends, and goes on by itself once it is back', async () => {
    const { userId, email } = await signedInUser(t);
    const k = await connect(r, userId);
    const a = await assistant(r, k.access_token);
    expect((await a.call('get_goals')).isError).toBe(false);
    await leave(userId);
    // refused before the tool looks at anything, so no arguments are needed to ask each one
    for (const tool of TOOLS) {
      const out = await runTool(r.deps, (await callerOf(r.deps, `Bearer ${k.access_token}`))!, tool, {});
      expect(out.ok, tool.name).toBe(false);
      expect(out.text, tool.name).toContain('needs an Orbit membership');
      expect(out.text, tool.name).toContain(email);
      expect(out.card, tool.name).toBeUndefined();
    }
    expect(await listApps(t.db, userId)).toHaveLength(1);
    await join(userId);
    expect((await a.call('get_goals')).isError).toBe(false);
  });

  it('counts the owner as a member, as the app does', async () => {
    const { userId } = await signedInUser(t);
    await leave(userId);
    const owned = await start(t, undefined, { ownerId: userId.toUpperCase() });
    try {
      const k = await connect(owned, userId);
      const a = await assistant(owned, k.access_token);
      expect((await a.call('get_goals')).isError).toBe(false);
    } finally {
      await owned.stop();
    }
  });

  it('tells the assistant which account it is connected to, and never another one', async () => {
    const [one, two] = [await signedInUser(t), await signedInUser(t)];
    const said = async (userId: string) => {
      const a = await assistant(r, (await connect(r, userId)).access_token);
      return a.client.getInstructions() ?? '';
    };
    const [first, second] = [await said(one.userId), await said(two.userId)];
    expect(first).toContain(one.email);
    expect(first).not.toContain(two.email);
    expect(second).toContain(two.email);
    expect(second.length).toBeLessThan(2000);
  });
});

describe('staying signed in', () => {
  const refresh = (k: { clientId: string }, refreshToken: string) =>
    token(r, { grant_type: 'refresh_token', client_id: k.clientId, refresh_token: refreshToken });

  it('refreshes, forgives two refreshes at once, and ends the connection when an old one is used later', async () => {
    const { userId } = await signedInUser(t);
    const k = await connect(r, userId);
    const [a, b] = await Promise.all([refresh(k, k.refresh_token), refresh(k, k.refresh_token)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect((await mcp(`Bearer ${b.body.access_token}`)).status).toBe(200);
    r.clock.offset += 5 * 60_000;
    expect((await refresh(k, k.refresh_token)).body.error).toBe('invalid_grant');
    // whoever has the old token may have stolen it: every token of this connection is gone
    expect((await mcp(`Bearer ${b.body.access_token}`)).status).toBe(401);
    expect(await listApps(t.db, userId)).toHaveLength(0);
    r.clock.offset = 0;
  });

  it('ends at once when the student disconnects it', async () => {
    const { userId } = await signedInUser(t);
    const k = await connect(r, userId);
    expect((await mcp(`Bearer ${k.access_token}`)).status).toBe(200);
    await disconnectApp(t.db, userId, (await listApps(t.db, userId))[0]!.id);
    expect((await mcp(`Bearer ${k.access_token}`)).status).toBe(401);
    expect((await refresh(k, k.refresh_token)).body.error).toBe('invalid_grant');
  });

  it('ends when the account is deleted', async () => {
    const { userId } = await signedInUser(t);
    const k = await connect(r, userId);
    await t.db.sql`delete from orbit.users where id = ${userId}::uuid`;
    expect((await mcp(`Bearer ${k.access_token}`)).status).toBe(401);
  });

  it('an access token runs out after an hour', async () => {
    const { userId } = await signedInUser(t);
    const k = await connect(r, userId);
    expect(k.expires_in).toBe(3600);
    r.clock.offset = 61 * 60_000;
    expect((await mcp(`Bearer ${k.access_token}`)).status).toBe(401);
    r.clock.offset = 0;
  });
});

describe('what a call may do', () => {
  it('needs the permission the student gave', async () => {
    const { userId } = await signedInUser(t);
    const k = await connect(r, userId, { scope: 'draft offline_access' });
    const a = await assistant(r, k.access_token);
    const out = await a.call('get_goals');
    expect(out.isError).toBe(true);
    expect(out.text).toContain('without permission to read');
  });

  it('stops with the switches', async () => {
    const { userId } = await signedInUser(t);
    const k = await connect(r, userId);
    const a = await assistant(r, k.access_token);
    await t.db
      .sql`insert into orbit_private.connect_switches (name, enabled) values ('tool:get_goals', false)`;
    forgetConnectSwitches(t.db);
    expect((await a.call('get_goals')).text).toContain('switched off');
    await t.db.sql`delete from orbit_private.connect_switches where name = 'tool:get_goals'`;
    forgetConnectSwitches(t.db);
    expect((await a.call('get_goals')).isError).toBe(false);
  });

  it('stops a runaway loop', async () => {
    const { userId } = await signedInUser(t);
    const k = await connect(r, userId);
    const a = await assistant(r, k.access_token);
    // the count is by the minute: start on a fresh one, so a slow run does not cross into the next
    r.clock.offset = 60_000 - (Date.now() % 60_000);
    const out = [];
    for (let i = 0; i < 13; i++)
      out.push(...(await Promise.all(Array.from({ length: 10 }, () => a.call('get_goals')))));
    r.clock.offset = 0;
    expect(out.filter((x) => x.isError).length).toBeGreaterThan(0);
    expect(out.at(-1)!.text).toContain('Too many requests');
  });
});
