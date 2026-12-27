/**
 * The student's own records at their edges, through the real /sync/push and /sync/pull (orbit-api/ownRecords.ts,
 * sync.ts): a change sent twice, two devices and a removal, a wrong clock, values Postgres refuses.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { createSession } from '../../functions/_shared/session.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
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
beforeAll(async () => {
  t = await freshDb();
  h = handler();
});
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
const stored = async (table: string, rowId: string) =>
  (
    await t.db.query<{ row: Json }>(`select to_jsonb(x) as row from orbit.${table} x where id = $1::uuid`, [
      rowId,
    ])
  )[0]?.row;

/** The same change once more, as a browser that heard nothing back sends it. */
const again = <T extends { row: Json }>(c: T) => ({ ...c, row: { ...c.row, again: true } });

describe('the same change twice (the answer to the first was lost)', () => {
  it('a reminder ticked off meanwhile on another device stays ticked off', async () => {
    const s = await student();
    const r = id();
    const made = { table: 'action_items', id: r, row: { text: 'Send deck', status: 'open', made: true } };
    await s.push(made);
    await s.push({ table: 'action_items', id: r, row: { status: 'done', patch: true } });
    await s.push(again(made));
    expect((await stored('action_items', r))!.status).toBe('done');
  });
  it('a company’s notes written meanwhile on another device stay', async () => {
    const s = await student();
    const r = id();
    const made = {
      table: 'target_companies',
      id: r,
      row: { nameRaw: 'Stripe', status: 'researching', notes: '', made: true },
    };
    await s.push(made);
    await s.push({
      table: 'target_companies',
      id: r,
      row: { status: 'interviewing', notes: 'Met Ana on Friday', patch: true },
    });
    await s.push(again(made));
    expect(await stored('target_companies', r)).toMatchObject({
      status: 'interviewing',
      notes: 'Met Ana on Friday',
    });
  });
  it('a card put away meanwhile stays put away', async () => {
    const s = await student();
    const r = id();
    const made = {
      table: 'suggestions',
      id: r,
      row: { kind: 'nurture', dedupeKey: 'n:1', reasonText: 'x', status: 'pending', made: true },
    };
    await s.push(made);
    await s.push({
      table: 'suggestions',
      id: r,
      row: { status: 'dismissed', decidedAt: new Date().toISOString(), from: 'pending', patch: true },
    });
    await s.push(again(made));
    expect((await stored('suggestions', r))!.status).toBe('dismissed');
  });
  it('a record removed meanwhile on another device stays removed', async () => {
    const s = await student();
    const r = id();
    const made = { table: 'action_items', id: r, row: { text: 'Send deck', status: 'open', made: true } };
    await s.push(made);
    await s.push({ table: 'action_items', id: r, op: 'delete' });
    await s.push(again(made));
    expect((await stored('action_items', r))!.deleted_at).not.toBeNull();
  });
  it('a conversation taken away does not come back with blank messages', async () => {
    const s = await student();
    const [c, m] = [id(), id()];
    const conv = { table: 'chat_conversations', id: c, row: { title: 'Private', made: true } };
    const msg = {
      table: 'chat_messages',
      id: m,
      row: { conversationId: c, seq: 0, role: 'user', content: 'hello', made: true },
    };
    await s.push(conv, msg);
    await s.push({ table: 'chat_conversations', id: c, op: 'delete' });
    await s.push(again(conv), again(msg));
    const back = await stored('chat_messages', m);
    // either it stays removed, or it is whole
    if (back!.deleted_at === null) expect(back!.content).toBe('hello');
  });
});

