/**
 * Orbit inside other assistants, the shared part (_shared/connect) and the site's routes (/connect/*): connecting an
 * app, disconnecting it, the off switches, the spending guard, and the Send box.
 *
 * Gmail is a fake answered by URL; nothing here reaches the network or sends anything.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  connectApp,
  decideRequest,
  hostOf,
  listApps,
  openRequest,
  takeTicket,
  viewRequest,
} from '../../functions/_shared/connect/apps.ts';
import {
  isPaidHost,
  noSpendEnv,
  noSpendFetch,
  noSpendQueue,
  SpendRefused,
} from '../../functions/_shared/connect/noSpend.ts';
import {
  cancelSend,
  editSend,
  getSend,
  openSend,
  pollSend,
  pressSend,
  resumeStalled,
} from '../../functions/_shared/connect/sends.ts';
import { connectOff, forgetConnectSwitches, switchedOff } from '../../functions/_shared/connect/switches.ts';
import { forgetFeatures } from '../../functions/_shared/features.ts';
import type { Queue } from '../../functions/_shared/queue.ts';
import { makeServices } from '../../functions/_shared/services.ts';
import { forgetSwitches } from '../../functions/_shared/switches.ts';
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

describe('which assistant a sign-in goes back to', () => {
  it('knows only the addresses the assistants themselves serve', () => {
    expect(hostOf(CLAUDE)).toBe('claude');
    expect(hostOf('https://claude.com/api/mcp/auth_callback')).toBe('claude');
    expect(hostOf('https://chatgpt.com/connector_platform_oauth_redirect')).toBe('chatgpt');
    expect(hostOf('https://chatgpt.com/connector/oauth/abc_123-X')).toBe('chatgpt');
    for (const u of [
      'http://claude.ai/api/mcp/auth_callback',
      'https://claude.ai.evil.com/api/mcp/auth_callback',
      'https://claude.ai:8443/api/mcp/auth_callback',
      'https://claude.ai@evil.com/api/mcp/auth_callback',
      'https://claude.ai/other',
      'https://chatgpt.com/connector/oauth/../../x',
      'http://localhost:3118/callback',
      'not a url',
    ])
      expect(hostOf(u), u).toBe('other');
  });
});

describe('connecting an app', () => {
  it('shows who asks, takes one answer, and gives a ticket that works once in the browser that asked', async () => {
    const { userId, token, email } = await signedInUser(t);
    const call = api(t, fakeNet());
    const id = uid();
    const now = new Date();
    // closed until the owner launches it
    expect((await call('/connect/request', token, { request: id })).body).toMatchObject({
      error: { code: 'not_offered' },
    });
    expect((await call('/connect/decide', token, { request: id, allow: true, account: userId })).status).toBe(
      404,
    );
    await t.db.sql`select public.orbit_feature_launch_set('assistants', true, null)`;
    forgetFeatures(t.db);
    await openRequest(t.db, {
      uid: id,
      clientId: 'c1',
      clientName: 'Whatever it says',
      redirectUri: CLAUDE,
      scopes: ['read', 'send', 'admin'],
      now,
    });
    expect((await call('/connect/request', token, { request: id })).body).toEqual({
      app: 'Claude',
      host: 'claude',
      returnsTo: 'claude.ai',
      scopes: ['read', 'send'],
      account: userId,
      email,
      member: true,
    });
    const r = await call<{ url: string }>('/connect/decide', token, {
      request: id,
      allow: true,
      account: userId,
    });
    const url = new URL(r.body.url);
    expect(url.origin + url.pathname).toBe(`https://mcp.tryorbit.today/connect/i/${id}/finish`);
    const ticket = url.searchParams.get('ticket')!;
    // someone else's sign-in, then the right one, then again
    expect(await takeTicket(t.db, ticket, uid(), new Date())).toBeUndefined();
    expect(await takeTicket(t.db, ticket, id, new Date())).toEqual({ userId, allowed: true });
    expect(await takeTicket(t.db, ticket, id, new Date())).toBeUndefined();
    // answered already
    expect((await call('/connect/decide', token, { request: id, allow: true, account: userId })).status).toBe(
      404,
    );
    // the ticket itself is not kept
    const [row] = await t.db.sql<{ all: string }>`
      select to_jsonb(r)::text as all from orbit_private.connect_requests r where uid = ${id}`;
    expect(row!.all).not.toContain(ticket);
  });

  it('opens nothing for an address a sign-in must not go back to', async () => {
    for (const redirectUri of [
      'http://evil.example/cb',
      'javascript:alert(1)',
      'https://claude.ai@evil.example/cb',
      'http://localhost.evil.example/cb',
    ])
      await expect(
        openRequest(t.db, { uid: uid(), clientId: 'c', redirectUri, scopes: ['read'], now: new Date() }),
        redirectUri,
      ).rejects.toMatchObject({ code: 'bad_redirect' });
  });

  it('needs a membership to say yes, not to look or to say no, and lets someone who joins go on', async () => {
    const { userId, token } = await signedInUser(t);
    await t.db.sql`delete from orbit.memberships where user_id = ${userId}::uuid`;
    const call = api(t, fakeNet());
    const ask = async () => {
      const id = uid();
      await openRequest(t.db, {
        uid: id,
        clientId: 'c',
        redirectUri: CLAUDE,
        scopes: ['read'],
        now: new Date(),
      });
      return id;
    };
    const id = await ask();
    const yes = { request: id, allow: true, account: userId };
    expect((await call('/connect/request', token, { request: id })).body).toMatchObject({ member: false });
    const no = await call('/connect/decide', token, yes);
    expect(no.status).toBe(402);
    expect(no.body).toMatchObject({ error: { code: 'membership_required' } });
    // a membership a refund took back is not one
    await t.db.sql`
      insert into orbit.memberships (user_id, status, revoked_at) values (${userId}::uuid, 'paid', now())`;
    expect((await call('/connect/decide', token, yes)).status).toBe(402);
    // the refusals did not use the request up: they join and press again
    await t.db.sql`update orbit.memberships set revoked_at = null where user_id = ${userId}::uuid`;
    expect((await call('/connect/request', token, { request: id })).body).toMatchObject({ member: true });
    expect((await call('/connect/decide', token, yes)).status).toBe(200);
    await t.db.sql`delete from orbit.memberships where user_id = ${userId}::uuid`;
    expect((await call('/connect/decide', token, { request: await ask(), allow: false })).status).toBe(200);
  });

  it('connects only the account the page showed', async () => {
    const shown = await signedInUser(t);
    const now = await signedInUser(t);
    const call = api(t, fakeNet());
    const id = uid();
    await openRequest(t.db, {
      uid: id,
      clientId: 'c',
      redirectUri: CLAUDE,
      scopes: ['read'],
      now: new Date(),
    });
    for (const account of [shown.userId, undefined, null, '', 5]) {
      const r = await call('/connect/decide', now.token, { request: id, allow: true, account });
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ error: { code: 'account_changed' } });
    }
    const r = await call('/connect/decide', now.token, { request: id, allow: true, account: now.userId });
    expect(r.status).toBe(200);
  });

  it('expires: the page after 30 minutes, the ticket after two', async () => {
    const { userId } = await signedInUser(t);
    const id = uid();
    const now = new Date();
    await openRequest(t.db, { uid: id, clientId: 'c', redirectUri: CLAUDE, scopes: ['read'], now });
    await expect(viewRequest(t.db, id, new Date(now.getTime() + 31 * MIN))).rejects.toMatchObject({
      code: 'request_expired',
    });
    const { ticket } = await decideRequest(t.db, userId, id, true, now);
    expect(await takeTicket(t.db, ticket, id, new Date(now.getTime() + 3 * MIN))).toBeUndefined();
  });

  it('cleans the name an unknown app gives itself', async () => {
    const id = uid();
    await openRequest(t.db, {
      uid: id,
      clientId: 'c',
      clientName: `  Claude\u202e\n\u200b official ${'x'.repeat(200)}`,
      redirectUri: 'http://localhost:3118/callback',
      scopes: ['read'],
      now: new Date(),
    });
    const v = await viewRequest(t.db, id, new Date());
    expect(v.host).toBe('other');
    expect(v.returnsTo).toBe('localhost');
    expect(v.app.length).toBeLessThanOrEqual(60);
    expect(v.app).not.toMatch(/[\p{C}]/u);
  });

  it('needs an Orbit session, and lists and ends without a membership', async () => {
    const nobody = await api(t, fakeNet())('/connect/apps', 'nope');
    expect(nobody.status).toBe(401);
    const fresh = await freshDb(undefined, { members: false });
    try {
      const { token } = await signedInUser(fresh);
      const call = api(fresh, fakeNet());
      expect((await call('/connect/apps', token)).body).toEqual({ apps: [], member: false });
      const id = crypto.randomUUID();
      expect((await call('/connect/apps/disconnect', token, { id })).status).toBe(200);
      // sending is what is paid for
      expect((await call('/connect/sends/approve', token, { id })).status).toBe(402);
      expect((await call('/connect/sends/get', token, { id })).status).toBe(404);
    } finally {
      await fresh.pg.close();
    }
  });

  it('lists the apps and ends one at once, with its tokens and its open Send boxes', async () => {
    const { userId, token, drafts, at } = await setup(['Ana Ruiz']);
    const other = await signedInUser(t);
    const call = api(t, fakeNet());
    const appId = await connectApp(t.db, {
      userId,
      grantId: 'g1',
      clientId: 'c1',
      redirectUri: CLAUDE,
      scopes: ['read', 'draft', 'send'],
    });
    for (const [model, grant] of [
      ['Grant', 'g1'],
      ['AccessToken', 'g1'],
      ['RefreshToken', 'g2'],
    ] as const)
      await t.db.sql`
        insert into orbit_private.connect_oauth (model, id_hash, grant_id, payload)
        values (${model}, ${`${model}-${grant}`}, ${grant}, '{}'::jsonb)`;
    const box = await openSend(t.db, { userId, appId, draftIds: [drafts[0]!.id], member: true, now: at.now });
    expect((await call<{ apps: { name: string }[] }>('/connect/apps', token)).body.apps[0]!.name).toBe(
      'Claude',
    );

    // someone else cannot end it
    await call('/connect/apps/disconnect', other.token, { id: appId });
    expect(await listApps(t.db, userId)).toHaveLength(1);

    await call('/connect/apps/disconnect', token, { id: appId });
    expect(await listApps(t.db, userId)).toHaveLength(0);
    const left = await t.db.sql<{ grant_id: string }>`select grant_id from orbit_private.connect_oauth`;
    expect(left.map((r) => r.grant_id)).toEqual(['g2']);
    expect((await getSend(t.db, userId, { id: box.id }, at.now)).state).toBe('cancelled');
  });

  it('puts the same app connected again in the place of the first', async () => {
    const { userId } = await signedInUser(t);
    const a = { userId, clientId: 'c9', redirectUri: CLAUDE, scopes: ['read'] };
    await connectApp(t.db, { ...a, grantId: 'ga' });
    await connectApp(t.db, { ...a, grantId: 'gb' });
    expect(await listApps(t.db, userId)).toHaveLength(1);
  });
});

describe('never spends', () => {
  it('drops every paid key and keeps what the student already pays for', () => {
    const env = noSpendEnv({ ...ALL_KEYS, serperKey: 'k', parallelKey: 'k', enrowKey: 'k', resendKey: 'k' });
    expect(
      Object.keys(env).filter((k) =>
        /anthropic|exa|apollo|hunter|enrow|icypeas|reoon|serper|parallel|village|resend/i.test(k),
      ),
    ).toEqual([]);
    expect(env.unipileKey).toBe(ALL_KEYS.unipileKey);
  });

  it('refuses a request to a paid provider whatever built it', async () => {
    const seen: string[] = [];
    const f = noSpendFetch(
      async () => new Response('ok'),
      (h) => seen.push(h),
    );
    for (const u of ['https://api.anthropic.com/v1/messages', 'https://API.EXA.AI./search'])
      await expect(f(u)).rejects.toBeInstanceOf(SpendRefused);
    expect(seen).toHaveLength(2);
    expect(await (await f('https://gmail.googleapis.com/x')).text()).toBe('ok');
    expect(isPaidHost('notexa.ai')).toBe(false);
  });

  it('queues only work that costs nothing', async () => {
    const kinds: string[] = [];
    const q = noSpendQueue({
      enqueue: async (m: { kind: string }) => kinds.push(m.kind),
    } as unknown as Queue);
    for (const kind of ['send.draft', 'enrich.dossier', 'source.search', 'classify.message'])
      await q.enqueue({ kind, userId: null, payload: {} });
    expect(kinds).toEqual(['send.draft']);
  });
});

describe('off switches', () => {
  it('stop everything, one kind, one tool, one app or one student, with no deploy', async () => {
    const me = { userId: 'u1', clientId: 'c1', tool: 'search_people' };
    expect(switchedOff(await connectOff(t.db), me)).toBeUndefined();
    await t.db.sql`update orbit_private.connect_switches set enabled = false where name = 'sending'`;
    await t.db
      .sql`insert into orbit_private.connect_switches (name, enabled) values ('tool:find_intro', false)`;
    forgetConnectSwitches(t.db);
    const off = await connectOff(t.db);
    expect(switchedOff(off, me)).toBeUndefined();
    expect(switchedOff(off, { ...me, needs: ['sending'] })).toMatch(/paused/);
    expect(switchedOff(off, { ...me, tool: 'find_intro' })).toMatch(/switched off/);
    for (const name of ['all', 'user:u1', 'app:c1'])
      expect(switchedOff(new Set([name]), me), name).toMatch(/not available/);
    await expect(
      t.db.sql`insert into orbit_private.connect_switches (name) values ('typo')`,
    ).rejects.toThrow();
    await t.db.sql`update orbit_private.connect_switches set enabled = true`;
    forgetConnectSwitches(t.db);
  });
});

describe('the Send box', () => {
  it('sends the words it showed, once, and answers a second press with the first result', async () => {
    const { net, userId, s, open } = await setup(['Ana Ruiz']);
    const box = await open();
    const [row] = await t.db.sql<{ all: string }>`
      select to_jsonb(r)::text as all from orbit_private.connect_sends r where id = ${box.id}::uuid`;
    expect(row!.all).not.toContain(box.code);
    const [a, b] = await Promise.all([
      pressSend(s, userId, { code: box.code }, { via: 'chat' }),
      pressSend(s, userId, { code: box.code }, { via: 'chat' }),
    ]);
    expect([a.state, b.state]).toContain('done');
    const again = await pressSend(s, userId, { code: box.code }, { via: 'chat' });
    expect(again.results).toEqual([{ draftId: box.items[0]!.draftId, status: 'sent' }]);
    expect(sends(net)).toHaveLength(1);
  });

  it('does not work with a wrong code, for another student, after 15 minutes, or once cancelled', async () => {
    const { net, userId, s, at, open } = await setup(['Ana Ruiz']);
    const other = await signedInUser(t);
    const box = await open();
    await expect(pressSend(s, userId, { code: 'nope' }, { via: 'chat' })).rejects.toMatchObject({
      status: 404,
    });
    await expect(pressSend(s, other.userId, { code: box.code }, { via: 'chat' })).rejects.toMatchObject({
      status: 404,
    });
    at.now = new Date(at.now.getTime() + 16 * MIN);
    expect((await pressSend(s, userId, { code: box.code }, { via: 'chat' })).state).toBe('expired');
    const second = await open();
    await cancelSend(t.db, userId, { code: second.code }, at.now);
    expect((await pressSend(s, userId, { code: second.code }, { via: 'chat' })).state).toBe('cancelled');
    expect(sends(net)).toHaveLength(0);
  });

  it('does not send words that changed after the box was shown', async () => {
    const { net, userId, s, drafts, open } = await setup(['Ana Ruiz']);
    const box = await open();
    await t.db
      .sql`update orbit.drafts set body = 'Something else entirely' where id = ${drafts[0]!.id}::uuid`;
    const r = await pressSend(s, userId, { code: box.code }, { via: 'chat' });
    expect(r.results).toEqual([{ draftId: drafts[0]!.id, status: 'changed' }]);
    expect(sends(net)).toHaveLength(0);
  });

  it('does not send to an address that changed after the box was shown', async () => {
    const { net, userId, s, drafts, open } = await setup(['Ana Ruiz', 'Bo Chen']);
    const box = await open();
    await t.db.sql`
      update orbit.people set primary_email = 'someone@else.example' where id = ${drafts[0]!.personId}::uuid`;
    const r = await pressSend(s, userId, { code: box.code }, { via: 'chat' });
    expect(r.results.map((x) => x.status)).toEqual(['changed', 'sent']);
    expect(sends(net)).toHaveLength(1);
  });

  it('does not send to an address filled in after the box was shown', async () => {
    const { net, userId, s, drafts, open } = await setup(['Ana Ruiz']);
    await t.db.sql`update orbit.people set primary_email = null where id = ${drafts[0]!.personId}::uuid`;
    const box = await open();
    await t.db.sql`
      update orbit.people set primary_email = 'someone@else.example' where id = ${drafts[0]!.personId}::uuid`;
    const r = await pressSend(s, userId, { code: box.code }, { via: 'chat' });
    expect(r.results.map((x) => x.status)).toEqual(['changed']);
    expect(sends(net)).toHaveLength(0);
  });

  it('stops a batch at the message where sending was switched off', async () => {
    const { net, userId, s, open } = await setup(['Ana Ruiz', 'Bo Chen', 'Cy Diaz'], new Date(), async () => {
      await t.db.sql`update orbit_private.connect_switches set enabled = false where name = 'sending'`;
      forgetConnectSwitches(t.db);
    });
    const box = await open();
    const r = await pressSend(s, userId, { code: box.code }, { via: 'chat' });
    await t.db.sql`update orbit_private.connect_switches set enabled = true`;
    forgetConnectSwitches(t.db);
    expect(r.results.map((x) => x.status)).toEqual(['sent', 'refused', 'refused']);
    expect(r.results[1]).toMatchObject({ error: 'switched_off' });
    expect(sends(net)).toHaveLength(1);
  });

  it('keeps the box open when sending is switched off before the press', async () => {
    const { net, userId, s, open } = await setup(['Ana Ruiz']);
    const box = await open();
    await t.db.sql`update orbit_private.connect_switches set enabled = false where name = 'sending'`;
    forgetConnectSwitches(t.db);
    await expect(pressSend(s, userId, { code: box.code }, { via: 'chat' })).rejects.toMatchObject({
      code: 'switched_off',
    });
    await t.db.sql`update orbit_private.connect_switches set enabled = true`;
    forgetConnectSwitches(t.db);
    expect((await pressSend(s, userId, { code: box.code }, { via: 'chat' })).results[0]!.status).toBe('sent');
    expect(sends(net)).toHaveLength(1);
  });

  it('says a message held up by a pause will still go, not that it failed', async () => {
    const { net, userId, s, open } = await setup(['Ana Ruiz']);
    const box = await open();
    const paused = async (on: boolean) => {
      await t.db.sql`
        insert into orbit_private.provider_switches (provider, enabled) values ('sends', ${on}::boolean)
        on conflict (provider) do update set enabled = excluded.enabled`;
      forgetSwitches(t.db);
    };
    await paused(false);
    const r = await pressSend(s, userId, { code: box.code }, { via: 'chat' });
    await paused(true);
    expect(r.results[0]).toMatchObject({ status: 'scheduled' });
    expect(r.results[0]!.message).toMatch(/will send it by itself/);
    expect(sends(net)).toHaveLength(0);
  });

  it('sends what the student edited in the box', async () => {
    const { net, userId, s, drafts, at, open } = await setup(['Ana Ruiz', 'Bo Chen']);
    const box = await open();
    const key = { code: box.code };
    await editSend(
      t.db,
      userId,
      key,
      { draftId: drafts[1]!.id, body: 'Hi Bo, my own words.', subject: 'Hello' },
      at.now,
    );
    await expect(
      editSend(t.db, userId, key, { draftId: crypto.randomUUID(), body: 'x' }, at.now),
    ).rejects.toMatchObject({ code: 'send_closed' });
    const r = await pressSend(s, userId, key, { via: 'chat' });
    expect(r.results.map((x) => x.status)).toEqual(['sent', 'sent']);
    const [d] = await t.db.sql<{ body: string; subject: string; status: string }>`
      select body, subject, status from orbit.drafts where id = ${drafts[1]!.id}::uuid`;
    expect(d).toMatchObject({ body: 'Hi Bo, my own words.', subject: 'Hello', status: 'sent' });
    expect(sends(net)).toHaveLength(2);
    await expect(
      editSend(t.db, userId, key, { draftId: drafts[1]!.id, body: 'too late' }, at.now),
    ).rejects.toMatchObject({ code: 'send_closed' });
  });

  it('keeps the rules of the app: one person who asked not to be contacted stops nobody else', async () => {
    const { net, userId, s, drafts, open } = await setup(['Ana Ruiz', 'Bo Chen']);
    const box = await open();
    await t.db.sql`update orbit.people set do_not_contact = true where id = ${drafts[0]!.personId}::uuid`;
    const r = await pressSend(s, userId, { code: box.code }, { via: 'chat' });
    expect(r.results[0]).toMatchObject({ status: 'refused', error: 'do_not_contact' });
    expect(r.results[1]).toMatchObject({ status: 'sent' });
    expect(sends(net)).toHaveLength(1);
  });

  it('says why a message was stopped right before it went, as the app does', async () => {
    const { net, userId, s, drafts, open } = await setup(['Ana Ruiz']);
    // three already, and no answer to any
    for (let i = 0; i < 3; i++)
      await t.db.sql`
        insert into orbit.drafts (user_id, person_id, channel, kind, subject, body, status, sent_at)
        values (${userId}::uuid, ${drafts[0]!.personId}::uuid, 'gmail', 'bump', 'x', ${`earlier ${i}`}, 'sent', now())`;
    const box = await open();
    const r = await pressSend(s, userId, { code: box.code }, { via: 'chat' });
    expect(r.results[0]).toMatchObject({ status: 'failed', error: 'unanswered_limit' });
    expect(r.results[0]!.message).toMatch(/three times without an answer/);
    expect(sends(net)).toHaveLength(0);
  });

  it('answers a batch at once and goes on behind it', async () => {
    const { net, userId, s, at, open } = await setup(['Ana Ruiz', 'Bo Chen', 'Cy Diaz']);
    const box = await open();
    const later: Promise<unknown>[] = [];
    const r = await pressSend(
      s,
      userId,
      { code: box.code },
      { via: 'chat', behind: (p) => void later.push(p) },
    );
    expect(r.state).toBe('sending');
    await Promise.all(later);
    const done = await getSend(t.db, userId, { code: box.code }, at.now);
    expect(done.state).toBe('done');
    expect(done.results).toHaveLength(3);
    expect(sends(net)).toHaveLength(3);
  });

  it('holds what passes the safe amount for today, and sends it only on a second, separate press', async () => {
    const { net, userId, s, open } = await setup(['Ana Ruiz', 'Bo Chen']);
    const { personId: earlier } = await draft(userId, 'Dee Park');
    for (let i = 0; i < 14; i++)
      await t.db.sql`
        insert into orbit.drafts (user_id, person_id, channel, kind, subject, body, status, sent_at)
        values (${userId}::uuid, ${earlier}::uuid, 'gmail', 'reply', 'x', ${`earlier ${i}`}, 'sent', now())`;
    const box = await open();
    const first = await pressSend(s, userId, { code: box.code }, { via: 'chat' });
    expect(first.results).toMatchObject([{ status: 'sent' }, { status: 'failed', past: true }]);
    expect(first.results[1]!.message).toMatch(/as many emails as Orbit allows/);
    // pressing the same button again changes nothing
    expect((await pressSend(s, userId, { code: box.code }, { via: 'chat' })).results).toEqual(first.results);
    expect(sends(net)).toHaveLength(1);
    const go = () => pressSend(s, userId, { code: box.code }, { via: 'chat', pastSafe: true });
    await Promise.all([go(), go()]);
    expect((await go()).results.map((x) => x.status)).toEqual(['sent', 'sent']);
    expect(sends(net)).toHaveLength(2);
  });

  it('picks a stopped batch up where it was, and sends nobody twice', async () => {
    const { net, userId, s, at, drafts, open } = await setup(['Ana Ruiz', 'Bo Chen']);
    const box = await open();
    // the server claimed the box, sent the first message and died
    await pressSend(s, userId, { code: box.code }, { via: 'chat', behind: (p) => void p.catch(() => {}) });
    await new Promise((r) => setTimeout(r, 1500));
    await t.db.sql`
      update orbit_private.connect_sends set state = 'sending', finished_at = null,
             results = ${JSON.stringify([{ draftId: drafts[0]!.id, status: 'sent' }])}::jsonb
       where id = ${box.id}::uuid`;
    const before = sends(net).length;
    expect((await pollSend(s, userId, { code: box.code })).state).toBe('sending');
    at.now = new Date(at.now.getTime() + 2 * MIN);
    const r = await pollSend(s, userId, { code: box.code });
    expect(r.state).toBe('done');
    expect(r.results.map((x) => x.status)).toEqual(['sent', 'sent']);
    expect(sends(net)).toHaveLength(before);
  });

  it('goes on with a stopped batch nobody is watching, and never retries what may have gone', async () => {
    const pressed = new Date(Date.now() - 2 * MIN);
    const { net, userId, s, at, drafts, open } = await setup(['Ana Ruiz', 'Bo Chen', 'Cy Diaz'], pressed);
    const box = await open();
    await t.db.sql`
      update orbit_private.connect_sends
         set state = 'sending', approved_at = ${at.now}::timestamptz, progress_at = ${at.now}::timestamptz
       where id = ${box.id}::uuid`;
    // the first went to Gmail and the answer was lost
    await t.db.sql`
      update orbit.drafts set status = 'failed', error = 'gmail_unconfirmed' where id = ${drafts[0]!.id}::uuid`;
    const work: Promise<unknown>[] = [];
    expect(await resumeStalled(s, (p) => void work.push(p))).toBe(0);
    at.now = new Date(at.now.getTime() + 2 * MIN);
    expect(await resumeStalled(s, (p) => void work.push(p))).toBeGreaterThan(0);
    await Promise.all(work);
    const done = await getSend(t.db, userId, { id: box.id }, at.now);
    expect(done.state).toBe('done');
    expect(done.results.map((x) => x.status)).toEqual(['failed', 'sent', 'sent']);
    expect(sends(net)).toHaveLength(2);
  });

  it('sends later only email, and only for members', async () => {
    const { userId, s, at, drafts, net } = await setup(['Ana Ruiz']);
    const sendAt = new Date(at.now.getTime() + 24 * 60 * MIN);
    const a = { userId, draftIds: [drafts[0]!.id], sendAt, now: at.now };
    await expect(openSend(t.db, { ...a, member: false })).rejects.toMatchObject({
      code: 'membership_required',
    });
    const box = await openSend(t.db, { ...a, member: true });
    const r = await pressSend(s, userId, { code: box.code }, { via: 'chat' });
    expect(r.results).toEqual([{ draftId: drafts[0]!.id, status: 'scheduled' }]);
    expect(sends(net)).toHaveLength(0);
  });

  it('can be approved on the Orbit site, by the signed-in student only', async () => {
    const { net, token, open } = await setup(['Ana Ruiz']);
    const other = await signedInUser(t);
    const call = api(t, net);
    const box = await open();
    const seen = await call<{ state: string; cards: { name: string; about: string }[] }>(
      '/connect/sends/get',
      token,
      { id: box.id },
    );
    expect(seen.body).toMatchObject({
      state: 'open',
      cards: [{ name: 'Ana Ruiz', about: 'Recruiter, Stripe' }],
    });
    expect(JSON.stringify(seen.body)).not.toContain(box.code);
    expect((await call('/connect/sends/approve', other.token, { id: box.id })).status).toBe(404);
    const r = await call<{ results: { status: string }[] }>('/connect/sends/approve', token, { id: box.id });
    expect(r.body.results[0]!.status).toBe('sent');
    expect(sends(net)).toHaveLength(1);
  });

  it('never opens for another student’s draft or one already sent', async () => {
    const a = await setup(['Ana Ruiz']);
    const b = await setup(['Bo Chen']);
    await expect(
      openSend(t.db, { userId: a.userId, draftIds: [b.drafts[0]!.id], member: true, now: a.at.now }),
    ).rejects.toMatchObject({ status: 404 });
    const box = await a.open();
    await pressSend(a.s, a.userId, { code: box.code }, { via: 'chat' });
    await expect(a.open()).rejects.toMatchObject({ code: 'not_sendable' });
  });
});
