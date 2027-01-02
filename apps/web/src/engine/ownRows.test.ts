/**
 * The student's own records on their way up and down, against a server the test scripts (the two sides together, on a
 * real database, are supabase/tests/functions/own-records-devices.test.ts). Here: what is sent for each kind of change,
 * what waits and in what order, edits made while a push is out, a server from before these tables, long messages, no
 * push for each word of an answer, and nothing approved here that waits on another device.
 */
import type { TargetCompany, User } from '@orbit/core';
import { newId } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChatStore } from '../chat/agent/store';
import type { ChatAction, ChatMessage } from '../chat/types';
import { db, wipeDatabase } from '../db/schema';
import { setOrbitApiFetchForTests } from '../integrations/orbitApi';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { cleanStaleBatches } from './batch';
import { CONTENT_MAX, fitted, isNews, placed, queueEarlierRows } from './ownRows';
import {
  autoRetryStuck,
  describeChange,
  flushQueue,
  installOutboxHooks,
  pullNow,
  pushOutbox,
  stuckChanges,
} from './serverSync';

type Change = { table: string; op: string; id: string; row?: Record<string, unknown> };
type Answer = {
  row?: Record<string, unknown>;
  dropped?: string[];
  error?: { code: string; message: string };
};

let api: FakeOrbitApi;
let user: User;
/** what each push held */
let pushes: Change[][];
/** the server's answer to one change; nothing said is a plain ok */
let answer: (c: Change) => Answer | undefined;
/** something the student does while a push is out */
let meanwhile: (() => Promise<void>) | undefined;
const at = '2026-12-20T12:00:00.000Z';
const far = '2030-01-01T00:00:00.000Z';
const U = (n: number) => `0b8f6a0e-1111-4c2e-8d1a-${String(n).padStart(12, '0')}`;

beforeEach(async () => {
  await wipeDatabase();
  ({ api, user } = await signInToFakeApi());
  installOutboxHooks();
  pushes = [];
  answer = () => undefined;
  meanwhile = undefined;
  setOrbitApiFetchForTests(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.endsWith('/sync/push')) return api.fetch(input, init);
    const { changes } = JSON.parse(String(init?.body)) as { changes: Change[] };
    pushes.push(changes);
    await meanwhile?.();
    meanwhile = undefined;
    const results = changes.map((c) => {
      const a = answer(c);
      return { table: c.table, id: c.id, ok: !a?.error, ...a };
    });
    return new Response(JSON.stringify({ results }), { status: 200 });
  });
});
afterEach(async () => {
  await leaveFakeApi();
});

const sent = () => pushes.flat();
const push = async () => {
  await flushQueue();
  return pushOutbox();
};
const company = (over: Partial<TargetCompany> = {}): TargetCompany => ({
  id: newId('tc'),
  userId: user.id,
  nameRaw: 'Figma',
  priority: 2,
  status: 'researching',
  ...over,
});
const bare = (id: string) => id.replace(/^[a-z]+_/, '');
const reminder = (over: object = {}) => ({
  id: newId('ai'),
  userId: user.id,
  text: 'Call',
  status: 'open' as const,
  createdAt: at,
  ...over,
});
const conversation = () => ({
  id: newId('conv'),
  userId: user.id,
  title: '',
  model: 'm',
  createdAt: at,
  updatedAt: at,
});

