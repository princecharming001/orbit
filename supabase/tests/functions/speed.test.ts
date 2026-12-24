/**
 * The speed plan's server foundations: arrays read without asking the server for their types, a pull that asks only the
 * tables that changed and sends what is a moment old, a push that stores a batch together and still answers per change,
 * remembered sessions, the live channel's address, and a worker that is woken, lingers and is held to a few at once.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PG_ARRAYS, parseArray } from '../../functions/_shared/db.ts';
import { rowsJson } from '../../functions/_shared/ingest/util.ts';
import { sqlQueue } from '../../functions/_shared/queue.ts';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { createSession } from '../../functions/_shared/session.ts';
import { type ApiDeps, makeApiHandler } from '../../functions/orbit-api/api.ts';
import { PULL_TABLES } from '../../functions/orbit-api/tables.ts';
import {
  LINGER_LOOKS,
  makeWorkerHandler,
  runTick,
  TICKS_WOKEN,
} from '../../functions/orbit-worker/worker.ts';
import { freshDb, makeUser, type TestDb } from '../helpers/pglite.ts';

const SECRET = 'speed-test-secret-placeholder-0123456789';
let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const counting = () => {
  const texts: string[] = [];
  const db = {
    ...t.db,
    sql: ((s: TemplateStringsArray, ...v: unknown[]) => {
      texts.push(s.join('?'));
      return t.db.sql(s, ...v);
    }) as typeof t.db.sql,
    query: ((q: string, p?: unknown[]) => {
      texts.push(q);
      return t.db.query(q, p);
    }) as typeof t.db.query,
  };
  return { db, texts };
};
const api = (over: Partial<ApiDeps> = {}) =>
  makeApiHandler({
    env: { sessionSecret: SECRET, liveUrl: 'https://ref.supabase.co', liveKey: 'public-key' },
    db: t.db,
    take: memoryTake(),
    pullLagMs: 0,
    ...over,
  });
const post = (token: string, path: string, body: unknown = {}) =>
  new Request(`https://ref.supabase.co/functions/v1/orbit-api${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const student = async () => {
  const userId = await makeUser(t.db);
  const { accessToken } = await createSession(t.db, { secret: SECRET }, userId);
  return { userId, token: accessToken };
};
const addPerson = async (userId: string, name: string) =>
  (
    await t.db.sql<{ id: string }>`
      insert into orbit.people (user_id, display_name, name_norm)
      values (${userId}::uuid, ${name}, ${name.toLowerCase()}) returning id`
  )[0]!.id;

describe('arrays from Postgres', () => {
  it('reads quotes, commas, backslashes, nulls, nesting and bounds', () => {
    const text = PG_ARRAYS[1009]!;
    expect(parseArray('{}', text)).toEqual([]);
    expect(parseArray('{a,"b c","d,e","f\\"g","h\\\\i",NULL,"NULL",""}', text)).toEqual([
      'a',
      'b c',
      'd,e',
      'f"g',
      'h\\i',
      null,
      'NULL',
      '',
    ]);
    expect(parseArray('{{1,2},{3,4}}', PG_ARRAYS[1007]!)).toEqual([
      [1, 2],
      [3, 4],
    ]);
    expect(parseArray('[0:1]={5,6}', PG_ARRAYS[1007]!)).toEqual([5, 6]);
    expect(parseArray('{t,f}', PG_ARRAYS[1000]!)).toEqual([true, false]);
    expect(parseArray('{"{\\"a\\": 1}"}', PG_ARRAYS[3807]!)).toEqual([{ a: 1 }]);
  });

  it('knows every array type orbit has a column of', async () => {
    const rows = await t.db.sql<{ oid: number; col: string }>`
      select distinct on (a.atttypid) a.atttypid::int as oid, c.relname || '.' || a.attname as col
        from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_type y on y.oid = a.atttypid
       where c.relnamespace in ('orbit'::regnamespace, 'orbit_private'::regnamespace) and c.relkind = 'r'
         and a.attnum > 0 and not a.attisdropped and y.typcategory = 'A'`;
    expect(rows.length).toBeGreaterThan(1);
    for (const r of rows) expect(PG_ARRAYS[r.oid], r.col).toBeTypeOf('function');
  });

  it('sends rows as JSON that Postgres takes: no NUL, no half an emoji', async () => {
    const [r] = await t.db.sql<{ a: string; ids: string[] }>`
      select a, ids from jsonb_to_recordset(${rowsJson([{ a: `x\0y${'😀'.slice(0, 1)}`, ids: ['p', 'q'] }])}::jsonb)
        as r(a text, ids text[])`;
    expect(r).toEqual({ a: 'xy\uFFFD', ids: ['p', 'q'] });
  });
});

describe('/sync/pull', () => {
  type Pull = {
    changes: Record<string, { id: string }[]>;
    cursor: string;
    hasMore: boolean;
    again?: boolean;
  };
  const pullWith = async (h: ReturnType<typeof api>, token: string, cursor?: string) =>
    (await (await h(post(token, '/sync/pull', { cursor }))).json()) as Pull;

  it('asks only the tables that changed since the cursor', async () => {
    const { userId, token } = await student();
    await addPerson(userId, 'Ada One');
    const c = counting();
    const h = api({ db: c.db });
    const first = await pullWith(h, token);
    expect(first.changes.people).toHaveLength(1);
    c.texts.length = 0;
    const second = await pullWith(h, token, first.cursor);
    expect(Object.values(second.changes).flat()).toHaveLength(0);
    const asked = () => PULL_TABLES.filter((p) => c.texts.some((x) => x.includes(`from orbit.${p.table} t`)));
    expect(asked().length).toBe(0);
    await addPerson(userId, 'Bo Two');
    c.texts.length = 0;
    const third = await pullWith(h, token, second.cursor);
    expect(third.changes.people).toHaveLength(1);
    expect(asked().length).toBeGreaterThan(0);
    expect(asked().length).toBeLessThan(PULL_TABLES.length / 2);
  });

  it('sends a row from the last moments at once, says to ask again, and sends it once more when it is settled', async () => {
    const { userId, token } = await student();
    const lagging = api({ pullLagMs: 60_000 });
    const id = await addPerson(userId, 'Cy Now');
    const first = await pullWith(lagging, token);
    expect(first.changes.people?.map((p) => p.id)).toEqual([id]);
    expect(first).toMatchObject({ hasMore: false, again: true });
    const settled = await pullWith(api(), token, first.cursor);
    expect(settled.changes.people?.map((p) => p.id)).toEqual([id]);
    expect(settled.again).toBeUndefined();
    const last = await pullWith(api(), token, settled.cursor);
    expect(last.changes.people ?? []).toHaveLength(0);
  });
});

describe('/sync/push', () => {
  it('stores a batch together, and one bad change does not take the others with it', async () => {
    const { userId, token } = await student();
    const ids = [
      await addPerson(userId, 'P One'),
      await addPerson(userId, 'P Two'),
      await addPerson(userId, 'P Three'),
    ];
    const push = async (changes: unknown[]) =>
      (await (await api()(post(token, '/sync/push', { changes }))).json()) as {
        results: { ok: boolean; id?: string }[];
      };
    const tag = (id: string, tags: unknown) => ({ table: 'people', op: 'upsert', id, row: { tags } });
    const good = await push(ids.map((id) => tag(id, ['kept'])));
    expect(good.results.map((r) => r.ok)).toEqual([true, true, true]);
    const mixed = await push([
      tag(ids[0]!, ['new']),
      tag('0b8f6a0e-1111-4c2e-8d1a-00000000dead', ['x']),
      tag(ids[2]!, ['new']),
    ]);
    expect(mixed.results[0]!.ok).toBe(true);
    expect(mixed.results[2]!.ok).toBe(true);
    const rows = await t.db.sql<{ id: string; tags: string[] }>`
      select id, tags from orbit.people where id = any(${ids}::uuid[])`;
    const by = Object.fromEntries(rows.map((r) => [r.id, r.tags]));
    expect([by[ids[0]!], by[ids[1]!], by[ids[2]!]]).toEqual([['new'], ['kept'], ['new']]);
  });
});

describe('remembered sessions', () => {
  it('asks once while it is fresh, asks again later, and forgets on sign-out', async () => {
    const { token } = await student();
    let now = Date.now();
    const c = counting();
    const h = api({ db: c.db, rememberMs: 45_000, now: () => new Date(now) });
    const checks = () => c.texts.filter((x) => x.includes('orbit.sessions') && x.includes('select')).length;
    expect((await h(post(token, '/sync/status'))).status).toBe(200);
    const once = checks();
    expect(once).toBeGreaterThan(0);
    await h(post(token, '/sync/status'));
    expect(checks()).toBe(once);
    now += 46_000;
    await h(post(token, '/sync/status'));
    expect(checks()).toBe(once * 2);
    expect((await h(post(token, '/auth/logout'))).status).toBeLessThan(300);
    expect((await h(post(token, '/sync/status'))).status).toBe(401);
  });
});

describe('the live channel', () => {
  it('comes with the status, one unguessable name a student, kept', async () => {
    const a = await student();
    const b = await student();
    await addPerson(a.userId, 'Di');
    await addPerson(b.userId, 'Ed');
    const live = async (token: string, h = api()) =>
      ((await (await h(post(token, '/sync/status'))).json()) as { live: { topic: string } | null }).live;
    const one = await live(a.token);
    expect(one).toMatchObject({ url: 'https://ref.supabase.co', key: 'public-key' });
    expect(one!.topic).toMatch(/^orbit:[0-9a-f-]{36}$/);
    expect(one!.topic).not.toContain(a.userId);
    expect(await live(a.token)).toEqual(one);
    expect((await live(b.token))!.topic).not.toBe(one!.topic);
    expect(await live(a.token, api({ env: { sessionSecret: SECRET } }))).toBeNull();
  });
});

describe('the worker', () => {
  const summary = {
    processed: 0,
    ok: 0,
    failed: 0,
    skipped: 0,
    deadLettered: 0,
    byQueue: {},
    stoppedBy: 'empty' as const,
  };

  it('looks again before it stops, and runs a job queued meanwhile', async () => {
    const ran: string[] = [];
    let naps = 0;
    await runTick({
      db: t.db,
      handlers: { noop: async (j) => void ran.push(String(j.payload.n)) },
      sleep: async () => {
        if (++naps === 1)
          await sqlQueue(t.db).enqueue({ kind: 'noop', userId: null, payload: { n: 'late' } });
      },
    });
    expect(ran).toEqual(['late']);
    expect(naps).toBe(1 + LINGER_LOOKS);
  });

  it('runs a few at once and turns the next call away until one ends', async () => {
    const ends: (() => void)[] = [];
    const tick = vi.fn(() => new Promise<typeof summary>((r) => ends.push(() => r(summary))));
    const h = makeWorkerHandler({
      cronSecret: 'cron-placeholder',
      db: t.db,
      tick,
      limitTicks: true,
      waitUntil: () => {},
    });
    const call = () =>
      h(
        new Request('https://ref.supabase.co/functions/v1/orbit-worker', {
          method: 'POST',
          headers: { 'x-orbit-cron': 'cron-placeholder' },
          body: JSON.stringify({ reason: 'enqueue' }),
        }),
      );
    for (let i = 0; i < TICKS_WOKEN; i++) await call();
    expect(tick).toHaveBeenCalledTimes(TICKS_WOKEN);
    expect(await (await call()).json()).toEqual({ started: false });
    expect(tick).toHaveBeenCalledTimes(TICKS_WOKEN);
    ends[0]!();
    await vi.waitFor(async () => {
      const [r] = await t.db.sql<{ n: number }>`select count(*)::int as n from orbit_private.worker_ticks`;
      expect(r!.n).toBe(TICKS_WOKEN - 1);
    });
    await call();
    expect(tick).toHaveBeenCalledTimes(TICKS_WOKEN + 1);
    for (const e of ends) e();
  });

  it('is woken by a queued job, at most once in two seconds, and not for one due later', async () => {
    // noop is on the enrich queue, and a queued job calls its own lane (plan 50; worker-lanes.test.ts has the rest)
    const at = async () =>
      (
        await t.db.sql<{
          at: string;
        }>`select woken_at::text as at from orbit_private.worker_lanes where lane = 'enrich'`
      )[0]!.at;
    await t.db.sql`delete from orbit_private.worker_ticks`;
    await t.db.sql`update orbit_private.worker_lanes set woken_at = '-infinity'`;
    const q = sqlQueue(t.db);
    await q.enqueue({ kind: 'noop', userId: null, payload: {} }, { delaySec: 600 });
    expect(await at()).toBe('-infinity');
    await q.enqueue({ kind: 'noop', userId: null, payload: {} });
    const first = await at();
    expect(first).not.toBe('-infinity');
    await q.enqueue({ kind: 'noop', userId: null, payload: {} });
    expect(await at()).toBe(first);
  });
});

describe('orbit.rebuild_change_triggers', () => {
  it('has been run since the last column was added to a pulled table', async () => {
    const defs = async () =>
      (
        await t.db.sql<{ d: string }>`
          select pg_get_triggerdef(g.oid) as d from pg_trigger g
           where g.tgname in ('user_marks_upd', 'touch_updated_at', 'touch_updated_at_keep') order by 1`
      ).map((r) => r.d);
    const before = await defs();
    await t.db.sql`select orbit.rebuild_change_triggers()`;
    expect(await defs()).toEqual(before);
  });
});
