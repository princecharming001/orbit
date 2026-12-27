/**
 * The student's own records that used to live in one browser alone (20270202 to 20270207, orbit-api/ownRecords.ts):
 * reminders, target companies and plans, Send to many batches, the cards on Today, briefs and conversations. They go up
 * through /sync/push, come down on the student's other devices, are joined when two devices held the same thing, are
 * removed by deleted_at, and nobody else reaches them. Nothing here sends anything.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { raiseCard, settleCard } from '../../functions/_shared/replies/cards.ts';
import { createSession } from '../../functions/_shared/session.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import { freshDb, makeUser, type TestDb } from '../helpers/pglite.ts';

const BASE = 'https://ref.supabase.co/functions/v1/orbit-api';
const SECRET = 'c2Vzc2lvbi1zZWNyZXQtcGxhY2Vob2xkZXItMzItYnl0ZXMhIQ==';

let t: TestDb;
let h: (r: Request) => Promise<Response>;
beforeAll(async () => {
  t = await freshDb();
  h = makeApiHandler({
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
    pullLagMs: 0,
  });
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

async function student() {
  const userId = await makeUser(t.db);
  const token = (await createSession(t.db, { secret: SECRET }, userId)).accessToken;
  const call = async <T>(path: string, body: unknown) => {
    const r = await h(
      new Request(`${BASE}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    expect(r.status).toBe(200);
    return (await r.json()) as T;
  };
  const push = async (...changes: { table: string; id: string; row?: Json; op?: string }[]) =>
    (
      await call<{ results: Result[] }>('/sync/push', {
        changes: changes.map((c) => ({ op: 'upsert', ...c })),
      })
    ).results;
  /** a device: each pull carries on from where that device's last one ended */
  const device = () => {
    let cursor: string | undefined;
    return async (table: string) => {
      const r = await call<{
        changes: Record<string, Json[]>;
        deleted: Record<string, string[]>;
        cursor: string;
      }>('/sync/pull', { tables: [table], cursor });
      cursor = r.cursor;
      return { rows: r.changes[table] ?? [], gone: r.deleted[table] ?? [] };
    };
  };
  const person = async (name = 'Dana Lee') => {
    const [p] = await t.db.sql<{ id: string }>`
      insert into orbit.people (user_id, display_name, name_norm) values (${userId}::uuid, ${name}, ${name.toLowerCase()})
      returning id::text as id`;
    return p!.id;
  };
  return { userId, push, device, person };
}
const id = () => crypto.randomUUID();
const stored = async (table: string, rowId: string) =>
  (
    await t.db.query<{ row: Json }>(`select to_jsonb(x) as row from orbit.${table} x where id = $1::uuid`, [
      rowId,
    ])
  )[0]?.row;

/** One plain row per table, for what holds for all of them. */
const SAMPLES: [table: string, row: Json, key?: string][] = [
  ['action_items', { text: 'Send the deck', status: 'open' }],
  ['target_companies', { nameRaw: 'Stripe', priority: 1, status: 'applied' }],
  ['target_plans', { targetCompanyId: id(), planKey: 'tp:x:intern', data: { steps: [] } }, 'tp:x:intern'],
  ['send_batches', { name: 'Fintech', personIds: [], draftIds: [], data: { pace: 'steady' } }],
  [
    'suggestions',
    { kind: 'nurture', dedupeKey: 'nurture:a:2026-12', reasonText: 'Say hi', status: 'pending' },
  ],
  ['briefs', { kind: 'daily', briefDate: '2026-12-20', data: { summaryText: 'Two things' } }],
  ['chat_conversations', { title: 'Stripe' }],
];