describe('two devices and a removal', () => {
  it('a reminder both held, removed on one, does not come back when the other first sends its own', async () => {
    const s = await student();
    const a = id();
    await s.push({ table: 'action_items', id: a, row: { text: 'Old', status: 'open', matchKey: 'k' } });
    await s.push({ table: 'action_items', id: a, op: 'delete' });
    await s.push({ table: 'action_items', id: id(), row: { text: 'Old', status: 'open', matchKey: 'k' } });
    expect((await s.pull({ tables: ['action_items'] })).changes.action_items ?? []).toEqual([]);
  });
  it('the device that sent it hears of the removal, even when its pulls are already past it', async () => {
    const s = await student();
    const a = id();
    const row = { text: 'Old', status: 'open', matchKey: 'k' };
    await s.push({ table: 'action_items', id: a, row });
    await s.push({ table: 'action_items', id: a, op: 'delete' });
    const { cursor } = await s.pull({ tables: ['action_items'] });
    const [r] = await s.push({ table: 'action_items', id: id(), row });
    // it is known by the removed one's id from here on
    expect(r!.row!.id).toBe(a);
    expect((await s.pull({ tables: ['action_items'], cursor })).deleted.action_items).toEqual([a]);
  });
  it('a card both held, removed on one, does not come back when the other first sends its own', async () => {
    const s = await student();
    const a = id();
    const row = { kind: 'nurture', dedupeKey: 'n:2', reasonText: 'x', status: 'pending' };
    await s.push({ table: 'suggestions', id: a, row });
    await s.push({ table: 'suggestions', id: a, op: 'delete' });
    await s.push({ table: 'suggestions', id: id(), row });
    expect((await s.pull({ tables: ['suggestions'] })).changes.suggestions ?? []).toEqual([]);
  });
  it('Undo of a removed reminder works when another device has sent the same one since', async () => {
    const s = await student();
    const a = id();
    const row = { text: 'Old', status: 'open' };
    await s.push({ table: 'action_items', id: a, row: { ...row, matchKey: 'k2' } });
    await s.push({ table: 'action_items', id: a, op: 'delete' });
    await s.push({ table: 'action_items', id: id(), row: { ...row, matchKey: 'k2' } });
    expect((await s.push({ table: 'action_items', id: a, row: { ...row, made: true } }))[0]).toMatchObject({
      ok: true,
    });
  });
  it('a plan removed and made again under another id is there for a new device', async () => {
    const s = await student();
    const row = { targetCompanyId: id(), planKey: 'tp:z', data: { steps: [] }, made: true };
    const a = id();
    await s.push({ table: 'target_plans', id: a, row });
    await s.push({ table: 'target_plans', id: a, op: 'delete' });
    await s.push({ table: 'target_plans', id: id(), row });
    const p = await s.pull({ tables: ['target_plans'] });
    expect(p.changes.target_plans).toHaveLength(1);
    // the browser writes the rows, then takes away the deleted ids
    expect(p.deleted.target_plans ?? []).not.toContain('tp:z');
  });
  it('a reminder about a person merged away meanwhile names the one who stayed', async () => {
    const s = await student();
    const [keep, gone] = [await s.person('Dana Lee'), await s.person('Dana L')];
    await t.db.sql`update orbit.people set merged_into = ${keep}::uuid where id = ${gone}::uuid`;
    const [r] = await s.push({
      table: 'action_items',
      id: id(),
      row: { text: 'Call', personId: gone, made: true },
    });
    expect(r!.row!.personId).toBe(keep);
  });
});

describe('a device whose clock is wrong', () => {
  it('a conversation active "in 2099" moves on again when another device writes to it', async () => {
    const s = await student();
    const c = id();
    await s.push({
      table: 'chat_conversations',
      id: c,
      row: { title: 'a', activeAt: '2099-01-01T00:00:00.000Z', made: true },
    });
    const now = new Date().toISOString();
    await s.push({ table: 'chat_conversations', id: c, row: { activeAt: now, patch: true } });
    expect(new Date(String((await stored('chat_conversations', c))!.active_at)).toISOString()).toBe(now);
  });
  it('a plan built "in 2099" can still be ticked and built again', async () => {
    const s = await student();
    const p = id();
    const plan = { targetCompanyId: id(), planKey: 'tp:y' };
    await s.push({
      table: 'target_plans',
      id: p,
      row: { ...plan, builtAt: '2099-01-01T00:00:00.000Z', data: { v: 1 }, made: true },
    });
    await s.push({
      table: 'target_plans',
      id: p,
      row: { ...plan, builtAt: new Date().toISOString(), data: { v: 2 }, patch: true },
    });
    expect((await stored('target_plans', p))!.data).toMatchObject({ v: 2 });
  });
});

