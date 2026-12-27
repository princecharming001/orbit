/**
 * Connecting an app and Orbit's own send page (/connect/*, _shared/connect) at their edges, and how the connector's
 * tables are cleaned. Gmail is a fake.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  connectApp,
  decideRequest,
  listApps,
  openRequest,
  takeTicket,
} from '../../functions/_shared/connect/apps.ts';
import { noSpendEnv } from '../../functions/_shared/connect/noSpend.ts';
import { getSend, openSend, pressSend } from '../../functions/_shared/connect/sends.ts';
import { makeServices } from '../../functions/_shared/services.ts';
import {
  ALL_KEYS,
  addPerson,
  agentConfig,
  api,
  fakeNet,
  jsonRes,
  type NetCall,
  signedInUser,
} from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

// the Mac may be busy: a slow run is not a finding
vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const MIN = 60_000;
const uid = () => `req_${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;

const GMAIL_SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
function gmail(onSend?: () => Promise<void>) {
  let n = 0;
  return (c: NetCall) => {
    if (c.url === GMAIL_SEND) {
      n++;
      const ok = jsonRes(200, { id: `gm-${Math.random()}-${n}`, threadId: `gt-${Math.random()}-${n}` });
      return onSend ? onSend().then(() => ok) : ok;
    }
    if (c.url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages?'))
      return jsonRes(200, { messages: [] });
    return undefined;
  };
}
const sends = (net: ReturnType<typeof fakeNet>) => net.calls.filter((c) => c.url === GMAIL_SEND);

async function draft(userId: string, name: string, body = `Hi ${name}, could we talk for 15 minutes?`) {
  const personId = await addPerson(t, userId, {
    name,
    email: `${name.toLowerCase().replace(/\W/g, '')}${Math.random().toString(36).slice(2, 7)}@example.com`,
    title: 'Recruiter',
    org: 'Stripe',
  });
  const [d] = await t.db.sql<{ id: string }>`
    insert into orbit.drafts (user_id, person_id, channel, kind, subject, body, status)
    values (${userId}::uuid, ${personId}::uuid, 'gmail', 'first_touch', 'Quick question', ${body}, 'draft') returning id`;
  return { id: d!.id, personId, body };
}

async function setup(names: string[], now = new Date(), onSend?: () => Promise<void>) {
  const net = fakeNet(gmail(onSend));
  const { userId, token } = await signedInUser(t);
  const drafts: Awaited<ReturnType<typeof draft>>[] = [];
  for (const n of names) drafts.push(await draft(userId, n));
  const at = { now };
  const s = makeServices(agentConfig(net, noSpendEnv(ALL_KEYS)), { db: t.db, now: () => at.now });
  const open = () => openSend(t.db, { userId, draftIds: drafts.map((d) => d.id), member: true, now: at.now });
  return { net, userId, token, drafts, s, at, open };
}

describe('Orbit’s own send page', () => {
  it.each([
    ['body', { body: 'Hi Ana\u0000, a pasted character' }],
    ['subject', { body: 'Hi Ana', subject: 'Hello\u0000' }],
  ])('an edit with a NUL in the %s is saved or refused, not a server error', async (_, words) => {
    const { net, token, drafts, open } = await setup(['Ana Ruiz']);
    const box = await open();
    const r = await api(t, net)('/connect/sends/edit', token, {
      id: box.id,
      draftId: drafts[0]!.id,
      ...words,
    });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(500);
  });

  it('half an emoji in an edit is sent as it was saved', async () => {
    const { net, token, drafts, open } = await setup(['Ana Ruiz']);
    const box = await open();
    const call = api(t, net);
    const e = await call('/connect/sends/edit', token, {
      id: box.id,
      draftId: drafts[0]!.id,
      body: 'Hi \ud83d Ana',
    });
    expect(e.status).toBe(200);
    const r = await call<{ results: { status: string }[] }>('/connect/sends/approve', token, { id: box.id });
    expect(r.body.results.map((x) => x.status)).toEqual(['sent']);
  });

  it('nothing of another student’s box can be read, edited, cancelled or sent', async () => {
    const { net, drafts, open, userId, at } = await setup(['Ana Ruiz']);
    const box = await open();
    const other = await signedInUser(t);
    const call = api(t, net);
    for (const [path, more] of [
      ['get', {}],
      ['edit', { draftId: drafts[0]!.id, body: 'mine now' }],
      ['cancel', {}],
      ['approve', {}],
      ['approve', { pastSafe: true }],
    ] as const) {
      const r = await call(`/connect/sends/${path}`, other.token, { id: box.id, ...more });
      expect(r.status, path).toBe(404);
      expect(JSON.stringify(r.body)).not.toMatch(/Ana|15 minutes/);
    }
    expect((await getSend(t.db, userId, { id: box.id }, at.now)).state).toBe('open');
    expect(sends(net)).toHaveLength(0);
  });

  it('odd bodies are refused with a 4xx on every route', async () => {
    const { net, token } = await setup([]);
    const call = api(t, net);
    for (const path of [
      '/connect/decide',
      '/connect/apps/disconnect',
      '/connect/sends/get',
      '/connect/sends/edit',
      '/connect/sends/approve',
      '/connect/sends/cancel',
    ])
      for (const b of [
        {},
        { id: null },
        { id: 5 },
        { id: ['x'] },
        { id: '\u0000' },
        { id: 'x'.repeat(5000), body: 'x' },
        { request: { a: 1 }, allow: 'yes' },
      ]) {
        const r = await call(path, token, b);
        expect(r.status, `${path} ${JSON.stringify(b).slice(0, 60)}`).toBeGreaterThanOrEqual(400);
        expect(r.status, `${path} ${JSON.stringify(b).slice(0, 60)}`).toBeLessThan(500);
      }
  });

  it('two presses, a cancel and an edit at once: at most one message goes', async () => {
    const { net, token, drafts, open } = await setup(['Ana Ruiz']);
    const box = await open();
    const call = api(t, net);
    await Promise.all([
      call('/connect/sends/approve', token, { id: box.id }),
      call('/connect/sends/cancel', token, { id: box.id }),
      call('/connect/sends/approve', token, { id: box.id }),
      call('/connect/sends/edit', token, { id: box.id, draftId: drafts[0]!.id, body: 'other words' }),
    ]);
    expect(sends(net).length).toBeLessThanOrEqual(1);
  });

  it('one draft in two boxes, both pressed at once, goes once', async () => {
    const { net, userId, s, open } = await setup(['Ana Ruiz']);
    const [a, b] = [await open(), await open()];
    await Promise.all([a, b].map((x) => pressSend(s, userId, { code: x.code }, { via: 'chat' })));
    expect(sends(net)).toHaveLength(1);
  });

  it('? an app disconnected in the middle of a batch sends nothing more', async () => {
    let appId = '';
    let userId = '';
    const ctx = await setup(['Ana Ruiz', 'Bo Chen', 'Cy Diaz'], new Date(), async () => {
      const { disconnectApp } = await import('../../functions/_shared/connect/apps.ts');
      await disconnectApp(t.db, userId, appId);
    });
    userId = ctx.userId;
    appId = await connectApp(t.db, {
      userId,
      grantId: `g-${uid()}`,
      clientId: 'cx',
      redirectUri: CLAUDE,
      scopes: ['send'],
    });
    const box = await openSend(t.db, {
      userId,
      appId,
      draftIds: ctx.drafts.map((d) => d.id),
      member: true,
      now: ctx.at.now,
    });
    await pressSend(ctx.s, userId, { code: box.code }, { via: 'chat' });
    expect(sends(ctx.net)).toHaveLength(1);
  });
});

describe('connecting', () => {
  const ask = (u: string, now: Date) =>
    openRequest(t.db, {
      uid: u,
      clientId: 'c',
      clientName: 'App',
      redirectUri: CLAUDE,
      scopes: ['read'],
      now,
    });

  it('two students answering one page at once: one answer counts, and its ticket is that student’s', async () => {
    const [a, b] = [await signedInUser(t), await signedInUser(t)];
    const u = uid();
    const now = new Date();
    await ask(u, now);
    const r = await Promise.allSettled([a, b].map((x) => decideRequest(t.db, x.userId, u, true, now)));
    const won = r.findIndex((x) => x.status === 'fulfilled');
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const { ticket } = (r[won] as PromiseFulfilledResult<{ ticket: string }>).value;
    const [one, two] = await Promise.all([
      takeTicket(t.db, ticket, u, now),
      takeTicket(t.db, ticket, u, now),
    ]);
    expect([one, two].filter(Boolean)).toEqual([{ userId: [a, b][won]!.userId, allowed: true }]);
  });

  it('the same app connected twice at once is listed once', async () => {
    const { userId } = await signedInUser(t);
    const a = { userId, clientId: 'c-twice', redirectUri: CLAUDE, scopes: ['read'] };
    await Promise.all(['x', 'y'].map((g) => connectApp(t.db, { ...a, grantId: `${g}-${uid()}` })));
    expect(await listApps(t.db, userId)).toHaveLength(1);
  });
});

describe('what the connector keeps', () => {
  it('everything of a student goes with the account, and nobody else’s', async () => {
    const { userId, drafts, at } = await setup(['Ana Ruiz']);
    const other = await signedInUser(t);
    for (const [u, g] of [
      [userId, 'del-1'],
      [other.userId, 'del-2'],
    ] as const) {
      const app = await connectApp(t.db, {
        userId: u,
        grantId: g,
        clientId: 'c',
        redirectUri: CLAUDE,
        scopes: ['read'],
      });
      await t.db.sql`insert into orbit_private.connect_oauth (model, id_hash, user_id, grant_id, payload)
        values ('Grant', ${g}, ${u}::uuid, ${g}, '{}'::jsonb)`;
      await t.db.sql`insert into orbit_private.connect_calls (user_id, app_id, tool, ms, ok)
        values (${u}::uuid, ${app}::uuid, 'today', 5, true)`;
      const r = uid();
      await openRequest(t.db, { uid: r, clientId: 'c', redirectUri: CLAUDE, scopes: ['read'], now: at.now });
      await decideRequest(t.db, u, r, true, at.now);
    }
    await openSend(t.db, { userId, draftIds: [drafts[0]!.id], member: true, now: at.now });
    await t.db.sql`select orbit.delete_user(${userId}::uuid)`;
    for (const table of [
      'orbit.connected_apps',
      'orbit_private.connect_oauth',
      'orbit_private.connect_requests',
      'orbit_private.connect_sends',
      'orbit_private.connect_calls',
    ]) {
      const n = async (u: string) =>
        (
          await t.db.query<{ n: number }>(
            `select count(*)::int as n from ${table} where user_id = $1::uuid`,
            [u],
          )
        )[0]!.n;
      expect(await n(userId), table).toBe(0);
      if (table !== 'orbit_private.connect_sends') expect(await n(other.userId), table).toBe(1);
    }
  });

  it('the nightly clean takes what is over, and keeps a connected app’s own records', async () => {
    const { userId } = await signedInUser(t);
    await t.db.sql`delete from orbit_private.connect_oauth`;
    await connectApp(t.db, {
      userId,
      grantId: `k-${uid()}`,
      clientId: 'kept',
      redirectUri: CLAUDE,
      scopes: ['read'],
    });
    const old = `now() - interval '40 days'`;
    await t.db.query(`insert into orbit_private.connect_oauth (model, id_hash, payload, expires_at, created_at) values
      ('Client', 'kept', '{"client_id":"kept"}', null, ${old}), ('Client', 'loose', '{"client_id":"loose"}', null, ${old}),
      ('AccessToken', 'over', '{}', ${old}, ${old}), ('RefreshToken', 'live', '{}', now() + interval '9 days', ${old}),
      ('Session', 'endless', '{}', null, ${old})`);
    await t.db.query(`insert into orbit_private.connect_requests (uid, client_id, client_name, redirect_uri, expires_at)
      values ('old-request', 'c', 'n', 'https://x.example', ${old})`);
    await t.db.query(
      `insert into orbit_private.connect_calls (at, tool, ms, ok) values (${old}, 'old-tool', 1, true)`,
    );
    await t.db.sql`select orbit.clean_connect()`;
    const left = await t.db.sql<{
      id_hash: string;
    }>`select id_hash from orbit_private.connect_oauth order by 1`;
    // 'endless': a record with no end that is not a client; the sign-in library gives every other kind a time
    expect(left.map((r) => r.id_hash)).toEqual(['endless', 'kept', 'live']);
    expect(await t.db.sql`select 1 from orbit_private.connect_requests where uid = 'old-request'`).toEqual(
      [],
    );
    expect(await t.db.sql`select 1 from orbit_private.connect_calls where tool = 'old-tool'`).toEqual([]);
  });

  it('deleting an account does not read the whole call log once for each app it connected', async () => {
    const { userId } = await signedInUser(t);
    for (let i = 0; i < 10; i++)
      await connectApp(t.db, {
        userId,
        grantId: `big-${i}-${uid()}`,
        clientId: `c${i}`,
        redirectUri: CLAUDE,
        scopes: ['read'],
      });
    const other = await signedInUser(t);
    await t.db.sql`insert into orbit_private.connect_calls (user_id, tool, ms, ok)
      select ${other.userId}::uuid, 'today', 5, true from generate_series(1, 100000)`;
    await t.pg.exec('analyze orbit_private.connect_calls');
    const time = async () => {
      const at = performance.now();
      await t.db.sql`delete from orbit.connected_apps where user_id = ${userId}::uuid and client_id = 'c0'`;
      const one = performance.now() - at;
      const from = performance.now();
      await t.db.sql`delete from orbit.connected_apps where user_id = ${userId}::uuid`;
      return { oneApp: Math.round(one), nineApps: Math.round(performance.now() - from) };
    };
    console.log(
      '[measure] deleting connected apps with 100,000 calls in the log, ms',
      JSON.stringify(await time()),
    );
    const plan = await t.db.query<Record<string, string>>(
      `explain update orbit_private.connect_calls set app_id = null where app_id = '${userId}'::uuid`,
    );
    expect(plan.map((r) => r['QUERY PLAN']).join('\n')).not.toMatch(/Seq Scan/);
  }, 120_000);
});