describe('every record of the student', () => {
  it.each(SAMPLES)(
    '%s goes up, comes down, and one taken away comes down as a deletion',
    async (table, row, key) => {
      const s = await student();
      const other = s.device();
      const rowId = id();
      const [r] = await s.push({ table, id: rowId, row: { ...row, made: true } });
      expect(r).toMatchObject({ ok: true });
      const down = await other(table);
      expect(down.rows).toHaveLength(1);
      expect(down.rows[0]).toMatchObject({ id: key ?? rowId });
      expect(down.rows[0]).not.toHaveProperty('deletedAt');

      expect((await s.push({ table, id: rowId, op: 'delete' }))[0]!.ok).toBe(true);
      expect(await other(table)).toEqual({ rows: [], gone: [key ?? rowId] });
      // an edit from a device that has not heard does not bring it back, and is no error
      expect((await s.push({ table, id: rowId, row: { ...row, patch: true } }))[0]).toMatchObject({
        ok: true,
      });
      expect((await stored(table, rowId))!.deleted_at).not.toBeNull();
      // Undo does, on every device: nothing in the audit log deletes it again there
      expect((await s.push({ table, id: rowId, row: { ...row, made: true } }))[0]!.ok).toBe(true);
      expect(await other(table)).toMatchObject({ rows: [{ id: key ?? rowId }], gone: [] });
      expect((await s.device()(table)).gone).toEqual([]);
    },
  );

  it.each(SAMPLES)('%s: another student neither sees, changes nor deletes it', async (table, row) => {
    const [a, b] = [await student(), await student()];
    const rowId = id();
    await a.push({ table, id: rowId, row: { ...row, made: true } });
    const before = await stored(table, rowId);
    expect((await b.device()(table)).rows).toEqual([]);
    expect((await b.push({ table, id: rowId, row: { ...row, made: true } }))[0]).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
    expect((await b.push({ table, id: rowId, op: 'delete' }))[0]!.ok).toBe(false);
    expect(await stored(table, rowId)).toEqual(before);
  });

  it('are in the account export and go with the account', async () => {
    const s = await student();
    await s.push(...SAMPLES.map(([table, row]) => ({ table, id: id(), row: { ...row, made: true } })));
    await t.db.sql`select orbit.delete_user(${s.userId}::uuid)`;
    for (const [table] of SAMPLES)
      expect(await t.db.query(`select 1 from orbit.${table} where user_id = $1::uuid`, [s.userId])).toEqual(
        [],
      );
  });

  it('one bad row does not hold back the rest, and odd characters are saved', async () => {
    const s = await student();
    const [bad, good, odd] = await s.push(
      { table: 'action_items', id: id(), row: { status: 'open' } },
      { table: 'action_items', id: id(), row: { text: 'x'.repeat(9000), status: 'open' } },
      { table: 'action_items', id: id(), row: { text: 'a\u0000b \ud83d' } },
    );
    expect(bad).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(good).toMatchObject({ ok: true });
    expect(odd!.row).toMatchObject({ text: 'ab \ufffd', status: 'open' });
  });
});

describe('reminders', () => {
  it('keep their person and chat, and leave off one the server does not have', async () => {
    const s = await student();
    const personId = await s.person();
    const [a, b] = await s.push(
      {
        table: 'action_items',
        id: id(),
        row: {
          text: 'Call',
          personId,
          dueAt: '2027-01-02T09:00:00.000Z',
          sourceTable: 'notes',
          sourceId: 'n1',
        },
      },
      { table: 'action_items', id: id(), row: { text: 'Write', personId: id() } },
    );
    expect(a!.row).toMatchObject({ personId, sourceTable: 'notes', sourceId: 'n1', status: 'open' });
    expect(b).toMatchObject({ ok: true, dropped: ['personId'] });
  });

  it('the same one from a second device is one, and ticked off on either is ticked off', async () => {
    const s = await student();
    const [first, second] = [id(), id()];
    await s.push({ table: 'action_items', id: first, row: { text: 'Call', status: 'open', matchKey: 'k1' } });
    const [r] = await s.push({
      table: 'action_items',
      id: second,
      row: { text: 'Call', status: 'done', matchKey: 'k1' },
    });
    expect(r!.row).toMatchObject({ id: first, status: 'done' });
    expect((await s.device()('action_items')).rows).toHaveLength(1);
    // the same words said twice on purpose, after the first upload, are two reminders
    await s.push({ table: 'action_items', id: id(), row: { text: 'Call', status: 'open', made: true } });
    expect((await s.device()('action_items')).rows).toHaveLength(2);
  });
});