describe('values Postgres refuses', () => {
  const dates = ['2026-02-30', 'by June 5', '5', '+275760-09-12T00:00:00.000Z', '0000-01-01T00:00:00.000Z'];
  it.each(dates)('a reminder due %s is saved, without that date', async (dueAt) => {
    const s = await student();
    const [r] = await s.push({ table: 'action_items', id: id(), row: { text: 'Call', dueAt, made: true } });
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
  });
  it('a brief for 2026-02-31 is refused for good (invalid), not "try again"', async () => {
    const s = await student();
    const [r] = await s.push({
      table: 'briefs',
      id: id(),
      row: { kind: 'daily', briefDate: '2026-02-31', made: true },
    });
    expect(r!.error?.code).toBe('invalid');
  });
  it('a score too big for its column does not lose the card', async () => {
    const s = await student();
    const [r] = await s.push({
      table: 'suggestions',
      id: id(),
      row: { kind: 'n', dedupeKey: 'big', reasonText: '', priorityScore: 1e300, made: true },
    });
    expect(r).toMatchObject({ ok: true });
  });
  it('an emoji cut in two by the length limit is saved', async () => {
    const s = await student();
    const [r] = await s.push({
      table: 'action_items',
      id: id(),
      row: { text: `${'x'.repeat(3999)}😀`, made: true },
    });
    expect(r).toMatchObject({ ok: true });
    expect(String(r!.row!.text)).toHaveLength(4000);
  });
  it('NUL and half surrogates in deep json keys, lists and ids', async () => {
    const s = await student();
    const c = id();
    const res = await s.push(
      {
        table: 'chat_conversations',
        id: c,
        row: { title: 'a\u0000', resolved: { 'k\u0000': ['\ud83d', '\u0000'] } },
      },
      {
        table: 'chat_messages',
        id: id(),
        row: {
          conversationId: c,
          seq: 0,
          role: 'user',
          content: [{ type: 'text', text: '\udc00 x \u0000' }],
        },
      },
      {
        table: 'chat_actions',
        id: id(),
        row: {
          actionId: 'a\u0000b',
          conversationId: c,
          toolName: 't',
          status: 'done',
          input: { '\ud83d': 1 },
        },
      },
      {
        table: 'suggestions',
        id: id(),
        row: {
          kind: 'n',
          dedupeKey: 'x\u0000',
          reasonText: '\ud83d',
          payload: { a: '\u0000' },
          signals: { '\u0000': 1 },
        },
      },
      { table: 'send_batches', id: id(), row: { name: '\u0000', data: { n: ['\ud83d'] } } },
    );
    expect(res.map((r) => r.ok)).toEqual([true, true, true, true, true]);
  });
  it('json 20,000 deep fails alone, the rest of the batch is saved', async () => {
    const s = await student();
    const deep = `${'['.repeat(20_000)}${']'.repeat(20_000)}`;
    const [a, b] = [id(), id()];
    const r = await s.raw(
      '/sync/push',
      `{"changes":[{"table":"send_batches","op":"upsert","id":"${a}","row":{"data":{"x":${deep}}}},{"table":"action_items","op":"upsert","id":"${b}","row":{"text":"ok"}}]}`,
    );
    expect(r.status).toBe(200);
    const { results } = (await r.json()) as { results: Result[] };
    expect(results[1]).toMatchObject({ ok: true });
  });
  it('a message too long for its column says so rather than being kept blank for good', async () => {
    const s = await student();
    const [c, m] = [id(), id()];
    await s.push({ table: 'chat_conversations', id: c, row: { title: 'x', made: true } });
    const [r] = await s.push({
      table: 'chat_messages',
      id: m,
      row: { conversationId: c, seq: 0, role: 'user', content: 'x'.repeat(3_100_000), made: true },
    });
    const kept = await stored('chat_messages', m);
    expect(r!.ok && kept?.content === null, JSON.stringify(r)).toBe(false);
  });
  it('wrong types, odd shapes and unknown tables fail alone, with an answer each', async () => {
    const s = await student();
    const good = id();
    const r = await s.raw(
      '/sync/push',
      JSON.stringify({
        changes: [
          null,
          7,
          'x',
          [],
          {},
          { table: 'action_items', op: 'upsert', id: 'nope' },
          { table: '__proto__', op: 'upsert', id: id(), row: {} },
          { table: 'constructor', op: 'delete', id: id() },
          { table: 'toString', op: 'upsert', id: id(), row: {} },
          { table: 'action_items', op: 'upsert', id: id(), row: { text: 5 } },
          { table: 'action_items', op: 'upsert', id: id(), row: [] },
          { table: 'chat_actions', op: 'delete', id: id() },
          { table: 'action_items', op: 'upsert', id: good, row: { text: 'ok' } },
        ],
      }),
    );
    expect(r.status).toBe(200);
    const { results } = (await r.json()) as { results: Result[] };
    expect(results).toHaveLength(13);
    expect(results.slice(0, 12).every((x) => x && !x.ok)).toBe(true);
    expect(results[12]).toMatchObject({ ok: true, id: good });
  });
});

