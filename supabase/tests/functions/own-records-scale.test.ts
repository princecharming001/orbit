/**
 * Paging and size: /sync/pull and /sync/push for a big account, the export, and what the database scans. `[measure]`
 * lines are the numbers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../functions/_shared/db.ts';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { createSession } from '../../functions/_shared/session.ts';
import { exportUser } from '../../functions/orbit-api/account.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import { PULL_TABLES } from '../../functions/orbit-api/tables.ts';
import { freshDb, makeUser, type TestDb } from '../helpers/pglite.ts';

const BASE = 'https://ref.supabase.co/functions/v1/orbit-api';
const SECRET = 'c2Vzc2lvbi1zZWNyZXQtcGxhY2Vob2xkZXItMzItYnl0ZXMhIQ==';
// the Mac may be busy: a slow run is not a finding
vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let t: TestDb;
let h: (r: Request) => Promise<Response>;
const handler = (pullLagMs = 0) =>
  makeApiHandler({
    env: {
      googleClientId: 'client-id-placeholder.apps.googleusercontent.com',
      googleClientSecret: 'client-secret-placeholder',
      googleRedirectUri: `${BASE}/auth/google/callback`,
      sessionSecret: SECRET,
      appUrl: 'https://princecharming001.github.io/orbit',
    },
    db: t.db,
    fetch: async () => new Response('{}'),
    take: memoryTake(),
    pullLagMs,
  });
/** statements sent, and rows and characters that came back, since the last reset */
const cost = { statements: 0, rows: 0, chars: 0, slow: 0 };
beforeAll(async () => {
  const fresh = await freshDb();
  const seen = <T>(rows: T[]) => {
    cost.statements++;
    cost.rows += rows.length;
    if (cost.slow) for (const r of rows) cost.chars += JSON.stringify(r).length;
    return rows;
  };
  const wrap = (db: Db): Db => ({
    sql: (async (s: TemplateStringsArray, ...v: unknown[]) => seen(await db.sql(s, ...v))) as Db['sql'],
    query: (async (q: string, p?: unknown[]) => seen(await db.query(q, p))) as Db['query'],
    begin: (fn) => db.begin((tx) => fn(wrap(tx))),
  });
  t = { pg: fresh.pg, db: wrap(fresh.db) };
  h = handler();
});
const say = (...a: unknown[]) => console.log('[measure]', ...a);
async function measured<T>(what: string, fn: () => Promise<T>, chars = false): Promise<T> {
  Object.assign(cost, { statements: 0, rows: 0, chars: 0, slow: chars ? 1 : 0 });
  const at = performance.now();
  const out = await fn();
  say(what, {
    ms: Math.round(performance.now() - at),
    statements: cost.statements,
    rows: cost.rows,
    ...(chars ? { chars: cost.chars } : {}),
  });
  return out;
}
afterAll(async () => {
  await t.pg.close();
});

type Json = Record<string, unknown>;
interface Result {
  id: string;
  ok: boolean;
  row?: Json;
  error?: { code: string; message: string };
  dropped?: string[];
}
interface Pulled {
  changes: Record<string, Json[]>;
  deleted: Record<string, string[]>;
  cursor: string;
  hasMore: boolean;
  again?: boolean;
}
const id = () => crypto.randomUUID();