describe('what is sent', () => {
  it('a row made here goes whole, then only what changed, then its removal', async () => {
    const c = company({ notes: 'x' });
    await db.targetCompanies.add(c);
    await push();
    await db.targetCompanies.update(c.id, { notes: undefined, role: 'intern' });
    await push();
    await db.targetCompanies.delete(c.id);
    await push();
    expect(sent()).toEqual([
      {
        table: 'target_companies',
        op: 'upsert',
        id: bare(c.id),
        row: { nameRaw: 'Figma', priority: 2, status: 'researching', notes: 'x', made: true },
      },
      {
        table: 'target_companies',
        op: 'upsert',
        id: bare(c.id),
        row: { notes: null, role: 'intern', patch: true },
      },
      { table: 'target_companies', op: 'delete', id: bare(c.id) },
    ]);
    expect(await db.outbox.count()).toBe(0);
  });

  it('a card says what it was before the student decided, and its small moves are not sent', async () => {
    const s = {
      id: newId('s'),
      userId: user.id,
      kind: 'outreach' as const,
      priorityScore: 0.5,
      reasonText: '',
      signals: {},
      payload: {},
      status: 'pending' as const,
      dedupeKey: 'k',
      carriedOver: 0,
      expiresAt: '2030-01-01T08:00:00.000Z',
      createdAt: at,
    };
    await db.suggestions.add(s as never);
    await push();
    await db.suggestions.update(s.id, { priorityScore: 0.6, expiresAt: '2030-01-01T09:00:00.000Z' });
    await flushQueue();
    expect(await db.outbox.count()).toBe(0);
    await db.suggestions.update(s.id, { status: 'dismissed', decidedAt: at });
    await push();
    expect(sent().at(-1)!.row).toEqual({ status: 'dismissed', decidedAt: at, from: 'pending', patch: true });
  });

  it('a company goes first, and its plan after the answer, for the company it turned out to be', async () => {
    const c = company();
    const plan = `tp:${c.id}:intern`;
    await db.targetCompanies.add(c);
    await db.targetPlans.add({
      id: plan,
      userId: user.id,
      targetCompanyId: c.id,
      builtAt: at,
      steps: [],
      inPipeline: [],
      more: 0,
      suggestionIds: [],
    } as never);
    // another device had it already
    answer = (x) =>
      x.table === 'target_companies' ? { row: { id: U(1), nameRaw: 'Figma', notes: 'there' } } : undefined;
    expect(await push()).toMatchObject({ ok: true, sent: 2 });
    expect(pushes.map((p) => p.map((x) => x.table))).toEqual([['target_companies'], ['target_plans']]);
    expect(pushes[1]![0]!.row).toMatchObject({ targetCompanyId: U(1), planKey: `tp:${U(1)}:intern` });
    expect(await db.targetCompanies.toArray()).toMatchObject([{ id: c.id, notes: 'there' }]);
    // and from here on it is that one
    await db.targetCompanies.update(c.id, { priority: 1 });
    await push();
    expect(sent().at(-1)).toMatchObject({ id: U(1), row: { priority: 1, patch: true } });
  });

  it('what is typed while a push is out is kept, and goes next', async () => {
    const c = company({ notes: 'first' });
    await db.targetCompanies.add(c);
    // not waited for: the note is still in memory when the answer comes
    meanwhile = async () => void (await db.targetCompanies.update(c.id, { notes: 'second' }));
    answer = () => ({ row: { id: U(1), nameRaw: 'Figma', notes: 'first', role: 'there' } });
    await push();
    expect(await db.targetCompanies.get(c.id)).toMatchObject({ notes: 'second', role: 'there' });
    answer = () => undefined;
    await push();
    expect(sent().at(-1)).toEqual({
      table: 'target_companies',
      op: 'upsert',
      id: U(1),
      row: { notes: 'second', patch: true },
    });
    expect(await db.outbox.count()).toBe(0);
  });

  it('a company removed while it was being joined is removed as the one it was joined to', async () => {
    const c = company();
    await db.targetCompanies.add(c);
    meanwhile = async () => void (await db.targetCompanies.delete(c.id));
    answer = (x) => (x.op === 'upsert' ? { row: { id: U(1), nameRaw: 'Figma' } } : undefined);
    await push();
    await push();
    expect(sent().at(-1)).toEqual({ table: 'target_companies', op: 'delete', id: U(1) });
    expect(await db.targetCompanies.count()).toBe(0);
  });

  it('a reminder whose person was not there yet goes again, with the person before it', async () => {
    const p = { id: newId('p'), userId: user.id, displayName: 'Dana', createdAt: at, updatedAt: at };
    await db.people.add(p as never);
    await push();
    pushes = [];
    await db.actionItems.add(reminder({ personId: p.id }));
    let first = true;
    answer = (c) => {
      if (c.table !== 'action_items' || !first) return undefined;
      first = false;
      return { dropped: ['personId'] };
    };
    await push();
    await push();
    expect(pushes.map((x) => x.map((c) => c.table))).toEqual([['action_items'], ['people', 'action_items']]);
    expect(pushes[1]![1]!.row).toMatchObject({ personId: bare(p.id), text: 'Call' });
    expect(await db.outbox.count()).toBe(0);
  });

  it('one bad row does not hold the others, and is named to the student only when it is something they wrote', async () => {
    const [a, b] = [reminder(), reminder({ text: 'Other' })];
    await db.actionItems.bulkAdd([a, b]);
    const conv = conversation();
    await db.chatConversations.add(conv);
    answer = (c) =>
      c.id === bare(a.id) || c.id === bare(conv.id)
        ? { error: { code: 'invalid', message: 'no' } }
        : undefined;
    await push();
    await push();
    expect((await stuckChanges()).map((e) => e.id)).toEqual([a.id]);
    expect(await describeChange({ table: 'action_items', id: a.id, op: 'upsert' })).toBe('a reminder');
    // the chat waits too, kept for the next build, and is not on the student's list
    expect((await db.outbox.toArray()).map((e) => e.table).sort()).toEqual([
      'action_items',
      'chat_conversations',
    ]);
    expect(await db.chatConversations.count()).toBe(1);
  });
});

