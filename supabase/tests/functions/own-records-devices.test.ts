/**
 * The student's own records on two devices, with both sides real: the browser's sync (apps/web/src/engine/serverSync.ts
 * and ownRows.ts, on fake-indexeddb) against the real /sync/push and /sync/pull on PGlite. A device is the whole of its
 * browser database, put away and taken out again. Covered: what two browsers held from before this goes up once and
 * becomes one of each; every id inside a record names a row of the browser it is read in; edits, removals and Undo; a
 * change waiting on one device while the other's arrives; a conversation carried on elsewhere, with nothing left to
 * approve there; and another student signing in to the same browser.
 */
import '../../../apps/web/src/test/setup.ts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ChatStore } from '../../../apps/web/src/chat/agent/store.ts';
import { db, wipeDatabase } from '../../../apps/web/src/db/schema.ts';
import { adoptAccountUser } from '../../../apps/web/src/engine/accountMode.ts';
import {
  flushQueue,
  installOutboxHooks,
  pullNow,
  resetServerSyncForTests,
} from '../../../apps/web/src/engine/serverSync.ts';
import { addTarget } from '../../../apps/web/src/engine/targets.ts';
import { setOrbitApiFetchForTests } from '../../../apps/web/src/integrations/orbitApi.ts';
import { leaveFakeApi, signInToFakeApi } from '../../../apps/web/src/test/account.ts';
import { createFakeOrbitApi } from '../../../apps/web/src/test/fakeOrbitApi.ts';
import type { User } from '../../../packages/core/src/types.ts';
import { newId } from '../../../packages/core/src/util/ids.ts';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { raiseCard } from '../../functions/_shared/replies/cards.ts';
import { createSession } from '../../functions/_shared/session.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import { freshDb, makeUser, type TestDb } from '../helpers/pglite.ts';

const BASE = 'https://ref.supabase.co/functions/v1/orbit-api';
const SECRET = 'c2Vzc2lvbi1zZWNyZXQtcGxhY2Vob2xkZXItMzItYnl0ZXMhIQ==';
const at = '2026-12-20T12:00:00.000Z';
const far = '2030-01-01T00:00:00.000Z';

let t: TestDb;
let h: (r: Request) => Promise<Response>;
let offline = false;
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
  installOutboxHooks();
});
afterAll(async () => {
  await t.pg.close();
});
beforeEach(async () => {
  offline = false;
  await wipeDatabase();
});
afterEach(async () => {
  // a change still being noted is written before the next test puts this database away
  await flushQueue();
  await leaveFakeApi();
});

// ---- a student with two devices ----------------------------------------------------------------------------------------

type Kept = Map<string, { key: unknown; value: unknown }[]>;

async function putAway(): Promise<Kept> {
  await flushQueue();
  const kept: Kept = new Map();
  for (const table of db.tables) {
    const rows: { key: unknown; value: unknown }[] = [];
    await table.toCollection().each((value, c) => rows.push({ key: c.primaryKey, value }));
    kept.set(table.name, rows);
  }
  return kept;
}

/** Written past the hooks: this is the database as it was, not something the student did. */
async function takeOut(kept: Kept): Promise<void> {
  await wipeDatabase();
  for (const table of db.tables) {
    const rows = kept.get(table.name) ?? [];
    if (rows.length) await rawPut(table, rows);
  }
}