async function student() {
  const userId = await makeUser(t.db);
  const token = (await createSession(t.db, { secret: SECRET }, userId)).accessToken;
  const raw = (path: string, body: string, on = h) =>
    on(
      new Request(`${BASE}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body,
      }),
    );
  const call = async <T>(path: string, body: unknown, on = h) => {
    const r = await raw(path, JSON.stringify(body), on);
    expect(r.status).toBe(200);
    return (await r.json()) as T;
  };
  const push = async (...changes: { table: string; id: string; row?: Json; op?: string }[]) =>
    (
      await call<{ results: Result[] }>('/sync/push', {
        changes: changes.map((c) => ({ op: 'upsert', ...c })),
      })
    ).results;
  const pull = (body: Json = {}, on = h) => call<Pulled>('/sync/pull', body, on);
  const person = async (name = 'Dana Lee') =>
    (
      await t.db.sql<{ id: string }>`
        insert into orbit.people (user_id, display_name, name_norm)
        values (${userId}::uuid, ${name}, ${name.toLowerCase()}) returning id::text as id`
    )[0]!.id;
  return { userId, push, pull, person, raw };
}

/** Pulls one table to its end, `limit` rows at a time. */
async function all(s: Awaited<ReturnType<typeof student>>, table: string, limit?: number) {
  const ids: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  for (;;) {
    const p = await s.pull({ tables: [table], limit, cursor });
    pages++;
    ids.push(...(p.changes[table] ?? []).map((r) => String(r.id)));
    cursor = p.cursor;
    if (!p.hasMore || pages > 500) return { ids, pages, cursor };
  }
}

describe('paging', () => {
  it('450 messages with one timestamp come down once each, whatever the page', async () => {
    const s = await student();
    const c = id();
    await s.push({ table: 'chat_conversations', id: c, row: { title: 'x', made: true } });
    await measured('push 450 chat messages', () =>
      s.push(
        ...Array.from({ length: 450 }, (_, seq) => ({
          table: 'chat_messages',
          id: id(),
          row: { conversationId: c, seq, role: 'user', content: `m${seq}`, made: true },
        })),
      ),
    );
    // one long write gives every row the same time
    await t.db.sql`update orbit.chat_messages set meta = 'x' where user_id = ${s.userId}::uuid`;
    const [n] = await t.db.sql<{ n: number }>`
      select count(distinct updated_at)::int as n from orbit.chat_messages where user_id = ${s.userId}::uuid`;
    expect(n!.n).toBe(1);
    for (const limit of [undefined, 7, 100, 450]) {
      const got = await all(s, 'chat_messages', limit);
      expect(got.ids).toHaveLength(450);
      expect(new Set(got.ids).size).toBe(450);
    }
  });

  it('rows whose keys sort oddly (spaces, case, accents, emoji) come down once each', async () => {
    const s = await student();
    const keys = [
      'tp:a',
      'tp:A',
      'tp a',
      'tp:é',
      'tp:e',
      'tp:😀',
      'tp:-',
      'tp:_',
      'TP:a',
      'tp:"q"',
      'tp:\\',
      "tp:'",
    ];
    await s.push(
      ...keys.map((planKey) => ({
        table: 'target_plans',
        id: id(),
        row: { targetCompanyId: id(), planKey, made: true },
      })),
    );
    const got = await all(s, 'target_plans', 1);
    expect([...got.ids].sort()).toEqual([...keys].sort());
  });

  it('a write whose transaction took four seconds still reaches a device that pulled meanwhile', async () => {
    const s = await student();
    const real = handler(5000);
    const row = (text: string, ago: number) => t.db.sql`
      insert into orbit.action_items (user_id, text, updated_at)
      values (${s.userId}::uuid, ${text}, now() - make_interval(secs => ${ago}::double precision))`;
    // another write that was committed three seconds ago has come down here
    await row('quick', 3);
    const one = await s.pull({ tables: ['action_items'] }, real);
    expect(one.changes.action_items).toHaveLength(1);
    // the slow one began four seconds ago (updated_at is the time a transaction began) and is committed only now
    await row('slow', 4);
    const two = await s.pull({ tables: ['action_items'], cursor: one.cursor }, real);
    expect((two.changes.action_items ?? []).map((r) => r.text)).toContain('slow');
  });

  it('a cursor for every table stays under the size the server takes', async () => {
    const s = await student();
    await s.push(
      {
        table: 'target_plans',
        id: id(),
        row: { targetCompanyId: id(), planKey: 'é'.repeat(500), made: true },
      },
      { table: 'action_items', id: id(), row: { text: 'x', made: true } },
    );
    await t.db.sql`update orbit.user_marks set changed_at = now() - interval '1 hour',
      tables_since = now() - interval '1 hour', tables = '{}'::jsonb where user_id = ${s.userId}::uuid`;
    const p = await s.pull();
    // as if every table had been read: its place and its mark
    const c = JSON.parse(Buffer.from(p.cursor, 'base64url').toString()) as Record<string, unknown>;
    for (const x of PULL_TABLES) c[x.table] ??= { t: '2026-12-27T07:20:19.354000Z', k: id() };
    const size = Buffer.from(JSON.stringify(c)).toString('base64url').length;
    say('cursor characters', { now: p.cursor.length, full: size, tables: PULL_TABLES.length, max: 20_000 });
    expect(size).toBeLessThan(20_000);
  });

  it('a page of long messages stays a size a function can hold (32 MB)', async () => {
    const s = await student();
    const c = id();
    await s.push({ table: 'chat_conversations', id: c, row: { title: 'x', made: true } });
    // the browser sends up to 900,000 characters a message (ownRows.ts CONTENT_MAX): a photo or a long file
    await t.db.sql`
      insert into orbit.chat_messages (user_id, conversation_id, seq, role, content)
      select ${s.userId}::uuid, ${c}::uuid, n, 'user', to_jsonb(repeat('x', 890000)) from generate_series(1, 50) n`;
    const at = performance.now();
    const r = await s.raw('/sync/pull', JSON.stringify({ tables: ['chat_messages'] }));
    const bytes = (await r.text()).length;
    say('one pull page, 50 messages of 890 kB', {
      mb: Math.round(bytes / 1e6),
      ms: Math.round(performance.now() - at),
    });
    expect(bytes).toBeLessThan(32_000_000);
  });
});

describe('what a big push costs', () => {
  const many = (n: number, row: (i: number) => Json, table: string) =>
    Array.from({ length: n }, (_, i) => ({ table, id: id(), row: { ...row(i), made: true } }));
  it('statements for a first upload of 200 of each', async () => {
    const s = await student();
    const p = await s.person();
    const c = id();
    await s.push({ table: 'chat_conversations', id: c, row: { title: 'x', made: true } });
    await measured('push 200 reminders with a person', () =>
      s.push(...many(200, (i) => ({ text: `t${i}`, personId: p, matchKey: `k${i}` }), 'action_items')),
    );
    await measured('push 200 cards', () =>
      s.push(
        ...many(200, (i) => ({ kind: 'n', dedupeKey: `d${i}`, reasonText: 'x', personId: p }), 'suggestions'),
      ),
    );
    await measured('push 200 messages', () =>
      s.push(
        ...many(200, (i) => ({ conversationId: c, seq: i, role: 'user', content: 'x' }), 'chat_messages'),
      ),
    );
    await measured('push 200 actions', () =>
      s.push(
        ...many(
          200,
          (i) => ({ conversationId: c, actionId: `a${i}`, toolName: 't', status: 'done' }),
          'chat_actions',
        ),
      ),
    );
    // one refused change: the whole push is done again, one by one
    const bad = many(200, (i) => ({ text: `u${i}`, personId: p }), 'action_items');
    bad[199]!.row = { status: 'open', made: true } as never;
    await measured('push 200 reminders, the last one refused', () => s.push(...bad));
  });

  it('a full push of 500 cards or actions is answered before the browser gives up (25 s)', async () => {
    // each statement waits for the one before (sync.ts applyTogether `alone`), and the functions run in us-west-1 while
    // the database is in us-west-2 (docs/qa-audit-2026-10-28.md): about 20 ms there and back, taken as an assumption
    const s = await student();
    const c = id();
    await s.push({ table: 'chat_conversations', id: c, row: { title: 'x', made: true } });
    Object.assign(cost, { statements: 0 });
    await s.push(
      ...many(
        100,
        (i) => ({ conversationId: c, actionId: `z${i}`, toolName: 't', status: 'done' }),
        'chat_actions',
      ),
    );
    const seconds = (cost.statements * 5 * 20) / 1000;
    say('500 actions at 20 ms a statement', { statements: cost.statements * 5, seconds });
    expect(seconds).toBeLessThan(25);
  });

  it('a first upload of target companies does not read every company again for each one', async () => {
    const s = await student();
    const notes = 'x'.repeat(2000);
    for (const n of [50, 100, 200]) {
      const u = await student();
      await measured(
        `push ${n} companies with 2 kB of notes`,
        () => u.push(...many(n, (i) => ({ nameRaw: `Company ${i}`, notes }), 'target_companies')),
        true,
      );
    }
    Object.assign(cost, { statements: 0, rows: 0 });
    await s.push(...many(200, (i) => ({ nameRaw: `Firm ${i}`, notes }), 'target_companies'));
    // 200 rows are written: ten rows read for each is generous
    expect(cost.rows).toBeLessThan(200 * 10);
  });
});

describe('an account with 5,000 chat messages', () => {
  it('pulls, answers a quiet pull, and exports', async () => {
    const s = await student();
    await t.db.sql`
      with c as (insert into orbit.chat_conversations (user_id, title)
                 select ${s.userId}::uuid, 'c' || n from generate_series(1, 100) n returning id)
      insert into orbit.chat_messages (user_id, conversation_id, seq, role, content)
      select ${s.userId}::uuid, c.id, n, 'assistant', to_jsonb(repeat('word ', 800)) from c, generate_series(1, 50) n`;
    const got = await measured('first pull of 5,000 messages', () => all(s, 'chat_messages'));
    expect(new Set(got.ids).size).toBe(5000);
    say('pages', got.pages);
    await measured('quiet pull of that table', () =>
      s.pull({ tables: ['chat_messages'], cursor: got.cursor }),
    );
    const whole = await measured('first page of a whole pull', () => s.pull());
    await measured('a pull with a cursor for everything', () => s.pull({ cursor: whole.cursor }));
    const data = await measured('export', () => exportUser(t.db, s.userId));
    say('export mb', Math.round(JSON.stringify(data).length / 1e6));
    expect(data.chat_messages).toHaveLength(5000);
    await measured('delete_user', () => t.db.sql`select orbit.delete_user(${s.userId}::uuid)`);
    const [left] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.chat_messages where user_id = ${s.userId}::uuid`;
    expect(left!.n).toBe(0);
  }, 200_000);
});