describe('another student’s ids', () => {
  it('in a reference field are left off or refused, and never read back', async () => {
    const [a, b] = [await student(), await student()];
    const theirs = await a.person('Secret Person');
    const conv = id();
    const act = id();
    await a.push(
      { table: 'chat_conversations', id: conv, row: { title: 'Theirs', made: true } },
      {
        table: 'chat_messages',
        id: act,
        row: { conversationId: conv, seq: 0, role: 'user', content: 'hi', made: true },
      },
    );
    const [org] = await t.db.sql<{ id: string }>`
      insert into orbit.organizations (user_id, name, name_norm) values (${a.userId}::uuid, 'Acme', 'acme')
      returning id::text as id`;
    const [mine] = [id()];
    await b.push({ table: 'chat_conversations', id: mine, row: { title: 'Mine', made: true } });
    const r = await b.push(
      { table: 'action_items', id: id(), row: { text: 'x', personId: theirs, chatId: conv } },
      { table: 'target_companies', id: id(), row: { nameRaw: 'Acme', orgId: org!.id } },
      { table: 'suggestions', id: id(), row: { kind: 'n', dedupeKey: 'd', personId: theirs, chatId: conv } },
      {
        table: 'chat_messages',
        id: id(),
        row: { conversationId: conv, seq: 1, role: 'user', content: 'in' },
      },
      {
        table: 'chat_actions',
        id: id(),
        row: { conversationId: conv, actionId: 'z', toolName: 't', status: 'done' },
      },
      // their message moved into my conversation
      { table: 'chat_messages', id: act, row: { conversationId: mine, seq: 0, role: 'user', content: 'x' } },
      { table: 'chat_conversations', id: conv, op: 'delete' },
    );
    expect(r[0]).toMatchObject({ ok: true, dropped: ['personId', 'chatId'] });
    expect(r[1]!.row!.orgId ?? null).toBeNull();
    expect(r[2]).toMatchObject({ ok: true, dropped: ['personId', 'chatId'] });
    expect(r.slice(3).map((x) => x.ok)).toEqual([false, false, false, false]);
    expect((await stored('chat_messages', act))!.conversation_id).toBe(conv);
    // ids that name no table (a draft, a brief, a batch's people) are kept as they are, and bring nothing with them
    const down = await b.pull();
    expect(JSON.stringify(down)).not.toContain('Secret Person');
  });
});