describe('target companies', () => {
  it('two devices with the same company: one row, with everything typed on both', async () => {
    const s = await student();
    const [org] = await t.db.sql<{ id: string }>`
      insert into orbit.organizations (user_id, name, name_norm) values (${s.userId}::uuid, 'Stripe', 'stripe')
      returning id::text as id`;
    const [first, second] = [id(), id()];
    const [a] = await s.push({
      table: 'target_companies',
      id: first,
      row: { nameRaw: 'Stripe', priority: 2, status: 'researching', notes: 'Payments team', role: 'Intern' },
    });
    expect(a!.row).toMatchObject({ organizationId: org!.id });
    const change = {
      table: 'target_companies',
      id: second,
      row: {
        nameRaw: 'Stripe, Inc.',
        priority: 1,
        status: 'applied',
        statusChangedAt: '2026-12-01T00:00:00.000Z',
        notes: 'Met Sam at the fair',
        deadline: 'Jan 5',
        role: 'New grad',
      },
    };
    const [b] = await s.push(change);
    expect(b!.row).toMatchObject({
      id: first,
      priority: 1,
      status: 'applied',
      deadline: 'Jan 5',
      role: 'Intern',
      notes: 'Payments team\n\nMet Sam at the fair\n\nRole: New grad',
    });
    // sent again because the answer was lost: nothing is said twice
    const [again] = await s.push(change);
    expect(again!.row).toMatchObject({ id: first, notes: b!.row!.notes });
    expect((await s.device()('target_companies')).rows).toHaveLength(1);
  });

  it('two at once in one push are joined too, and an edit touches only what changed', async () => {
    const s = await student();
    const [first, second] = [id(), id()];
    await s.push(
      { table: 'target_companies', id: first, row: { nameRaw: 'Figma', notes: 'A' } },
      { table: 'target_companies', id: second, row: { nameRaw: 'figma', notes: 'B' } },
    );
    await s.push({ table: 'target_companies', id: first, row: { patch: true, notes: 'typed on the phone' } });
    await s.push({ table: 'target_companies', id: first, row: { patch: true, priority: 3 } });
    const { rows } = await s.device()('target_companies');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ notes: 'typed on the phone', priority: 3 });
  });

  it('a plan: the one built last stands, a step ticked off later is kept', async () => {
    const s = await student();
    const [mine, theirs] = [id(), id()];
    const plan = (over: Json) => ({ targetCompanyId: id(), planKey: 'tp:c:intern', ...over });
    await s.push({
      table: 'target_plans',
      id: mine,
      row: plan({ builtAt: '2026-12-02T00:00:00.000Z', data: { steps: ['new'], cold: true } }),
    });
    const [old] = await s.push({
      table: 'target_plans',
      id: theirs,
      row: plan({ builtAt: '2026-12-01T00:00:00.000Z', data: { steps: ['old'] } }),
    });
    expect(old!.row).toMatchObject({ id: 'tp:c:intern', steps: ['new'] });
    const [r] = await s.push({
      table: 'target_plans',
      id: mine,
      row: { patch: true, builtAt: '2026-12-02T00:00:00.000Z', data: { steps: ['done'], cold: null } },
    });
    expect(r!.row).toMatchObject({ steps: ['done'], builtAt: expect.any(String) });
    expect(r!.row).not.toHaveProperty('cold');
  });
});