describe('the database itself', () => {
  const NEW = [
    'action_items',
    'target_companies',
    'target_plans',
    'send_batches',
    'briefs',
    'suggestions',
    'chat_conversations',
    'chat_messages',
    'chat_actions',
    'connected_apps',
    'connect_oauth',
    'connect_requests',
    'connect_sends',
    'connect_calls',
    'connect_switches',
  ];
  it('every foreign key of these tables has an index that starts with it', async () => {
    const rows = await t.db.query<{ fk: string }>(
      `select c.conrelid::regclass || '.' || a.attname as fk
         from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
         join pg_class k on k.oid = c.conrelid
        where c.contype = 'f' and k.relname = any($1::text[])
          and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1])
        order by 1`,
      [NEW],
    );
    expect(rows.map((r) => r.fk)).toEqual([]);
  });
  it('row security is on and nobody but the service role may read them', async () => {
    const rows = await t.db.query<{ t: string }>(
      `select k.oid::regclass::text as t from pg_class k join pg_namespace n on n.oid = k.relnamespace
        where n.nspname in ('orbit', 'orbit_private') and k.relname = any($1::text[])
          and (not k.relrowsecurity
            or has_table_privilege('anon', k.oid, 'select,insert,update,delete')
            or has_table_privilege('authenticated', k.oid, 'select,insert,update,delete'))`,
      [NEW],
    );
    expect(rows).toEqual([]);
  });
  it('the queries of a push and a pull use an index with 20,000 rows of others there', async () => {
    const s = await student();
    const o = await student();
    await t.db
      .sql`insert into orbit.action_items (user_id, text) select ${o.userId}::uuid, 'x' from generate_series(1, 20000)`;
    await t.db.sql`insert into orbit.target_plans (user_id, target_company_id, plan_key)
      select ${o.userId}::uuid, gen_random_uuid(), 'k' || n from generate_series(1, 20000) n`;
    await t.pg.exec('analyze orbit.action_items; analyze orbit.target_plans');
    const plan = async (q: string) =>
      (await t.db.query<Record<string, string>>(`explain ${q}`)).map((r) => r['QUERY PLAN']).join('\n');
    const u = `'${s.userId}'::uuid`;
    for (const q of [
      `select 1 from orbit.action_items t where user_id = ${u} and match_key = 'k' and deleted_at is null limit 1`,
      `select 1 from orbit.target_plans t where user_id = ${u} and plan_key = 'k' and deleted_at is null limit 1`,
      `select 1 from orbit.action_items t where user_id = ${u} and (t.updated_at, t.id::text) > ('2020-01-01'::timestamptz, '') order by t.updated_at, t.id::text limit 500`,
    ])
      expect(await plan(q)).not.toMatch(/Seq Scan/);
  });
});