describe('what was here before', () => {
  it('is queued once for each student, and never twice', async () => {
    const { rows } = { rows: [company(), company({ nameRaw: 'Ramp' })] };
    await db.targetCompanies.bulkAdd(rows);
    await flushQueue();
    await db.outbox.clear();
    await db.targetCompanies.add(company({ nameRaw: 'Someone else’s', userId: 'other' }));
    expect(await queueEarlierRows(user.id)).toBe(2);
    expect(await queueEarlierRows(user.id)).toBe(0);
    await push();
    expect(
      sent()
        .map((c) => c.row!.nameRaw)
        .sort(),
    ).toEqual(['Figma', 'Ramp']);
    // a row from before is an ordinary row to the server: nothing says it was just made
    expect(sent()[0]!.row).not.toHaveProperty('made');
  });

  it('is read from the start when an older Orbit had read past these tables', async () => {
    await pullNow(user.id);
    const old = btoa(JSON.stringify({ people: { t: at, k: U(1) }, suggestions: { t: at, k: U(2) } }));
    await db.kv.put({ key: 'serverSync.cursor', value: old });
    api.calls.length = 0;
    await pullNow(user.id);
    const asked = api.calls.find((c) => c.route === '/sync/pull')!.body.cursor as string;
    const opened = JSON.parse(atob(asked.replace(/-/g, '+').replace(/_/g, '/')));
    expect(opened).toEqual({ people: { t: at, k: U(1) } });
  });
});

describe('a server from before these tables', () => {
  it('leaves the changes waiting, says nothing, and sends them when it knows them', async () => {
    await db.actionItems.add(reminder());
    const no = { code: 'not_allowed', message: 'action_items cannot be changed from the app' };
    answer = (c) => (c.table === 'action_items' ? { error: no } : undefined);
    expect(await push()).toMatchObject({ ok: true, sent: 0, rejected: 0 });
    expect(await stuckChanges()).toEqual([]);
    expect(await autoRetryStuck()).toBeUndefined();
    expect(await db.outbox.toArray()).toMatchObject([{ attempts: 0 }]);
    // not asked again at once
    await push();
    expect(pushes).toHaveLength(1);
    // the page opened again later, on a server that knows them
    const { resetServerSyncForTests } = await import('./serverSync');
    resetServerSyncForTests();
    answer = () => undefined;
    await push();
    expect(await db.outbox.count()).toBe(0);
  });
});