describe('batches', () => {
  it('keep every other field of the row, and an edit keeps the ones it does not name', async () => {
    const s = await student();
    const [person, draft, rowId] = [id(), id(), id()];
    await s.push({
      table: 'send_batches',
      id: rowId,
      row: {
        name: 'Fintech',
        personIds: [person],
        draftIds: [],
        createdAt: '2026-12-01T00:00:00.000Z',
        data: { pace: 'steady', groupOf: { [person]: 'grp_1' }, notes: { [person]: 'met at the fair' } },
      },
    });
    await s.push({
      table: 'send_batches',
      id: rowId,
      row: { patch: true, draftIds: [draft], data: { pace: 'gentle' } },
    });
    const { rows } = await s.device()('send_batches');
    expect(rows[0]).toMatchObject({
      name: 'Fintech',
      personIds: [person],
      draftIds: [draft],
      pace: 'gentle',
      groupOf: { [person]: 'grp_1' },
      notes: { [person]: 'met at the fair' },
    });
    expect(rows[0]).not.toHaveProperty('data');
    expect(Date.parse(String(rows[0]!.createdAt))).toBe(Date.parse('2026-12-01T00:00:00.000Z'));
  });
});

describe('the cards on Today', () => {
  const far = '2030-01-01T00:00:00.000Z';
  const card = (over: Json = {}): Json => ({
    kind: 'needs_you',
    dedupeKey: 'needs_you:m1',
    reasonText: 'mine',
    status: 'pending',
    expiresAt: far,
    ...over,
  });

  it('a card both raised is one row: the words stay the server’s, the decision is the student’s', async () => {
    const s = await student();
    const now = new Date();
    const serverId = await raiseCard(t.db, s.userId, {
      kind: 'needs_you',
      dedupeKey: 'needs_you:m1',
      reasonText: 'the server’s',
      now,
    });
    const [r] = await s.push({ table: 'suggestions', id: id(), row: card() });
    expect(r!.row).toMatchObject({
      id: serverId,
      reasonText: 'the server’s',
      origin: 'server',
      status: 'pending',
    });
    const [d] = await s.push({
      table: 'suggestions',
      id: serverId,
      row: {
        patch: true,
        from: 'pending',
        status: 'dismissed',
        reasonText: 'x',
        decidedAt: now.toISOString(),
      },
    });
    expect(d!.row).toMatchObject({ status: 'dismissed', reasonText: 'the server’s' });
    // raised again by a job, and pushed again by a device that never heard: still dismissed
    await raiseCard(t.db, s.userId, {
      kind: 'needs_you',
      dedupeKey: 'needs_you:m1',
      reasonText: 'again',
      now,
    });
    await settleCard(t.db, s.userId, 'needs_you:m1', 'done', now);
    const [late] = await s.push({ table: 'suggestions', id: id(), row: card() });
    expect(late!.row).toMatchObject({ id: serverId, status: 'dismissed' });
    // Undo, on the device that dismissed it
    const [undo] = await s.push({
      table: 'suggestions',
      id: serverId,
      row: { patch: true, from: 'dismissed', status: 'pending' },
    });
    expect(undo!.row).toMatchObject({ status: 'pending', decidedAt: null });
    // a browser never expires a card the server raised
    const [e] = await s.push({
      table: 'suggestions',
      id: serverId,
      row: { patch: true, from: 'pending', status: 'expired' },
    });
    expect(e!.row).toMatchObject({ status: 'pending' });
  });

  it('a card the browser raised first becomes the server’s when it raises it, and is noticed once', async () => {
    const s = await student();
    const rowId = id();
    const [r] = await s.push({ table: 'suggestions', id: rowId, row: card({ origin: 'server' }) });
    expect(r!.row).toMatchObject({ origin: 'browser' });
    const notify = { kind: 'needs_you', title: 'Dan asked one thing' };
    for (let i = 0; i < 2; i++)
      expect(
        await raiseCard(t.db, s.userId, {
          kind: 'needs_you',
          dedupeKey: 'needs_you:m1',
          reasonText: 'the server’s',
          now: new Date(),
          notify,
        }),
      ).toBe(rowId);
    expect(await stored('suggestions', rowId)).toMatchObject({
      origin: 'server',
      reason_text: 'the server’s',
    });
    expect(await t.db.sql`select 1 from orbit.notifications where user_id = ${s.userId}::uuid`).toHaveLength(
      1,
    );
  });

  it('a decision is not undone by a device that did not know of it, and the later of two stands', async () => {
    const s = await student();
    const rowId = id();
    await s.push({ table: 'suggestions', id: rowId, row: card() });
    const say = (row: Json) => s.push({ table: 'suggestions', id: rowId, row: { patch: true, ...row } });
    await say({ from: 'pending', status: 'done', decidedAt: '2026-12-02T00:00:00.000Z' });
    expect((await say({ from: 'pending', status: 'snoozed', snoozedUntil: far }))[0]!.row).toMatchObject({
      status: 'done',
      snoozedUntil: null,
    });
    const earlier = { from: 'pending', status: 'dismissed', decidedAt: '2026-12-01T00:00:00.000Z' };
    expect((await say(earlier))[0]!.row).toMatchObject({ status: 'done' });
    const after = { from: 'pending', status: 'dismissed', decidedAt: '2026-12-03T00:00:00.000Z' };
    expect((await say(after))[0]!.row).toMatchObject({ status: 'dismissed' });
  });

  it('a draft in one browser only is still named, and an open card past its time comes down expired', async () => {
    const s = await student();
    const draft = id();
    await s.push({
      table: 'suggestions',
      id: id(),
      row: card({ draftRef: draft, expiresAt: '2020-01-01T00:00:00.000Z' }),
    });
    expect((await s.device()('suggestions')).rows[0]).toMatchObject({
      outboundMessageId: draft,
      status: 'expired',
    });
  });
});