async function rawPut(table: (typeof db.tables)[number], rows: { key: unknown; value: unknown }[]) {
  await new Promise<void>((resolve, reject) => {
    const tx = (db.backendDB() as IDBDatabase).transaction(table.name, 'readwrite');
    const store = tx.objectStore(table.name);
    for (const r of rows)
      store.keyPath == null ? store.put(r.value, r.key as IDBValidKey) : store.put(r.value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** Rows that were in this browser before Orbit sent them anywhere: nothing about them is queued. */
async function before(table: string, ...rows: Record<string, unknown>[]) {
  await rawPut(
    db.table(table),
    rows.map((value) => ({ key: value.id, value })),
  );
}

async function signIn(userId: string): Promise<User> {
  const token = (await createSession(t.db, { secret: SECRET }, userId)).accessToken;
  const fake = createFakeOrbitApi();
  const { api, user } = await signInToFakeApi({ user: { ...fake.state.user, id: userId } });
  setOrbitApiFetchForTests(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const route = /\/sync\/(push|pull)$/.exec(url)?.[0];
    if (!route) return api.fetch(input, init);
    if (offline) throw new TypeError('fetch failed');
    return h(
      new Request(`${BASE}${route}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: init?.body as string,
      }),
    );
  });
  return user;
}

async function twoDevices() {
  const userId = await makeUser(t.db);
  const [p] = await t.db.sql<{ id: string }>`
    insert into orbit.people (user_id, display_name, name_norm) values (${userId}::uuid, 'Dana Lee', 'dana lee')
    returning id::text as id`;
  const user = await signIn(userId);
  const start = await putAway();
  const devices: Record<'a' | 'b', Kept> = { a: start, b: start };
  let on: 'a' | 'b' | undefined;
  /** Do this on that device. */
  const use = async <T>(name: 'a' | 'b', fn: () => Promise<T>): Promise<T> => {
    if (on !== name) {
      if (on) devices[on] = await putAway();
      await takeOut(devices[name]);
      resetServerSyncForTests();
      on = name;
    }
    return fn();
  };
  /** That device pushes and pulls; twice, as a page left open does. */
  const sync = (name: 'a' | 'b') =>
    use(name, async () => {
      await flushQueue();
      for (let i = 0; i < 2; i++) expect(await pullNow(userId)).toMatchObject({ ok: true });
      expect(await db.outbox.toArray()).toEqual([]);
    });
  return { userId, user, person: p!.id, use, sync };
}

/** Whether this browser has the row. */
const has = async (dexie: string, id: string) => !!(await db.table(dexie).get(id));

/** A company with a plan, its card, the day's brief, a batch and a conversation, as one browser made them. */
async function oldAccount(
  userId: string,
  person: string,
  o: { company: string; notes: string; built: string },
) {
  const ids = {
    tc: newId('tc'),
    ai: newId('ai'),
    s: newId('s'),
    b: newId('b'),
    out: newId('out'),
    batch: newId('batch'),
    conv: newId('conv'),
    cm: newId('cm'),
  };
  const plan = `tp:${ids.tc}:intern`;
  await before('outbound', {
    id: ids.out,
    userId,
    personId: person,
    channel: 'email',
    kind: 'intro',
    body: 'Hi Dana',
    status: 'draft',
    createdAt: at,
  });
  await before('targetCompanies', {
    id: ids.tc,
    userId,
    nameRaw: o.company,
    priority: 2,
    status: 'researching',
    notes: o.notes,
  });
  await before('actionItems', {
    id: ids.ai,
    userId,
    personId: person,
    text: 'Send Dana the deck',
    dueAt: far,
    status: 'open',
    createdAt: at,
  });
  await before('suggestions', {
    id: ids.s,
    userId,
    kind: 'outreach',
    personId: person,
    outboundMessageId: ids.out,
    briefId: ids.b,
    priorityScore: 0.7123456789,
    reasonText: 'She knows the team',
    signals: { a: 1 },
    payload: { targetCompanyId: ids.tc, planId: plan },
    status: 'pending',
    dedupeKey: `plan:${plan}:${person}`,
    carriedOver: 0,
    expiresAt: far,
    createdAt: at,
  });
  await before('targetPlans', {
    id: plan,
    userId,
    targetCompanyId: ids.tc,
    builtAt: o.built,
    posting: { title: 'Intern' },
    steps: [{ personId: person, role: 'team', suggestionId: ids.s, when: { kind: 'today', at } }],
    inPipeline: [],
    more: 2,
    suggestionIds: [ids.s],
  });
  await before('briefs', {
    id: ids.b,
    userId,
    kind: 'daily',
    briefDate: '2026-12-20',
    generatedAt: o.built,
    suggestionIds: [ids.s],
    summaryText: `from ${o.company}`,
    stats: { drafts: 1 },
  });
  await before('batches', {
    id: ids.batch,
    userId,
    name: o.company,
    createdAt: at,
    personIds: [person],
    draftIds: [ids.out],
    pace: 'steady',
    groupOf: { [person]: 'grp_1' },
    notes: { [person]: 'met at the fair' },
    wroteFrom: { [ids.out]: 'abc' },
  });
  await before('chatConversations', {
    id: ids.conv,
    userId,
    title: o.company,
    model: 'm',
    createdAt: at,
    updatedAt: at,
  });
  await before('chatMessages', {
    id: ids.cm,
    userId,
    conversationId: ids.conv,
    seq: 1,
    role: 'user',
    content: [{ type: 'text', text: `about ${ids.tc} and ${person}` }],
    createdAt: at,
  });
  await before('chatActions', {
    id: `conf_${crypto.randomUUID()}`,
    userId,
    conversationId: ids.conv,
    messageId: ids.cm,
    toolName: 'send_email',
    input: { suggestionId: ids.s },
    status: 'pending',
    summary: 'Send it?',
    expiresAt: far,
    createdAt: at,
    updatedAt: at,
  });
  return { ...ids, plan };
}

describe('what two browsers held from before', () => {
  it('goes up once, is one of each on both, and every id names a row there', async () => {
    const s = await twoDevices();
    const A = await s.use('a', () =>
      oldAccount(s.userId, s.person, {
        company: 'Stripe, Inc.',
        notes: 'on A',
        built: '2026-12-20T08:00:00.000Z',
      }),
    );
    const B = await s.use('b', () =>
      oldAccount(s.userId, s.person, { company: 'stripe', notes: 'on B', built: '2026-12-20T09:00:00.000Z' }),
    );
    await s.sync('a');
    await s.sync('b');
    await s.sync('a');
    await s.sync('b');

    for (const [name, mine] of [
      ['a', A],
      ['b', B],
    ] as const)
      await s.use(name, async () => {
        const [tc] = await db.targetCompanies.toArray();
        expect(await db.targetCompanies.count()).toBe(1);
        // under the id this browser made, with what was typed on both
        expect(tc).toMatchObject({ id: mine.tc, notes: 'on A\n\non B' });
        expect(await db.actionItems.toArray()).toMatchObject([
          { id: mine.ai, personId: s.person, dueAt: far },
        ]);

        const [card] = await db.suggestions.toArray();
        expect(await db.suggestions.count()).toBe(1);
        expect(card).toMatchObject({
          id: mine.s,
          dedupeKey: `plan:${mine.plan}:${s.person}`,
          payload: { targetCompanyId: mine.tc, planId: mine.plan },
          briefId: mine.b,
        });

        // the plan and the brief built last, named as this browser names them
        expect(await db.targetPlans.toArray()).toMatchObject([
          {
            id: mine.plan,
            targetCompanyId: mine.tc,
            builtAt: '2026-12-20T09:00:00.000Z',
            suggestionIds: [mine.s],
            steps: [{ personId: s.person, suggestionId: mine.s }],
          },
        ]);
        expect(await db.briefs.toArray()).toMatchObject([
          { id: mine.b, summaryText: 'from stripe', suggestionIds: [mine.s], briefDate: '2026-12-20' },
        ]);

        // batches and conversations are never the same one: both are on both
        const batches = await db.batches.toArray();
        expect(batches.map((b) => b.name).sort()).toEqual(['Stripe, Inc.', 'stripe']);
        for (const b of batches)
          expect(b).toMatchObject({
            groupOf: { [s.person]: 'grp_1' },
            notes: { [s.person]: 'met at the fair' },
          });
        const own = batches.find((b) => b.id === mine.batch)!;
        expect(own).toMatchObject({ draftIds: [mine.out], wroteFrom: { [mine.out]: 'abc' } });
        expect(card!.outboundMessageId).toBeTruthy();

        expect(await db.chatConversations.count()).toBe(2);
        const words = (await db.chatMessages.toArray()).map((m) => JSON.stringify(m.content));
        expect(words).toHaveLength(2);
        for (const w of words) expect(w).toContain(`about ${mine.tc} and ${s.person}`);
        // what waits for Approve does so only where it was asked
        const actions = await db.chatActions.toArray();
        expect(actions.map((x) => [x.conversationId === mine.conv, x.status, !!x.away]).sort()).toEqual([
          [false, 'expired', true],
          [true, 'pending', false],
        ]);
        for (const x of actions) {
          expect(await has('chatConversations', x.conversationId)).toBe(true);
          expect(await has('chatMessages', x.messageId!)).toBe(true);
          expect(x.input).toEqual({ suggestionId: mine.s });
        }
      });

    const [n] = await t.db.sql<Record<string, number>>`
      select (select count(*) from orbit.target_companies where user_id = ${s.userId}::uuid)::int as companies,
             (select count(*) from orbit.action_items where user_id = ${s.userId}::uuid)::int as reminders,
             (select count(*) from orbit.suggestions where user_id = ${s.userId}::uuid)::int as cards,
             (select count(*) from orbit.target_plans where user_id = ${s.userId}::uuid)::int as plans,
             (select count(*) from orbit.briefs where user_id = ${s.userId}::uuid)::int as briefs`;
    expect(n).toEqual({ companies: 1, reminders: 1, cards: 1, plans: 1, briefs: 1 });
  });

  it('the same words twice on both devices stay two reminders', async () => {
    const s = await twoDevices();
    for (const d of ['a', 'b'] as const)
      await s.use(d, () =>
        before(
          'actionItems',
          { id: newId('ai'), userId: s.userId, text: 'Call home', status: 'open', createdAt: at },
          { id: newId('ai'), userId: s.userId, text: 'call  home', status: 'done', createdAt: far },
        ),
      );
    for (const d of ['a', 'b', 'a'] as const) await s.sync(d);
    await s.use('a', async () =>
      expect((await db.actionItems.toArray()).map((x) => x.status).sort()).toEqual(['done', 'open']),
    );
  });
});

describe('after that', () => {
  it('a reminder made here is there, ticked off there is ticked off here, removed here is gone there', async () => {
    const s = await twoDevices();
    const ai = newId('ai');
    await s.use('a', () =>
      db.actionItems.add({
        id: ai,
        userId: s.userId,
        personId: s.person,
        text: 'Call',
        status: 'open',
        createdAt: at,
      }),
    );
    await s.sync('a');
    await s.sync('b');
    const there = await s.use('b', async () => (await db.actionItems.toArray())[0]!);
    expect(there).toMatchObject({ text: 'Call', personId: s.person, createdAt: at });
    await s.use('b', () => db.actionItems.update(there.id, { status: 'done' }));
    await s.sync('b');
    await s.sync('a');
    await s.use('a', async () => {
      expect(await db.actionItems.toArray()).toMatchObject([{ id: ai, status: 'done' }]);
      await db.actionItems.delete(ai);
    });
    await s.sync('a');
    await s.sync('b');
    await s.use('b', async () => expect(await db.actionItems.count()).toBe(0));
  });

  it('two edits to one company, neither device having heard of the other, are both kept', async () => {
    const s = await twoDevices();
    expect((await s.use('a', () => addTarget(s.userId, 'Figma'))).status).toBe('added');
    await s.sync('a');
    await s.sync('b');
    const id = (d: 'a' | 'b') => s.use(d, async () => (await db.targetCompanies.toArray())[0]!.id);
    const [a, b] = [await id('a'), await id('b')];
    expect(b).not.toBe(a);
    await s.use('a', () => db.targetCompanies.update(a, { notes: 'typed on A', deadline: 'Jan 5' }));
    await s.use('b', () => db.targetCompanies.update(b, { priority: 1 }));
    for (const d of ['a', 'b', 'a'] as const) await s.sync(d);
    for (const d of ['a', 'b'] as const)
      await s.use(d, async () =>
        expect(await db.targetCompanies.toArray()).toMatchObject([
          { notes: 'typed on A', deadline: 'Jan 5', priority: 1 },
        ]),
      );
    // the deadline taken off again is off there too
    await s.use('a', () => db.targetCompanies.update(a, { deadline: undefined }));
    await s.sync('a');
    await s.sync('b');
    await s.use('b', async () => expect((await db.targetCompanies.toArray())[0]!.deadline).toBeUndefined());
  });

  it('Undo brings a removed company back on both, also when the removal had already gone up', async () => {
    const s = await twoDevices();
    await s.use('a', () => addTarget(s.userId, 'Figma'));
    await s.sync('a');
    await s.sync('b');
    const row = await s.use('a', async () => (await db.targetCompanies.toArray())[0]!);
    await s.use('a', () => db.targetCompanies.delete(row.id));
    await s.sync('a');
    await s.use('a', () => db.targetCompanies.put(row));
    await s.sync('a');
    await s.sync('b');
    for (const d of ['a', 'b'] as const)
      await s.use(d, async () =>
        expect(await db.targetCompanies.toArray()).toMatchObject([{ nameRaw: 'Figma' }]),
      );
    // put away and put back before either went up
    await s.use('a', async () => {
      await db.targetCompanies.delete(row.id);
      await db.targetCompanies.put({ ...row, notes: 'kept' });
    });
    await s.sync('a');
    await s.sync('b');
    await s.use('b', async () =>
      expect((await db.targetCompanies.toArray())[0]).toMatchObject({ notes: 'kept' }),
    );
  });

  it('a change waiting to go up is not written over by what comes down', async () => {
    const s = await twoDevices();
    await s.use('a', () => addTarget(s.userId, 'Figma'));
    await s.sync('a');
    await s.sync('b');
    await s.use('a', async () => {
      const [c] = await db.targetCompanies.toArray();
      await db.targetCompanies.update(c!.id, { notes: 'from A' });
    });
    await s.sync('a');
    await s.use('b', async () => {
      const [c] = await db.targetCompanies.toArray();
      offline = true;
      await db.targetCompanies.update(c!.id, { role: 'typed offline' });
      await pullNow(s.userId);
      expect((await db.targetCompanies.toArray())[0]).toMatchObject({ role: 'typed offline' });
      expect(await db.outbox.count()).toBe(1);
      offline = false;
    });
    await s.sync('b');
    await s.use('b', async () =>
      expect((await db.targetCompanies.toArray())[0]).toMatchObject({
        role: 'typed offline',
        notes: 'from A',
      }),
    );
  });

  it('a card put away on one device is put away on the other, and one the server raises lands on the one here', async () => {
    const s = await twoDevices();
    const m = crypto.randomUUID();
    const card = {
      userId: s.userId,
      kind: 'needs_you' as const,
      personId: s.person,
      priorityScore: 0.7,
      reasonText: 'mine',
      signals: {},
      payload: { messageId: m, undo: { chatId: 'x' } },
      status: 'pending' as const,
      dedupeKey: `needs_you:${m}`,
      carriedOver: 0,
      expiresAt: far,
      createdAt: at,
    };
    const here = newId('s');
    await s.use('a', () => db.suggestions.add({ ...card, id: here }));
    await raiseCard(t.db, s.userId, {
      kind: 'needs_you',
      dedupeKey: `needs_you:${m}`,
      personId: s.person,
      reasonText: 'the server’s',
      payload: { messageId: m },
      now: new Date(),
    });
    await s.sync('a');
    await s.use('a', async () => {
      expect(await db.suggestions.toArray()).toMatchObject([
        { id: here, reasonText: 'the server’s', payload: { messageId: m, undo: { chatId: 'x' } } },
      ]);
      await db.suggestions.update(here, { status: 'dismissed', decidedAt: at });
    });
    await s.sync('a');
    await s.use('b', () => db.suggestions.add({ ...card, id: newId('s') }));
    await s.sync('b');
    await s.use('b', async () =>
      expect(await db.suggestions.toArray()).toMatchObject([{ status: 'dismissed' }]),
    );
    // Undo, on the other device this time
    await s.use('b', async () => {
      const [c] = await db.suggestions.toArray();
      await db.suggestions.update(c!.id, { status: 'pending', decidedAt: undefined });
    });
    await s.sync('b');
    await s.sync('a');
    await s.use('a', async () => {
      const [c] = await db.suggestions.toArray();
      expect(c).toMatchObject({ id: here, status: 'pending' });
      expect(c!.decidedAt).toBeUndefined();
    });
  });

  it('a conversation goes on elsewhere, and what both said at once is all there, each run whole', async () => {
    const s = await twoDevices();
    const store = new ChatStore();
    const conv = await s.use('a', () =>
      store.createConversation({ userId: s.userId, model: 'm', temporary: false, now: new Date(at) }),
    );
    const say = (d: 'a' | 'b', id: string, role: 'user' | 'assistant', content: unknown, minute: number) =>
      s.use(d, () => store.append(id, { role, content }, new Date(Date.parse(at) + minute * 60_000)));
    await say('a', conv.id, 'user', 'hello', 1);
    await say('a', conv.id, 'assistant', [{ type: 'text', text: 'hi' }], 2);
    await s.sync('a');
    await s.sync('b');
    const there = await s.use('b', async () => (await store.listConversations(s.userId))[0]!);
    expect(there.updatedAt).toBe('2026-12-20T12:02:00.000Z');
    // both go on without having heard of each other
    const use = [{ type: 'tool_use', id: 'toolu_1', name: 'x', input: {} }];
    const result = [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }];
    await say('a', conv.id, 'assistant', use, 3);
    await say('a', conv.id, 'user', result, 5);
    await say('b', there.id, 'user', 'meanwhile', 4);
    for (const d of ['a', 'b', 'a'] as const) await s.sync(d);
    const said = async (d: 'a' | 'b', id: string) =>
      s.use(d, async () => (await store.history(id)).map((m) => m.content));
    const whole = ['hello', [{ type: 'text', text: 'hi' }], use, result, 'meanwhile'];
    expect(await said('a', conv.id)).toEqual(whole);
    expect(await said('b', there.id)).toEqual(whole);
    // archived there, gone from the list here
    await s.use('b', () => store.archiveConversation(there.id));
    await s.sync('b');
    await s.sync('a');
    expect(await s.use('a', () => store.listConversations(s.userId))).toEqual([]);
  });

  it('a call still running on the other device does not stop the conversation here', async () => {
    const s = await twoDevices();
    const store = new ChatStore();
    const conv = await s.use('a', () =>
      store.createConversation({ userId: s.userId, model: 'm', temporary: false }),
    );
    await s.use('a', () =>
      store.append(conv.id, {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_9', name: 'x', input: {} }],
      }),
    );
    await s.sync('a');
    await s.sync('b');
    await s.use('b', async () => {
      const [c] = await store.listConversations(s.userId);
      await store.append(c!.id, { role: 'user', content: 'and now?' });
      const history = await store.history(c!.id);
      expect(history.map((m) => m.role)).toEqual(['assistant', 'user', 'user']);
      expect(history[1]!.content).toMatchObject([
        { type: 'tool_result', tool_use_id: 'toolu_9', is_error: true },
      ]);
    });
  });

  it('another student in the same browser sees nothing of it, and what the first had waiting is not lost', async () => {
    const s = await twoDevices();
    await s.use('a', () => addTarget(s.userId, 'Figma'));
    await s.sync('a');
    offline = true;
    await s.use('a', () => addTarget(s.userId, 'Ramp'));
    await flushQueue();
    await leaveFakeApi();
    offline = false;

    const otherId = await makeUser(t.db);
    await signIn(otherId);
    expect(await pullNow(otherId)).toMatchObject({ ok: true });
    expect(await db.targetCompanies.where('userId').equals(otherId).count()).toBe(0);
    expect(await t.db.sql`select 1 from orbit.target_companies where user_id = ${otherId}::uuid`).toEqual([]);
    await leaveFakeApi();

    const back = await signIn(s.userId);
    await adoptAccountUser({ ...back, onboarding: {} } as never);
    expect(await pullNow(s.userId)).toMatchObject({ ok: true });
    const rows = await t.db.sql<{ name_raw: string }>`
      select name_raw from orbit.target_companies where user_id = ${s.userId}::uuid order by name_raw`;
    expect(rows.map((r) => r.name_raw)).toEqual(['Figma', 'Ramp']);
    expect(await db.targetCompanies.where('userId').equals(s.userId).count()).toBe(2);
  });
});