describe('what comes down', () => {
  it('a row the student is changing is left, and a removal takes the row away', async () => {
    const mine = reminder();
    const other = reminder({ text: 'Other' });
    await db.actionItems.bulkAdd([mine, other]);
    await push();
    answer = () => ({ error: { code: 'internal', message: 'down' } });
    await db.actionItems.update(mine.id, { text: 'typed' });
    api.state.pages.push({
      changes: {
        action_items: [
          { id: bare(mine.id), userId: user.id, text: 'older', status: 'open', createdAt: at, updatedAt: at },
        ],
      },
      deleted: { action_items: [bare(other.id)] },
    });
    await pullNow(user.id);
    expect(await db.actionItems.toArray()).toMatchObject([{ id: mine.id, text: 'typed' }]);
  });

  it('the same rows again are no news, and cards or conversations alone never are', async () => {
    const row = {
      ...{ id: U(5), userId: user.id, text: 'Call', status: 'open', personId: null, dueAt: null },
      ...{ sourceTable: null, sourceId: null, createdAt: '2026-12-20T12:00:00+00:00', updatedAt: at },
    };
    api.state.pages.push({ changes: { action_items: [row] } }, { changes: { action_items: [row] } });
    const first = await pullNow(user.id);
    expect(first.changed).toBeTruthy();
    expect(await db.actionItems.toArray()).toEqual([
      { id: U(5), userId: user.id, text: 'Call', status: 'open', createdAt: at },
    ]);
    api.state.pages.push({ changes: { action_items: [row] } });
    expect((await pullNow(user.id)).changed).toBeFalsy();
    // and nothing that came down goes back up
    await flushQueue();
    expect(await db.outbox.count()).toBe(0);
    expect(isNews(['suggestions', 'briefs', 'chat_messages'])).toBe(false);
    expect(isNews(['suggestions', 'people'])).toBe(true);
  });

  it('a card keeps the message this browser wrote for it when the other device names one it does not have', async () => {
    const out = newId('out');
    const s = {
      ...{ id: newId('s'), userId: user.id, kind: 'outreach', priorityScore: 1, reasonText: '', signals: {} },
      ...{ payload: {}, status: 'pending', dedupeKey: 'k', carriedOver: 0, expiresAt: far, createdAt: at },
      outboundMessageId: out,
    };
    await db.outbound.add({ id: out, userId: user.id, status: 'draft', body: 'Hi' } as never);
    await db.suggestions.add(s as never);
    await push();
    const row = { ...s, id: bare(s.id), reasonText: 'new', outboundMessageId: U(3) };
    api.state.pages.push({ changes: { suggestions: [row] } });
    await pullNow(user.id);
    expect(await db.suggestions.toArray()).toMatchObject([{ reasonText: 'new', outboundMessageId: out }]);
    await db.outbound.update(out, { status: 'cancelled' });
    api.state.pages.push({ changes: { suggestions: [row] } });
    await pullNow(user.id);
    expect(await db.suggestions.toArray()).toMatchObject([{ outboundMessageId: U(3) }]);
  });

  it('a batch from another device is not discarded here for drafts this browser does not have', async () => {
    const batch = {
      userId: user.id,
      name: 'Fair',
      createdAt: '2020-01-01T00:00:00.000Z',
      personIds: [],
      draftIds: [U(9)],
      pace: 'steady',
    };
    await db.batches.bulkAdd([{ ...batch, id: U(7) } as never, { ...batch, id: newId('batch') } as never]);
    expect(await cleanStaleBatches(user.id)).toBe(1);
    expect(await db.batches.toCollection().primaryKeys()).toEqual([U(7)]);
  });
});