describe('briefs', () => {
  it('one a day of a kind: the newest built stands, and opened stays opened', async () => {
    const s = await student();
    const [first, second] = [id(), id()];
    const brief = (at: string, summaryText: string, over: Json = {}): Json => ({
      kind: 'daily',
      briefDate: '2026-12-20',
      generatedAt: at,
      data: { summaryText, suggestionIds: [] },
      ...over,
    });
    await s.push({
      table: 'briefs',
      id: first,
      row: brief('2026-12-20T08:00:00.000Z', 'eight', { openedAt: '2026-12-20T08:05:00.000Z' }),
    });
    const [r] = await s.push({ table: 'briefs', id: second, row: brief('2026-12-20T09:00:00.000Z', 'nine') });
    expect(r!.row).toMatchObject({ id: first, summaryText: 'nine', briefDate: '2026-12-20' });
    expect(r!.row!.openedAt).toBeTruthy();
    const [old] = await s.push({
      table: 'briefs',
      id: first,
      row: brief('2026-12-20T07:00:00.000Z', 'seven'),
    });
    expect(old!.row).toMatchObject({ summaryText: 'nine' });
    // the recap of that day is another one
    await s.push({
      table: 'briefs',
      id: id(),
      row: brief('2026-12-20T09:00:00.000Z', 'week', { kind: 'recap' }),
    });
    expect((await s.device()('briefs')).rows).toHaveLength(2);
  });
});

