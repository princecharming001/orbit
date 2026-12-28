/**
 * The Chrome extension's own sign-in, the import it sends and taking it out again (orbit-api/routes/extension.ts,
 * orbit-worker/handlers/linkedinExtension.ts), and the free tier. Nobody is a member here unless a test says so, and
 * no test may reach outside: the network refuses every call.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { extensionImporting, readerSettings } from '../../functions/_shared/extension.ts';
import { importStage } from '../../functions/_shared/friends/network.ts';
import { FREE_ROUTES, FREE_TIER_ROUTES, freeTierRoute, ROUTES } from '../../functions/orbit-api/api.ts';
import { defaultHandlers, runTick } from '../../functions/orbit-worker/worker.ts';
import { addPerson, signedInUser } from '../helpers/agents.ts';
import { drain, EXTENSION_ORIGIN, extensionApi, memberId, paired } from '../helpers/extension.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb(undefined, { members: false });
});
afterAll(async () => {
  await t.pg.close();
});
beforeEach(async () => {
  for (const q of ['sync', 'score', 'send', 'classify', 'import', 'extension', 'cadence', 'enrich'])
    await t.pg.exec(`delete from pgmq.q_orbit_${q};`);
  await t.pg.exec('delete from orbit.job_runs;');
});

const join = (userId: string) =>
  t.db.sql`insert into orbit.memberships (user_id, status) values (${userId}::uuid, 'paid')`;
const person = (n: number, over: Record<string, unknown> = {}) => ({
  memberId: memberId(n),
  slug: `person-${n}`,
  firstName: `First${n}`,
  lastName: `Last${n}`,
  headline: `Engineer at Company${n}`,
  photoUrl: 'https://media.licdn.com/dms/image/x.jpg',
  connectedAt: '2025-03-01T00:00:00.000Z',
  ...over,
});
const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => person(from + i));
const self = { memberId: memberId('me1'), slug: 'maya-rivera', name: 'Maya Rivera' };
const people = (userId: string) =>
  t.db.sql<{ id: string; display_name: string }>`
    select id, display_name from orbit.people where user_id = ${userId}::uuid and not is_self and deleted_at is null
     order by display_name`;

describe('the code and the token', () => {
  it('a code works once, for two minutes, and gives a token kept only as a hash', async () => {
    let now = new Date();
    const { call } = extensionApi(t, { now: () => now });
    const u = await signedInUser(t);
    const p = await call<{ code: string; expiresAt: string }>('/extension/pair', u.token, {});
    expect(p.status).toBe(200);
    expect(Date.parse(p.body.expiresAt) - now.getTime()).toBe(120_000);
    const swap = (code: string) =>
      call<{ token: string; userId: string }>('/extension/token', undefined, { code, version: '1.0.0' });
    const got = await swap(p.body.code);
    expect(got.status).toBe(200);
    expect(got.body.userId).toBe(u.userId);
    expect(got.body.token).toMatch(/^oext_[\w-]{40,}$/);
    const rows = await t.db.sql<{ token_hash: string; version: string }>`
      select token_hash, version from orbit.extension_tokens where user_id = ${u.userId}::uuid`;
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(got.body.token);
    // again
    expect((await swap(p.body.code)).body.error!.code).toBe('bad_code');
    // too late
    const late = (await call<{ code: string }>('/extension/pair', u.token, {})).body.code;
    now = new Date(now.getTime() + 121_000);
    expect((await swap(late)).status).toBe(400);
  });

  it('an extension code never signs in to the web app, and a sign-in code never becomes a token', async () => {
    const { call } = extensionApi(t);
    const u = await signedInUser(t);
    const code = (await call<{ code: string }>('/extension/pair', u.token, {})).body.code;
    const web = await call('/auth/exchange', undefined, { code });
    expect(web.status).toBeGreaterThanOrEqual(400);
    const [col] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.login_codes where user_id = ${u.userId}::uuid`;
    expect(col!.n).toBe(0);
    await t.db.sql`
      insert into orbit.login_codes (code_hash, user_id, expires_at)
      values (encode(sha256('web-code'::bytea), 'hex'), ${u.userId}::uuid, now() + interval '1 minute')`;
    expect((await call('/extension/token', undefined, { code: 'web-code', version: '1' })).status).toBe(400);
  });

  it('the token opens /extension/* and no other route; the session opens only pair, remove and keep there', async () => {
    const { call } = extensionApi(t, {
      api: { freeTier: true },
      limits: { ipPerMinute: 100_000, userPerMinute: 100_000, userPerDay: 100_000 },
    });
    const u = await paired(t, call);
    await join(u.userId);
    expect((await call('/extension/state', u.ext)).status).toBe(200);
    for (const [path, r] of Object.entries(ROUTES)) {
      if (r.auth !== true) continue;
      const method = r.method.split('|')[0]!;
      const got = await call(path, u.ext, method === 'GET' ? undefined : {}, { method });
      expect([path, got.status]).toEqual([path, 401]);
    }
    for (const path of ['/extension/state', '/extension/connections', '/extension/lookup', '/extension/ask'])
      expect((await call(path, u.token, path.endsWith('state') ? undefined : {})).status, path).toBe(401);
    expect((await call('/extension/signout', u.token, {})).status).toBe(401);
    expect((await call('/extension/state', undefined)).status).toBe(401);
    expect((await call('/extension/pair', u.ext, {})).status).toBe(401);
    expect((await call('/extension/keep', u.ext, { personIds: [] })).status).toBe(401);
    expect((await call('/extension/keep', u.token, { personIds: [] })).body).toEqual({ kept: 0 });
    expect((await call('/extension/remove', u.token, {})).body).toEqual({ removed: 0 });
    // what the web app asks is there for someone who has not paid
    for (const path of ['/extension/pair', '/extension/remove', '/extension/keep'])
      expect([path, FREE_ROUTES.has(path)]).toEqual([path, true]);
  });

  it('signs out at once, ends after 90 days unused, and writes its last use once a day', async () => {
    let now = new Date();
    const { call } = extensionApi(t, { now: () => now });
    const u = await paired(t, call);
    const used = async () =>
      (
        await t.db.sql<{ at: Date | null }>`
          select last_used_at as at from orbit.extension_tokens where user_id = ${u.userId}::uuid order by created_at`
      )[0]!.at;
    await call('/extension/state', u.ext);
    expect(await used()).toBeNull();
    now = new Date(now.getTime() + 2 * 86_400_000);
    await call('/extension/state', u.ext);
    const first = await used();
    expect(new Date(first!).getTime()).toBe(now.getTime());
    now = new Date(now.getTime() + 3_600_000);
    await call('/extension/state', u.ext);
    expect(await used()).toEqual(first);
    now = new Date(now.getTime() + 91 * 86_400_000);
    expect((await call('/extension/state', u.ext)).status).toBe(401);

    now = new Date();
    const v = await paired(t, call);
    const out = await call('/extension/signout', v.ext, {});
    expect(out.status).toBe(204);
    expect((await call('/extension/state', v.ext)).status).toBe(401);
  });

  it('the account’s export names the Chromes signed in, never what they hold', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    const r = await call<{ data: Record<string, Record<string, unknown>[]> }>('/account/export', u.token, {});
    expect(r.status).toBe(200);
    expect(r.body.data.extension_tokens).toHaveLength(1);
    expect(r.body.data.extension_tokens![0]).not.toHaveProperty('token_hash');
    expect(r.body.data).not.toHaveProperty('extension_codes');
  });

  it('the token of a deleted account is nothing', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    await t.db.sql`update orbit.users set deleted_at = now() where id = ${u.userId}::uuid`;
    expect((await call('/extension/state', u.ext)).status).toBe(401);
  });

  it('ten codes a day, and a campus behind one address can sign in at once', async () => {
    // one still minute, ahead of the real clock: the database drops the counts of a minute that has passed
    const at = new Date(Date.now() + 3_600_000);
    const { call } = extensionApi(t, {
      now: () => at,
      limits: { ipPerMinute: 1000, userPerMinute: 1000, userPerDay: 1000 },
    });
    const statuses: number[] = [];
    for (let i = 0; i < 121; i++)
      statuses.push((await call('/extension/token', undefined, { code: 'nothing', version: '1' })).status);
    expect(statuses.slice(0, 120).every((s) => s === 400)).toBe(true);
    expect(statuses[120]).toBe(429);
  });
});

describe('origins', () => {
  it('Orbit’s extension is let in on /extension/* alone, preflight included', async () => {
    const { call, handler } = extensionApi(t);
    const u = await paired(t, call);
    const ok = await call('/extension/state', u.ext, undefined, { origin: EXTENSION_ORIGIN });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('access-control-allow-origin')).toBe(EXTENSION_ORIGIN);
    const pre = (path: string, origin: string) =>
      handler(
        new Request(`https://ref.supabase.co/functions/v1/orbit-api${path}`, {
          method: 'OPTIONS',
          headers: { origin, 'access-control-request-method': 'POST' },
        }),
      );
    expect(
      (await pre('/extension/lookup', EXTENSION_ORIGIN)).headers.get('access-control-allow-origin'),
    ).toBe(EXTENSION_ORIGIN);
    const other = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    for (const [path, origin] of [
      ['/friends', EXTENSION_ORIGIN],
      ['/auth/me', EXTENSION_ORIGIN],
      ['/extension/state', other],
    ] as const) {
      expect((await pre(path, origin)).headers.get('access-control-allow-origin'), path).toBeNull();
      expect((await call(path, u.token, undefined, { origin })).status, path).toBe(403);
    }
  });
});

describe('the import', () => {
  it('files connections for someone without a membership, scores them, and says where things stand', async () => {
    const { call, net } = extensionApi(t);
    const u = await paired(t, call);
    const post = (b: Record<string, unknown>) =>
      call<{ queued: number; known: number }>('/extension/connections', u.ext, {
        runId: 'run-one-1',
        mode: 'full',
        ...b,
      });
    expect((await post({ self, connections: range(1, 100) })).body).toEqual({ queued: 100, known: 0 });
    // the same post again (an answer lost on the way) is one post
    expect((await post({ self, connections: range(1, 100) })).body.queued).toBe(0);
    type State = {
      network: { connections: number; from: string | null; waiting: number; lastImportAt?: string };
    };
    expect((await call<State>('/extension/state', u.ext)).body.network).toEqual({
      connections: 0,
      from: 'extension',
      waiting: 100,
      imported: true,
    });
    expect((await post({ connections: range(101, 5), done: true })).body.queued).toBe(5);
    await drain(t);
    const s = (await call<State>('/extension/state', u.ext)).body.network;
    expect(s).toMatchObject({ connections: 105, from: 'extension', waiting: 0 });
    expect(s.lastImportAt).toBeTruthy();
    expect(await people(u.userId)).toHaveLength(105);
    const runs = await t.db.sql<{ kind: string; status: string }>`
      select distinct kind, status from orbit.job_runs where user_id = ${u.userId}::uuid`;
    expect(runs).toContainEqual({ kind: 'sync.linkedin.extension', status: 'ok' });
    expect(runs).toContainEqual({ kind: 'score.person', status: 'ok' });
    expect(runs).toContainEqual({ kind: 'score.user', status: 'ok' });
    expect(runs.filter((r) => r.status !== 'ok')).toEqual([]);
    // the student's own row carries their LinkedIn, and nothing says a LinkedIn that can send is connected
    const [me] = await t.db.sql<{ m: string; s: string }>`
      select linkedin_member_id as m, linkedin_slug as s from orbit.people where user_id = ${u.userId}::uuid and is_self`;
    expect(me).toEqual({ m: self.memberId, s: self.slug });
    const accounts = await t.db.sql<{ provider: string }>`
      select provider from orbit.integration_accounts where user_id = ${u.userId}::uuid and provider like 'linkedin%'`;
    expect(accounts).toEqual([{ provider: 'linkedin_extension' }]);
    const [st] = await t.db.sql<{ stage: string; at: string }>`
      select sync_state->'linkedin'->>'stage' as stage, sync_state->'linkedin'->>'syncedAt' as at
        from orbit.integration_accounts where user_id = ${u.userId}::uuid and provider = 'linkedin_extension'`;
    expect(st!.stage).toBe('done');
    expect(st!.at).toBeTruthy();
    // an update sees that it knows them all
    const again = await call<{ known: number }>('/extension/connections', u.ext, {
      runId: 'run-two-2',
      mode: 'update',
      self,
      connections: range(1, 40),
    });
    expect(again.body.known).toBe(40);
    expect(net.calls).toEqual([]);
  });

  it('refuses another LinkedIn than the first, or than the one connected to Orbit', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    const other = { memberId: memberId('me2') };
    const run = (runId: string, who: unknown) =>
      call('/extension/connections', u.ext, { runId, mode: 'update', self: who, connections: range(1, 1) });
    expect((await run('run-aaaa', self)).status).toBe(200);
    const no = await run('run-bbbb', other);
    expect([no.status, no.body.error!.code]).toEqual([409, 'other_linkedin']);
    expect((await run('run-cccc', undefined)).status).toBe(400);

    const v = await paired(t, call);
    await t.db.sql`
      insert into orbit.integration_accounts (user_id, provider, status, external_account_id, sync_state)
      values (${v.userId}::uuid, 'linkedin', 'active', 'acc', ${{ linkedin: { selfMemberId: other.memberId } }}::jsonb)`;
    const w = await call('/extension/connections', v.ext, {
      runId: 'run-dddd',
      mode: 'full',
      self,
      connections: [],
      done: true,
    });
    expect(w.body.error!.code).toBe('other_linkedin');
    const left = await t.db.sql`
      select 1 from orbit.integration_accounts where user_id = ${v.userId}::uuid and provider = 'linkedin_extension'`;
    expect(left).toEqual([]);
  });

  it('checks every value, and keeps no address but LinkedIn’s own for a photo', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    const post = (b: Record<string, unknown>) =>
      call('/extension/connections', u.ext, {
        runId: 'run-check',
        mode: 'full',
        self,
        connections: [],
        ...b,
      });
    expect((await post({ connections: range(1, 101) })).status).toBe(400);
    expect((await post({ connections: [person(1, { memberId: 'nope' })] })).status).toBe(400);
    expect((await post({ connections: [person(1, { slug: 'a/../b' })] })).status).toBe(400);
    expect((await post({ connections: [person(1, { firstName: 5 })] })).status).toBe(400);
    expect((await post({ mode: 'other' })).status).toBe(400);
    expect((await post({ runId: '<x>' })).status).toBe(400);
    expect((await post({ connections: [person(1, { headline: 'x'.repeat(300_000) })] })).status).toBe(413);
    // one odd row is left out; the rest of the batch is filed
    const mixed = await post({
      connections: [
        person(11),
        person(12, { memberId: 'nope' }),
        person(13, { slug: 'a/../b' }),
        person(14, { firstName: 5 }),
        null,
        person(15),
      ],
    });
    expect([mixed.status, mixed.body]).toEqual([200, { queued: 2, known: 0 }]);
    await t.pg.exec('delete from pgmq.q_orbit_extension');
    const ok = await post({
      connections: [
        person(1, { photoUrl: 'https://evil.example/licdn.com/x.jpg', headline: 'y'.repeat(900) }),
        person(2, { photoUrl: 'https://media.licdn.com.evil.example/x.jpg' }),
        person(3),
        person(4, { firstName: '', lastName: ' ' }),
        person(5, { memberId: self.memberId }),
      ],
    });
    expect(ok.body).toEqual({ queued: 3, known: 0 });
    const [m] = await t.db.sql<{ c: { photoUrl?: string; headline: string }[] }>`
      select message->'payload'->'connections' as c from pgmq.q_orbit_extension
       where message->>'userId' = ${u.userId}`;
    expect(m!.c.map((c) => c.photoUrl)).toEqual([
      undefined,
      undefined,
      'https://media.licdn.com/dms/image/x.jpg',
    ]);
    expect(m!.c[0]!.headline).toHaveLength(400);
  });

  it('three whole runs a day, going on with one is not another; and the owner can stop them all', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    const run = (c: typeof call, runId: string, n: number) =>
      c('/extension/connections', u.ext, { runId, mode: 'full', self, connections: range(n, 1) });
    for (const [i, id] of ['full-1', 'full-2', 'full-3'].entries())
      expect((await run(call, id, i + 1)).status).toBe(200);
    expect((await run(call, 'full-3', 9)).status).toBe(200);
    expect((await run(call, 'full-4', 10)).status).toBe(429);
    expect((await run(call, 'full-1', 11)).status).toBe(200);

    const off = extensionApi(t, { api: { extensionReader: '{"on":false}' } });
    const no = await run(off.call, 'full-3', 12);
    expect([no.status, no.body.error!.code]).toEqual([409, 'import_off']);
    const stored = extensionApi(t, {
      secret: async (n) => (n === 'ORBIT_EXTENSION_READER' ? '{"gapMs":[1,2],"batch":500}' : undefined),
    });
    const s = await stored.call<{ reader: unknown }>('/extension/state', u.ext);
    expect(s.body.reader).toEqual({ on: true, gapMs: [2000, 2000], batch: 40, max: 10_000 });
    expect(readerSettings('not json').on).toBe(true);
  });

  it('a 429 says whether to wait a minute or until tomorrow, and the extension may read it', async () => {
    // one moment throughout, so every post falls in the same minute
    // a minute ahead: the database drops a minute's count when the real minute ends, and a slow run may cross it
    const at = new Date(Date.now() + 60_000);
    const { call } = extensionApi(t, { now: () => at });
    const said = (r: { status: number; headers: Headers }) => [
      r.status,
      r.headers.get('x-orbit-limit'),
      r.headers.get('retry-after'),
    ];
    const post = (c: typeof call, ext: string, runId: string, connections: unknown[] = []) =>
      c(
        '/extension/connections',
        ext,
        { runId, mode: 'full', self, connections },
        { origin: EXTENSION_ORIGIN },
      );
    const u = await paired(t, call);
    for (let i = 0; i < 30; i++) expect((await post(call, u.ext, 'run-many')).status).toBe(200);
    const over = await post(call, u.ext, 'run-many');
    expect(said(over)).toEqual([429, 'minute', '30']);
    expect(over.headers.get('access-control-allow-origin')).toBe(EXTENSION_ORIGIN);
    const readable = over.headers.get('access-control-expose-headers')!.split(', ');
    expect(readable).toEqual(expect.arrayContaining(['x-orbit-limit', 'retry-after']));

    // the day's posts, the day's whole runs, and the day's people are all over until tomorrow
    const v = await paired(t, call);
    const direct = extensionApi(t, {
      take: async (bs) => {
        const b = bs.find((x) => x.key.includes('ext:post') && !x.key.includes(':min:'));
        return b ? { allowed: false, over: b.key } : { allowed: true };
      },
    });
    expect(said(await post(direct.call, v.ext, 'run-day'))).toEqual([429, 'day', null]);
    for (const id of ['full-a', 'full-b', 'full-c']) expect((await post(call, v.ext, id)).status).toBe(200);
    expect(said(await post(call, v.ext, 'full-d'))).toEqual([429, 'day', null]);
    await t.db.sql`
      update orbit.integration_accounts
         set sync_state = jsonb_set(sync_state, '{linkedin,dayPeople}', '29999'::jsonb)
       where user_id = ${v.userId}::uuid and provider = 'linkedin_extension'`;
    expect(said(await post(call, v.ext, 'full-c', range(1, 2)))).toEqual([429, 'day', null]);
    expect((await post(call, v.ext, 'full-c', range(1, 1))).status).toBe(200);
  });

  it('reads as importing while posts come, and not after an hour of silence', () => {
    const at = Date.parse('2026-12-28T10:00:00Z');
    const running = { stage: 'relations', postedAt: '2026-12-28T09:30:00Z' };
    expect(extensionImporting(running, at)).toBe(true);
    expect(extensionImporting(running, at + 3_600_000)).toBe(false);
    expect(extensionImporting({ ...running, syncedAt: 'x' }, at)).toBe(false);
    expect(extensionImporting(undefined, at)).toBe(false);
    expect(
      importStage([
        {
          provider: 'linkedin_extension',
          status: 'active',
          sync_state: { linkedin: { stage: 'relations', postedAt: new Date().toISOString() } },
        } as never,
      ]),
    ).toBe('running');
  });

  it('two students with the same connections never cross', async () => {
    const { call } = extensionApi(t);
    const a = await paired(t, call, 'Ana');
    const b = await paired(t, call, 'Ben');
    for (const [u, me] of [
      [a, memberId('ana')],
      [b, memberId('ben')],
    ] as const)
      await call('/extension/connections', u.ext, {
        runId: 'run-same-id',
        mode: 'full',
        self: { memberId: me },
        connections: range(1, u === a ? 3 : 2),
        done: true,
      });
    await drain(t);
    expect(await people(a.userId)).toHaveLength(3);
    expect(await people(b.userId)).toHaveLength(2);
    expect((await call('/extension/remove', b.ext, {})).body).toEqual({ removed: 2 });
    expect(await people(a.userId)).toHaveLength(3);
    expect((await call('/extension/state', a.ext)).status).toBe(200);
  });

  it('a lapsed member with no import still gets no scoring', async () => {
    const u = await signedInUser(t);
    await t.db
      .sql`select pgmq.send('orbit_score', ${JSON.stringify({ kind: 'score.user', userId: u.userId, payload: {} })}::jsonb)`;
    await drain(t);
    const [r] = await t.db.sql<{
      error: string;
    }>`select error from orbit.job_runs where user_id = ${u.userId}::uuid`;
    expect(r!.error).toBe('not_member');
  });
});

describe('taking it out', () => {
  it('deletes who only the extension brought, and keeps whoever anything else holds', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    const csv = await addPerson(t, u.userId, {
      name: 'First1 Last1',
      linkedinUrl: 'https://www.linkedin.com/in/person-1',
      memberId: memberId(1),
    });
    await call('/extension/connections', u.ext, {
      runId: 'run-remove',
      mode: 'full',
      self,
      connections: range(1, 6),
      done: true,
    });
    await drain(t);
    const byName = new Map((await people(u.userId)).map((p) => [p.display_name, p.id]));
    expect(byName.size).toBe(6);
    expect(byName.get('First1 Last1')).toBe(csv);
    await t.db.sql`insert into orbit.notes (user_id, source, occurred_at, raw_text, person_ids) values
      (${u.userId}::uuid, 'manual', now(), 'met at the fair', ${[byName.get('First2 Last2')!]}::uuid[])`;
    await t.db.sql`update orbit.people set sources = sources || '{gmail}'::text[]
                    where id = ${byName.get('First3 Last3')!}::uuid`;
    await t.db.sql`update orbit.people set tags = '{mentor}' where id = ${byName.get('First4 Last4')!}::uuid`;
    // more still waiting when it is taken out
    await call('/extension/connections', u.ext, {
      runId: 'run-remove',
      mode: 'full',
      connections: range(50, 3),
    });
    const gone = await call<{ removed: number }>('/extension/remove', u.ext, {});
    expect(gone.body).toEqual({ removed: 2 });
    await drain(t);
    expect((await people(u.userId)).map((p) => p.display_name)).toEqual([
      'First1 Last1',
      'First2 Last2',
      'First3 Last3',
      'First4 Last4',
    ]);
    // the browser hears of each, the token is over, and so is the account row
    const told = await t.db.sql<{ target_id: string }>`
      select target_id from orbit.audit_log where user_id = ${u.userId}::uuid and action = 'sync.delete'`;
    expect(told.map((r) => r.target_id).sort()).toEqual(
      [byName.get('First5 Last5')!, byName.get('First6 Last6')!].sort(),
    );
    expect((await call('/extension/state', u.ext)).status).toBe(401);
    const [me] = await t.db.sql<{ m: string | null }>`
      select linkedin_member_id as m from orbit.people where user_id = ${u.userId}::uuid and is_self`;
    expect(me!.m).toBeNull();
    expect(
      await t.db.sql`select 1 from orbit.integration_accounts where user_id = ${u.userId}::uuid
                        and provider = 'linkedin_extension'`,
    ).toEqual([]);
  });

  it('/extension/state says whether an import is held: from the first accepted post until it is taken out', async () => {
    const { call } = extensionApi(t);
    const imported = async (ext: string) =>
      (await call<{ network: { imported?: boolean } }>('/extension/state', ext)).body.network.imported;
    const post = (ext: string, runId: string, over: Record<string, unknown> = {}) =>
      call('/extension/connections', ext, { runId, mode: 'full', self, connections: range(1, 2), ...over });
    // removing ends the token, so the student signs the extension in again
    const again = async (token: string) => {
      const { code } = (await call<{ code: string }>('/extension/pair', token, {})).body;
      return (await call<{ token: string }>('/extension/token', undefined, { code, version: '1.0.0' })).body
        .token;
    };
    const u = await paired(t, call);
    expect(await imported(u.ext)).toBe(false);
    // a refused post holds nothing
    expect((await post(u.ext, 'run-held-0', { self: undefined })).status).toBe(400);
    expect(await imported(u.ext)).toBe(false);
    // accepted, and still waiting in the queue
    expect((await post(u.ext, 'run-held-1')).status).toBe(200);
    expect(await imported(u.ext)).toBe(true);
    await call('/extension/remove', u.ext, {});
    const ext = await again(u.token);
    expect(await imported(ext)).toBe(false);
    // what was waiting does not bring it back
    await drain(t);
    expect(await imported(ext)).toBe(false);
    expect((await post(ext, 'run-held-2')).body).toMatchObject({ queued: 2 });
    expect(await imported(ext)).toBe(true);
    await drain(t);
    expect(await imported(ext)).toBe(true);

    // a connected LinkedIn alone is not an import of the extension's; with one, it is
    const v = await paired(t, call);
    await t.db.sql`
      insert into orbit.integration_accounts (user_id, provider, status, external_account_id, last_synced_at)
      values (${v.userId}::uuid, 'linkedin', 'active', 'acc-held', now())`;
    expect(await imported(v.ext)).toBe(false);
    expect((await post(v.ext, 'run-held-3')).status).toBe(200);
    const s = (await call<{ network: object }>('/extension/state', v.ext)).body.network;
    expect(s).toMatchObject({ from: 'linkedin', imported: true });
  });

  it('leaves whoever the web app says LinkedIn’s own file holds too', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    const other = await paired(t, call);
    for (const who of [u, other])
      await call('/extension/connections', who.ext, {
        runId: 'run-keep-1',
        mode: 'full',
        self,
        connections: range(1, 3),
        done: true,
      });
    await drain(t);
    const mine = await people(u.userId);
    const theirs = await people(other.userId);
    const keep = (personIds: unknown) => call('/extension/keep', u.token, { personIds });
    expect((await keep('all')).status).toBe(400);
    expect((await keep(['not-an-id'])).status).toBe(400);
    expect((await keep(Array.from({ length: 2001 }, () => mine[0]!.id))).status).toBe(400);
    // only the student's own count, and only once
    expect((await keep([mine[0]!.id, mine[1]!.id, theirs[0]!.id])).body).toEqual({ kept: 2 });
    expect((await keep([mine[0]!.id])).body).toEqual({ kept: 0 });
    expect((await call('/extension/remove', u.token, {})).body).toEqual({ removed: 1 });
    expect((await people(u.userId)).map((p) => p.id)).toEqual([mine[0]!.id, mine[1]!.id]);
    expect((await call('/extension/remove', other.token, {})).body).toEqual({ removed: 3 });
  });

  it('keeps whoever the student said or did something about, in every table that holds it', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    await call('/extension/connections', u.ext, {
      runId: 'run-holds-1',
      mode: 'full',
      self,
      connections: range(1, 13),
      done: true,
    });
    await drain(t);
    const id = new Map((await people(u.userId)).map((p) => [p.display_name, p.id]));
    const of = (n: number) => id.get(`First${n} Last${n}`)!;
    const me = u.userId;
    await t.db.sql`update orbit.people set relationship_type = 'mentor' where id = ${of(1)}::uuid`;
    await t.db.sql`insert into orbit.search_labels (user_id, person_id, ask_hash, ask, verdict)
                   values (${me}::uuid, ${of(2)}::uuid, 'h', 'who is in fintech', 'yes')`;
    const [a, b] = [of(3), of(4)].sort();
    await t.db
      .sql`insert into orbit.do_not_merge (user_id, person_a, person_b) values (${me}::uuid, ${a!}::uuid, ${b!}::uuid)`;
    await t.db.sql`insert into orbit.action_dismissals (user_id, person_id, action_key, kind)
                   values (${me}::uuid, ${of(5)}::uuid, 'first:x', 'email')`;
    await t.db
      .sql`insert into orbit.send_batches (user_id, person_ids) values (${me}::uuid, ${[of(6)]}::uuid[])`;
    await t.db.sql`insert into orbit.friend_invites (from_user_id, to_person_id, code, status, expires_at)
                   values (${me}::uuid, ${of(7)}::uuid, 'code-for-seven', 'pending', now() + interval '1 day')`;
    await t.db.sql`insert into orbit.facet_assertions (user_id, person_id, kind, value, positive, source)
                   values (${me}::uuid, ${of(8)}::uuid, 'place', 'Oakland', true, 'user'),
                          (${me}::uuid, ${of(9)}::uuid, 'place', 'Oakland', true, 'census')`;
    // read off a headline, or not known: nothing the student said
    await t.db.sql`update orbit.people set relationship_type = 'recruiter' where id = ${of(10)}::uuid`;
    await t.db.sql`update orbit.people set relationship_type = 'unknown' where id = ${of(11)}::uuid`;
    const [thread] = await t.db.sql<{ id: string }>`
      insert into orbit.threads (user_id, provider, external_id) values (${me}::uuid, 'gmail', 'th-cc') returning id`;
    await t.db.sql`
      insert into orbit.messages (user_id, thread_id, provider, external_id, direction, sent_at, cc_person_ids)
      values (${me}::uuid, ${thread!.id}::uuid, 'gmail', 'm-cc', 'out', now(), ${[of(12)]}::uuid[])`;
    expect((await call('/extension/remove', u.token, {})).body).toEqual({ removed: 4 });
    const left = (await people(me)).map((p) => p.id).sort();
    expect(left).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 12].map(of).sort());
  });

  it('a remove while a post is being filed leaves nobody behind', async () => {
    const { call } = extensionApi(t);
    const post = (ext: string) =>
      call('/extension/connections', ext, {
        runId: 'run-race-1',
        mode: 'full',
        self,
        connections: range(1, 5),
        done: true,
      });
    const nobody = async (userId: string) => {
      expect(await people(userId)).toEqual([]);
      const [me] = await t.db.sql<{ m: string | null }>`
        select linkedin_member_id as m from orbit.people where user_id = ${userId}::uuid and is_self`;
      expect(me?.m ?? null).toBeNull();
      expect(await t.db.sql`select 1 from orbit.extension_people where user_id = ${userId}::uuid`).toEqual(
        [],
      );
    };
    // the worst moment: the job has read that the import stands, and has not begun to file
    const u = await paired(t, call);
    await post(u.ext);
    let removed = false;
    const db: typeof t.db = {
      sql: (s, ...v) => t.db.sql(s, ...v),
      query: (q, p) => t.db.query(q, p),
      begin: async (fn) => {
        if (!removed) {
          removed = true;
          expect((await call('/extension/remove', u.token, {})).body).toEqual({ removed: 0 });
        }
        return t.db.begin(fn);
      },
    };
    await runTick({ db, handlers: defaultHandlers({}), queues: ['orbit_extension'] });
    expect(removed).toBe(true);
    await nobody(u.userId);
    const [run] = await t.db.sql<{ status: string; error: string }>`
      select status, error from orbit.job_runs where user_id = ${u.userId}::uuid and kind = 'sync.linkedin.extension'`;
    expect(run).toEqual({ status: 'skipped', error: 'removed' });
    // and side by side, whichever is first
    const v = await paired(t, call);
    await post(v.ext);
    await Promise.all([
      runTick({ db: t.db, handlers: defaultHandlers({}), queues: ['orbit_extension'] }),
      call('/extension/remove', v.token, {}),
    ]);
    await nobody(v.userId);
  });

  it('one student’s big import never keeps another’s waiting, nor anyone’s daily sync', async () => {
    const { call } = extensionApi(t);
    const big = await paired(t, call, 'Big');
    const small = await paired(t, call, 'Small');
    const post = (ext: string, n: number) =>
      call('/extension/connections', ext, {
        runId: 'run-fair-1',
        mode: 'full',
        self,
        connections: [person(n)],
      });
    for (let i = 1; i <= 6; i++) await post(big.ext, i);
    await post(small.ext, 1);
    await post(small.ext, 2);
    expect(await t.db.sql`select 1 from pgmq.q_orbit_sync`).toEqual([]);
    expect(
      (await call<{ network: { waiting: number } }>('/extension/state', big.ext)).body.network.waiting,
    ).toBe(6);
    const tick = () => runTick({ db: t.db, handlers: defaultHandlers({}), queues: ['orbit_extension'] });
    for (let i = 0; i < 8; i++) expect((await tick()).processed).toBe(1);
    const order = await t.db.sql<{ user_id: string }>`
      select user_id from orbit.job_runs where kind = 'sync.linkedin.extension' order by id`;
    const [B, S] = [big.userId, small.userId];
    expect(order.map((r) => r.user_id)).toEqual([B, S, B, S, B, B, B, B]);
    expect((await tick()).processed).toBe(0);
  });

  it('deletes nobody when LinkedIn itself was connected too', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    await call('/extension/connections', u.ext, {
      runId: 'run-both-1',
      mode: 'full',
      self,
      connections: range(1, 2),
      done: true,
    });
    await drain(t);
    await t.db.sql`
      insert into orbit.integration_accounts (user_id, provider, status, external_account_id, last_synced_at)
      values (${u.userId}::uuid, 'linkedin', 'active', 'acc', now())`;
    expect((await call('/extension/remove', u.token, {})).body).toEqual({ removed: 0 });
    expect(await people(u.userId)).toHaveLength(2);
  });
});

describe('the rest of Orbit about it', () => {
  it('/linkedin/status and /sync/status tell the app, and LinkedIn still reads as not connected', async () => {
    const { call } = extensionApi(t);
    const u = await paired(t, call);
    await join(u.userId);
    type S = { status: string; extension: { connections: number; lastImportAt: string | null } | null };
    expect((await call<S>('/linkedin/status', u.token, {})).body.extension).toBeNull();
    await call('/extension/connections', u.ext, {
      runId: 'run-status',
      mode: 'full',
      self,
      connections: range(1, 3),
      done: true,
    });
    await drain(t);
    const li = (await call<S>('/linkedin/status', u.token, {})).body;
    expect(li.extension).toMatchObject({ connections: 3 });
    expect(li.extension!.lastImportAt).toBeTruthy();
    expect(li.status).not.toBe('active');
  });
});

describe('the free tier', () => {
  it('off, everything stays paid; on, the listed routes open, call nobody, and the app is told', async () => {
    const off = extensionApi(t);
    const on = extensionApi(t, { api: { freeTier: true } });
    const u = await signedInUser(t);
    expect((await off.call('/friends', u.token, undefined)).status).toBe(402);
    expect((await off.call('/membership', u.token, {})).body).not.toHaveProperty('freeTier');
    expect((await on.call('/membership', u.token, {})).body).toMatchObject({ member: false, freeTier: true });
    for (const path of FREE_TIER_ROUTES) {
      expect(ROUTES[path], path).toBeDefined();
      const method = ROUTES[path]!.method.split('|')[0]!;
      const r = await on.call(path, u.token, method === 'GET' ? undefined : {}, { method });
      expect([401, 402].includes(r.status) || r.status >= 500, `${path} ${r.status}`).toBe(false);
    }
    for (const path of [
      '/paths/find',
      '/friends/asks/send',
      '/search/lookup',
      '/search/read',
      '/linkedin/search',
    ]) {
      expect(ROUTES[path], path).toBeDefined();
      expect(
        (await on.call(path, u.token, {}, { method: ROUTES[path]!.method.split('|')[0] })).status,
        path,
      ).toBe(402);
    }
    const id = '00000000-0000-4000-8000-000000000000';
    expect(freeTierRoute(`/friends/shares/${id}`)).toBe(true);
    expect(freeTierRoute(`/friends/asks/${id}/respond`)).toBe(true);
    expect(freeTierRoute(`/friends/asks/${id}/send`)).toBe(false);
    expect(on.net.calls).toEqual([]);
  });

  it('an invite from someone who has not paid is a link: no mail, no LinkedIn message, no model', async () => {
    const { call, net } = extensionApi(t, { api: { freeTier: true } });
    const u = await signedInUser(t);
    const byMail = await call<{ link: string }>('/friends/invite', u.token, { email: 'new@example.com' });
    expect(byMail.status).toBe(200);
    expect(byMail.body.link).toContain('http');
    const li = await addPerson(t, u.userId, { name: 'Lee Park', memberId: memberId(7) });
    await t.db.sql`
      insert into orbit.integration_accounts (user_id, provider, status, external_account_id)
      values (${u.userId}::uuid, 'linkedin', 'active', 'acc')`;
    await call('/friends/invite', u.token, { personId: li });
    expect(net.calls).toEqual([]);
  });
});