describe('conversations', () => {
  it('an answer is one message, however many words it came in, and a temporary chat never leaves', async () => {
    const store = new ChatStore();
    const kept = await store.createConversation({ userId: user.id, model: 'm', temporary: false });
    const secret = await store.createConversation({ userId: user.id, model: 'm', temporary: true });
    for (const c of [kept, secret]) {
      await store.append(c.id, { role: 'user', content: 'hello' });
      await store.append(c.id, { role: 'assistant', content: [{ type: 'text', text: 'one two three' }] });
    }
    await flushQueue();
    expect((await db.outbox.toArray()).map((e) => e.table).sort()).toEqual([
      'chat_conversations',
      'chat_messages',
      'chat_messages',
    ]);
    await push();
    expect(sent().map((c) => c.table)).toEqual(['chat_conversations', 'chat_messages', 'chat_messages']);
    expect(sent()[1]!.row!.conversationId).toBe(sent()[0]!.id);
  });

  it('a chat the server refuses stays queued, says nothing, and goes again with the next build', async () => {
    const store = new ChatStore();
    const c = await store.createConversation({ userId: user.id, model: 'm', temporary: false });
    await store.append(c.id, { role: 'user', content: 'hello' });
    answer = () => ({ error: { code: 'invalid', message: 'no' } });
    await push();
    await push();
    expect((await db.outbox.toArray()).map((e) => [e.table, e.stuck]).sort()).toEqual([
      ['chat_conversations', 'rejected'],
      ['chat_messages', 'rejected'],
    ]);
    expect(await stuckChanges()).toEqual([]);
    // not sent over and over meanwhile
    const before = sent().length;
    await push();
    expect(sent()).toHaveLength(before);
    answer = () => undefined;
    await autoRetryStuck('next build');
    await push();
    expect(
      sent()
        .slice(before)
        .map((x) => x.table),
    ).toEqual(['chat_conversations', 'chat_messages']);
    expect(await db.outbox.count()).toBe(0);
  });

  it('one chat refused does not hold back another', async () => {
    const store = new ChatStore();
    const bad = await store.createConversation({ userId: user.id, model: 'm', temporary: false });
    answer = (x) => (x.id === bare(bad.id) ? { error: { code: 'invalid', message: 'no' } } : undefined);
    await push();
    const good = await store.createConversation({ userId: user.id, model: 'm', temporary: false });
    await store.append(good.id, { role: 'user', content: 'hello' });
    await push();
    expect((await db.outbox.toArray()).map((e) => e.id)).toEqual([bad.id]);
  });

  it('a long history goes in requests the server takes', async () => {
    const conv = conversation();
    await db.chatConversations.add(conv);
    const text = 'x'.repeat(800_000);
    await db.chatMessages.bulkAdd(
      Array.from({ length: 12 }, (_, i) => ({
        id: newId('cm'),
        userId: user.id,
        conversationId: conv.id,
        seq: i,
        role: 'user' as const,
        content: text,
        createdAt: at,
      })),
    );
    await push();
    expect(pushes.length).toBeGreaterThan(1);
    for (const p of pushes) expect(JSON.stringify({ changes: p }).length).toBeLessThan(4_500_000);
    expect(sent().filter((c) => c.table === 'chat_messages')).toHaveLength(12);
    expect(await db.outbox.count()).toBe(0);
  });

  it('a message too long for one row gives up its files first, then its longest words', () => {
    const big = 'y'.repeat(CONTENT_MAX);
    const content = [
      { type: 'text', text: 'keep me' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: big } },
      { type: 'text', text: 'z'.repeat(1000) },
    ];
    const out = fitted(content) as { type: string; text?: string }[];
    expect(JSON.stringify(out).length).toBeLessThan(CONTENT_MAX);
    expect(out.map((b) => b.type)).toEqual(['text', 'text', 'text']);
    expect(out[0]!.text).toBe('keep me');
    expect(out[2]!.text).toHaveLength(1000);
    expect(content[1]).toHaveProperty('source');
    expect(JSON.stringify(fitted(big + big)).length).toBeLessThan(CONTENT_MAX);
  });

  it('an action from another device is shown, and never sent back; one from here is not written over', async () => {
    const conv = conversation();
    await db.chatConversations.add(conv);
    const here: ChatAction = {
      ...{ id: 'toolu_here', userId: user.id, conversationId: conv.id, toolName: 'send_email', input: {} },
      ...{ status: 'pending', expiresAt: far, createdAt: at, updatedAt: at },
    };
    await db.chatActions.add(here);
    await push();
    const row = (id: string) => ({
      ...{ id, userId: user.id, conversationId: bare(conv.id), toolName: 'send_email', input: {} },
      ...{ status: 'expired', createdAt: at, updatedAt: at },
    });
    api.state.pages.push({ changes: { chat_actions: [row('toolu_here'), row('toolu_there')] } });
    await pullNow(user.id);
    expect(await db.chatActions.get('toolu_here')).toEqual(here);
    expect(await db.chatActions.get('toolu_there')).toMatchObject({
      status: 'expired',
      away: true,
      conversationId: conv.id,
    });
    await db.chatActions.update('toolu_there', { summary: 'seen' });
    await flushQueue();
    expect(await db.outbox.count()).toBe(0);
  });

  it('two runs of messages in the same places are put one after the other', () => {
    const m = (id: string, seq: number, createdAt: string) => ({ id, seq, createdAt }) as ChatMessage;
    const here = [m('a', 0, '1'), m('b', 1, '3'), m('c', 2, '4')];
    const order = (rows: ChatMessage[]) =>
      [...new Map([...here, ...rows].map((x) => [x.id, x])).values()]
        .sort((x, y) => x.seq - y.seq)
        .map((x) => x.id)
        .join('');
    expect(order(placed(here, [m('x', 1, '2'), m('y', 2, '5')]))).toBe('axybc');
    expect(order(placed(here, [m('x', 1, '9')]))).toBe('abcx');
    expect(order(placed(here, [m('x', 3, '9')]))).toBe('abcx');
  });
});