describe('conversations', () => {
  async function talk(s: Awaited<ReturnType<typeof student>>) {
    const [conv, message] = [id(), id()];
    const results = await s.push(
      {
        table: 'chat_conversations',
        id: conv,
        row: { title: 'Stripe', model: 'm', resolved: [{ a: 1 }], activeAt: '2026-12-01T00:00:00.000Z' },
      },
      {
        table: 'chat_messages',
        id: message,
        row: { conversationId: conv, seq: 1, role: 'user', content: [{ type: 'text', text: 'who?' }] },
      },
      {
        table: 'chat_messages',
        id: id(),
        row: { conversationId: conv, seq: 2, role: 'assistant', content: 'plain words' },
      },
      {
        table: 'chat_actions',
        id: id(),
        row: {
          actionId: 'conf_1',
          conversationId: conv,
          toolName: 'send_email',
          status: 'pending',
          input: { a: 1 },
        },
      },
      {
        table: 'chat_actions',
        id: id(),
        row: {
          actionId: 'toolu_1',
          conversationId: conv,
          toolName: 'search',
          status: 'running',
          input: null,
        },
      },
    );
    expect(results.every((r) => r.ok)).toBe(true);
    // the words are not sent back
    expect(results[1]!.row).toBeUndefined();
    return { conv, message };
  }

  it('come down whole, and what waits for Approve elsewhere comes down as over', async () => {
    const s = await student();
    const { conv } = await talk(s);
    const d = s.device();
    expect((await d('chat_conversations')).rows[0]).toMatchObject({
      id: conv,
      title: 'Stripe',
      resolved: [{ a: 1 }],
      updatedAt: expect.stringContaining('2026-12-01'),
    });
    const { rows } = await s.device()('chat_messages');
    rows.sort((a, b) => Number(a.seq) - Number(b.seq));
    expect(rows.map((r) => r.content)).toEqual([[{ type: 'text', text: 'who?' }], 'plain words']);
    const actions = (await s.device()('chat_actions')).rows;
    expect(actions.map((a) => [a.id, a.status]).sort()).toEqual([
      ['conf_1', 'expired'],
      ['toolu_1', 'expired'],
    ]);
  });

  it('a message is said once, an action that ended stays ended, and the last activity only moves on', async () => {
    const s = await student();
    const { conv, message } = await talk(s);
    await s.push(
      {
        table: 'chat_messages',
        id: message,
        row: { conversationId: conv, seq: 1, role: 'user', content: 'changed' },
      },
      {
        table: 'chat_actions',
        id: id(),
        row: {
          actionId: 'toolu_1',
          conversationId: conv,
          toolName: 'search',
          status: 'done',
          envelope: { kind: 'ok' },
        },
      },
      {
        table: 'chat_actions',
        id: id(),
        row: { actionId: 'toolu_1', conversationId: conv, toolName: 'search', status: 'pending' },
      },
      {
        table: 'chat_conversations',
        id: conv,
        row: { patch: true, title: 'New', activeAt: '2026-11-01T00:00:00.000Z' },
      },
    );
    expect((await stored('chat_messages', message))!.content).toEqual([{ type: 'text', text: 'who?' }]);
    const done = (await s.device()('chat_actions')).rows.find((a) => a.id === 'toolu_1');
    expect(done).toMatchObject({ status: 'done', envelope: { kind: 'ok' } });
    expect((await s.device()('chat_conversations')).rows[0]).toMatchObject({
      title: 'New',
      updatedAt: expect.stringContaining('2026-12-01'),
    });
  });

  it('taken away: the words go from the server, and a late message to it is let go', async () => {
    const s = await student();
    const { conv, message } = await talk(s);
    await s.push({ table: 'chat_conversations', id: conv, op: 'delete' });
    expect(await stored('chat_messages', message)).toMatchObject({ content: null });
    expect((await stored('chat_messages', message))!.deleted_at).not.toBeNull();
    const [late] = await s.push({
      table: 'chat_messages',
      id: id(),
      row: { conversationId: conv, seq: 3, role: 'user', content: 'late' },
    });
    expect(late).toMatchObject({ ok: true });
    const d = await s.device()('chat_messages');
    expect(d.rows).toEqual([]);
    expect(d.gone).toHaveLength(2);
  });

  it('a message waits for its conversation, and never lands in someone else’s', async () => {
    const [a, b] = [await student(), await student()];
    const { conv } = await talk(a);
    for (const conversationId of [conv, id()])
      expect(
        (
          await b.push({
            table: 'chat_messages',
            id: id(),
            row: { conversationId, seq: 1, role: 'user', content: 'x' },
          })
        )[0],
      ).toMatchObject({ ok: false, error: { code: 'missing_ref' } });
  });
});
