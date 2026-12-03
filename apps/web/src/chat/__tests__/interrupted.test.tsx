/**
 * Wifi drops mid-answer (launch audit item 8). The words that arrived are kept as an interrupted message that is
 * shown and never sent back to the model; Retry and Continue pick the turn up from the student's stored message, so
 * their words are never stored or shown twice; tools that already ran do not run again; and nothing is sent without
 * Approve, however often the turn is picked up.
 *
 * The real SDK client, tool runner and SSE parsing run over a scripted fetch that loses the connection part-way.
 */
import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { clearPrefs, writePrefs } from '../../integrations/prefs';
import { resetOnlineForTests } from '../../state/useOnline';
import { ToastProvider } from '../../ui';
import { createChatEngine } from '../agent';
import { makeChatClient, setChatClientFactoryForTests } from '../agent/client';
import { connectionLost, StreamCut } from '../agent/loop';
import { ChatStore, unpairedToolUses } from '../agent/store';
import { type FakeAnthropic, messageRequests, type ScriptTurn, scriptedFetch } from '../test/fakeAnthropic';
import { makeStubRegistry, type StubRegistry } from '../test/stubRegistry';
import type { ChatEngine, ChatMessage, TurnEvent } from '../types';
import { Thread } from '../ui/Thread';
import {
  type AssistantTurn,
  getThread,
  hydrate,
  resetThread,
  type Turn,
  threadActions,
} from '../ui/threadStore';

let user: User;
let stub: StubRegistry;
let fake: FakeAnthropic;
let store: ChatStore;
let engine: ChatEngine;

const ANSWER = 'Priya replied yesterday. She can meet on Friday at ten. Want me to draft a reply?';
/** what is on screen when the connection goes after two of the answer's three chunks */
const HALF = ANSWER.slice(0, 2 * Math.ceil(ANSWER.length / 3));
/** a text turn's frames are message_start, the block's start, then its deltas: two chunks arrive */
const cutAfterTwo = (how: 'error' | 'close' = 'error'): ScriptTurn => ({
  text: ANSWER,
  cut: { after: 4, how },
});

async function send(conversationId: string, text: string) {
  const events: TurnEvent[] = [];
  await engine.send(conversationId, text, (e) => events.push(e));
  return events;
}
async function resume(conversationId: string) {
  const events: TurnEvent[] = [];
  const resumed = await engine.resume!(conversationId, (e) => events.push(e));
  return { resumed, events };
}
const textOf = (events: TurnEvent[]) =>
  events
    .filter((e): e is Extract<TurnEvent, { type: 'text' }> => e.type === 'text')
    .map((e) => e.delta)
    .join('');
const errorOf = (events: TurnEvent[]) =>
  events.find((e) => e.type === 'error') as Extract<TurnEvent, { type: 'error' }> | undefined;
const studentRows = (rows: ChatMessage[]) =>
  rows.filter(
    (r) =>
      r.role === 'user' &&
      !r.meta &&
      Array.isArray(r.content) &&
      (r.content as { type: string }[]).some((b) => b.type === 'text'),
  );
const said = (m: { content: unknown }) =>
  (m.content as { type: string; text?: string }[])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');

beforeEach(async () => {
  await wipeDatabase();
  await clearPrefs();
  writePrefs({ anthropicApiKey: 'sk-ant-test' });
  user = await createLocalUser({
    fullName: 'Sam Lee',
    firstName: 'Sam',
    school: 'Cornell',
    timezone: 'America/New_York',
  });
  stub = makeStubRegistry();
  fake = scriptedFetch();
  store = new ChatStore();
  setChatClientFactoryForTests((key) => makeChatClient(key, { fetch: fake.fetch, maxRetries: 0 }));
  engine = createChatEngine({
    registry: stub.registry,
    execute: stub.execute,
    user: () => user,
    store,
    prefixMismatch: 'error',
  });
  resetThread();
});
afterEach(() => {
  setChatClientFactoryForTests(undefined);
  resetThread();
});

describe('the connection drops mid-answer', () => {
  it('keeps the words that arrived as an interrupted message, and says the connection was lost', async () => {
    const c = await engine.startConversation({ temporary: false });
    fake.push(cutAfterTwo());
    const events = await send(c.id, 'did Priya reply?');
    // everything that arrived is shown, up to the last character, then the turn ends
    expect(textOf(events)).toBe(HALF);
    expect(errorOf(events)).toMatchObject({ kind: 'network', interrupted: true });
    expect(events.at(-1)?.type).toBe('error');
    // one request: the turn is not quietly sent again (that would write the same words twice)
    expect(messageRequests(fake)).toHaveLength(1);
    const rows = await store.messages(c.id);
    const cut = rows.filter((r) => r.meta === 'interrupted');
    expect(cut).toHaveLength(1);
    expect(cut[0]).toMatchObject({ role: 'assistant' });
    expect(said(cut[0]!)).toBe(HALF);
    // no half message is stored as if it were a whole one
    expect(rows.filter((r) => r.role === 'assistant' && !r.meta)).toHaveLength(0);
    expect(rows.filter((r) => r.meta === 'error')).toHaveLength(1);
  });

  it('a stream that just closes early (a proxy) is treated the same, never stored as a finished answer', async () => {
    const c = await engine.startConversation({ temporary: false });
    fake.push(cutAfterTwo('close'));
    const events = await send(c.id, 'did Priya reply?');
    expect(textOf(events)).toBe(HALF);
    expect(errorOf(events)).toMatchObject({ kind: 'network', interrupted: true });
    const rows = await store.messages(c.id);
    expect(rows.filter((r) => r.meta === 'interrupted')).toHaveLength(1);
    expect(rows.filter((r) => r.role === 'assistant' && !r.meta)).toHaveLength(0);
  });

  it('a drop before any word arrived is a plain failure: nothing half to keep', async () => {
    const c = await engine.startConversation({ temporary: false });
    fake.push({ text: ANSWER, cut: { after: 1 } });
    const events = await send(c.id, 'did Priya reply?');
    expect(textOf(events)).toBe('');
    const err = errorOf(events)!;
    expect(err.kind).toBe('network');
    expect(err.interrupted).toBeUndefined();
    expect((await store.messages(c.id)).filter((r) => r.meta === 'interrupted')).toHaveLength(0);
  });

  it('the half answer is never sent back to the model', async () => {
    const c = await engine.startConversation({ temporary: false });
    fake.push(cutAfterTwo(), { text: 'Sure.' });
    await send(c.id, 'did Priya reply?');
    // the student moves on with something else instead of continuing
    await send(c.id, 'never mind, show my pipeline');
    const sent = JSON.stringify(messageRequests(fake).at(-1)!.body.messages);
    expect(sent).not.toContain('She can meet');
    expect(sent).not.toContain('Could not reach');
    expect(sent).toContain('never mind, show my pipeline');
  });

  it('tells a lost connection from an answer of the API, Stop, and tool JSON it could not read', () => {
    expect(connectionLost(new StreamCut())).toBe(true);
    expect(connectionLost(new TypeError('network error'))).toBe(true);
    expect(connectionLost(new TypeError('Failed to fetch'))).toBe(true);
    expect(connectionLost(new Error('Load failed'))).toBe(true);
    expect(
      connectionLost(Object.assign(new Error('wrapped'), { cause: new TypeError('Error in body stream') })),
    ).toBe(true);
    expect(connectionLost(new Error('Unable to parse tool parameter JSON from model. JSON: }{'))).toBe(false);
    expect(connectionLost(new Error('something else entirely'))).toBe(false);
  });
});

describe('picking the turn up again', () => {
  it('answers from the stored message: their words are not stored or sent a second time', async () => {
    const c = await engine.startConversation({ temporary: false });
    fake.push(cutAfterTwo());
    await send(c.id, 'did Priya reply?');
    fake.push({ text: ANSWER });
    const { resumed, events } = await resume(c.id);
    expect(resumed).toBe(true);
    expect(events.at(-1)?.type).toBe('done');
    expect(textOf(events)).toBe(ANSWER);
    const rows = await store.messages(c.id);
    // one message from the student, however the turn got its answer
    expect(studentRows(rows).map(said)).toEqual(['did Priya reply?']);
    expect(rows.filter((r) => r.role === 'assistant' && !r.meta)).toHaveLength(1);
    // the second request holds their question once and ends on it
    const messages = messageRequests(fake)[1]!.body.messages as { role: string; content: unknown }[];
    const asked = messages.filter(
      (m) => m.role === 'user' && JSON.stringify(m.content).includes('did Priya reply?'),
    );
    expect(asked).toHaveLength(1);
    expect(JSON.stringify(messages)).not.toContain('She can meet');
    expect(messages.filter((m) => m.role === 'assistant')).toHaveLength(0);
  });

  it('a tool that already ran does not run again', async () => {
    const c = await engine.startConversation({ temporary: false });
    fake.push({ toolCalls: [{ id: 'toolu_p', name: 'list_pipeline', input: {} }] }, cutAfterTwo());
    const first = await send(c.id, 'show my pipeline');
    expect(errorOf(first)).toMatchObject({ kind: 'network', interrupted: true });
    expect(stub.calls.map((x) => x.name)).toEqual(['list_pipeline']);
    fake.push({ text: 'Here is your pipeline.' });
    const { resumed, events } = await resume(c.id);
    expect(resumed).toBe(true);
    expect(events.at(-1)?.type).toBe('done');
    // the model reads the stored result and goes on: the tool ran once
    expect(stub.calls.map((x) => x.name)).toEqual(['list_pipeline']);
    const messages = messageRequests(fake).at(-1)!.body.messages as { role: string; content: unknown }[];
    const last = messages.at(-1)!;
    expect(last.role).toBe('user');
    expect((last.content as { type: string; tool_use_id?: string }[])[0]).toMatchObject({
      type: 'tool_result',
      tool_use_id: 'toolu_p',
    });
    const rows = await store.messages(c.id);
    expect(unpairedToolUses(rows.filter((r) => r.meta !== 'interrupted' && r.meta !== 'error'))).toEqual([]);
    expect(studentRows(rows)).toHaveLength(1);
  });

  it('nothing is sent without Approve, however often the turn is picked up', async () => {
    const c = await engine.startConversation({ temporary: false });
    // the model asks to send; the card waits for Approve; the connection drops on the words after it
    fake.push(
      { toolCalls: [{ id: 'toolu_s1', name: 'send_draft', input: { draftId: 'out_1' } }] },
      cutAfterTwo(),
    );
    await send(c.id, 'send the follow-up to Priya');
    // picked up: the model asks to send again, and the connection drops again
    fake.push(
      { toolCalls: [{ id: 'toolu_s2', name: 'send_draft', input: { draftId: 'out_1' } }] },
      cutAfterTwo(),
    );
    expect((await resume(c.id)).resumed).toBe(true);
    // picked up once more, and it finishes
    fake.push({ text: 'Approve the card to send it.' });
    const last = await resume(c.id);
    expect(last.events.at(-1)?.type).toBe('done');
    // every ask became a card waiting for the student: no approval was used, so the send itself never ran
    expect([...stub.confirmations.values()].map((t) => t.used)).toEqual([false, false]);
    const actions = await store.actions(c.id);
    expect(actions.filter((a) => a.id.startsWith('conf_')).map((a) => [a.toolName, a.status])).toEqual([
      ['send_draft', 'pending'],
      ['send_draft', 'pending'],
    ]);
    expect(actions.some((a) => a.envelope?.kind === 'draft')).toBe(false);
    for (const call of stub.calls) expect(call.ctx.confirmation).toBeUndefined();
    // and their message is still there once
    expect(studentRows(await store.messages(c.id))).toHaveLength(1);
    // Approve is still the one way through
    const approved = await engine.approve('conf_2');
    expect(approved.kind).toBe('draft');
    expect([...stub.confirmations.values()].map((t) => t.used)).toEqual([false, true]);
  });

  it('has nothing to pick up when no message waits for its answer', async () => {
    const c = await engine.startConversation({ temporary: false });
    // an empty chat
    expect((await resume(c.id)).resumed).toBe(false);
    // a turn that finished
    fake.push({ text: 'Hi Sam.' });
    await send(c.id, 'hello');
    const before = (await store.messages(c.id)).length;
    const again = await resume(c.id);
    expect(again.resumed).toBe(false);
    expect(again.events).toEqual([]);
    expect((await store.messages(c.id)).length).toBe(before);
    expect(messageRequests(fake)).toHaveLength(1);
    // a chat that does not exist
    expect((await resume('conv_missing')).resumed).toBe(false);
  });

  it('a second cut keeps only the newest half answer on screen', async () => {
    const c = await engine.startConversation({ temporary: false });
    fake.push(cutAfterTwo());
    await send(c.id, 'did Priya reply?');
    fake.push({ text: 'A different start that also breaks off here.', cut: { after: 3 } });
    await resume(c.id);
    const { messages, actions } = await engine.loadConversation(c.id);
    const turns = hydrate(messages, actions);
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant']);
    const a = turns[1] as AssistantTurn;
    expect(a.interrupted).toBe(true);
    expect(a.blocks).toHaveLength(1);
    expect((a.blocks[0] as { text: string }).text).toMatch(/^A different/);
  });

  it('without the model, a message that never got its answer is run again without being stored twice', async () => {
    await clearPrefs();
    const c = await engine.startConversation({ temporary: false });
    // the tab died right after the message was stored
    await store.append(c.id, { role: 'user', content: [{ type: 'text', text: 'who went quiet' }] });
    const { resumed, events } = await resume(c.id);
    expect(resumed).toBe(true);
    expect(events.at(-1)?.type).toBe('done');
    expect(stub.calls.map((x) => x.name)).toEqual(['list_pipeline']);
    const rows = await store.messages(c.id);
    expect(rows.map((r) => r.role)).toEqual(['user', 'assistant']);
    // once it has answered there is nothing left to pick up
    expect((await resume(c.id)).resumed).toBe(false);
  });
});

describe('the thread on screen', () => {
  const lastTurn = () => getThread().turns.at(-1) as AssistantTurn;
  const texts = (t: AssistantTurn) => t.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []));

  it('Retry after a cut shows no second bubble for the student, and the half answer gives way to the whole one', async () => {
    const actions = threadActions(engine);
    fake.push(cutAfterTwo());
    await actions.send('did Priya reply?');
    expect(getThread().turns.map((t) => t.role)).toEqual(['user', 'assistant']);
    const cut = lastTurn();
    expect(cut).toMatchObject({ status: 'error', interrupted: true });
    expect(texts(cut)).toEqual([HALF]);
    // back online: Continue
    fake.push({ text: ANSWER });
    await actions.retry(cut.id);
    const turns = getThread().turns;
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant']);
    expect(turns.filter((t) => t.role === 'user')).toHaveLength(1);
    const done = lastTurn();
    expect(done.status).toBe('done');
    expect(done.interrupted).toBeUndefined();
    expect(texts(done)).toEqual([ANSWER]);
    // and in the store: their message once
    const rows = await store.messages(getThread().conversation!.id);
    expect(studentRows(rows)).toHaveLength(1);
  });

  it('a reload shows the half answer with no second note, and after Continue reads as one finished answer', async () => {
    const actions = threadActions(engine);
    fake.push(cutAfterTwo());
    await actions.send('did Priya reply?');
    const id = getThread().conversation!.id;
    // a reload: the thread is rebuilt from what was stored
    let stored = await engine.loadConversation(id);
    let turns = hydrate(stored.messages, stored.actions);
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant']);
    expect(turns[1]).toMatchObject({ interrupted: true, status: 'error' });
    expect(texts(turns[1] as AssistantTurn)).toEqual([HALF]);
    // Continue from the reloaded page
    resetThread();
    await actions.open(id);
    fake.push({ text: ANSWER });
    await actions.retry(getThread().turns.at(-1)!.id);
    expect(getThread().turns.map((t) => t.role)).toEqual(['user', 'assistant']);
    expect(texts(lastTurn())).toEqual([ANSWER]);
    // and a reload after that: one question, one answer, no half answer, no failure note
    stored = await engine.loadConversation(id);
    turns = hydrate(stored.messages, stored.actions);
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant']);
    expect(turns[1]).toMatchObject({ status: 'done' });
    expect((turns[1] as AssistantTurn).interrupted).toBeUndefined();
    expect(texts(turns[1] as AssistantTurn)).toEqual([ANSWER]);
  });

  it('Retry after a plain failure does not repeat their message either, and the old failure note goes', async () => {
    const actions = threadActions(engine);
    fake.push({ error: { status: 529, type: 'overloaded_error', message: 'Overloaded' } });
    await actions.send('did Priya reply?');
    expect(lastTurn()).toMatchObject({ status: 'error' });
    expect(lastTurn().interrupted).toBeUndefined();
    fake.push({ text: ANSWER });
    await actions.retry(lastTurn().id);
    expect(getThread().turns.map((t) => t.role)).toEqual(['user', 'assistant']);
    expect(texts(lastTurn())).toEqual([ANSWER]);
    const id = getThread().conversation!.id;
    const { messages, actions: stored } = await engine.loadConversation(id);
    expect(studentRows(messages)).toHaveLength(1);
    expect(hydrate(messages, stored).map((t) => t.role)).toEqual(['user', 'assistant']);
  });

  it('a card that was already on screen stays when the turn is picked up', async () => {
    const actions = threadActions(engine);
    fake.push({ toolCalls: [{ id: 'toolu_p', name: 'list_pipeline', input: {} }] }, cutAfterTwo());
    await actions.send('show my pipeline');
    const cut = lastTurn();
    expect(cut.blocks.map((b) => b.type)).toEqual(['tool', 'text']);
    fake.push({ text: 'Here is your pipeline.' });
    await actions.retry(cut.id);
    const done = lastTurn();
    expect(done.blocks.map((b) => b.type)).toEqual(['tool', 'text']);
    expect(texts(done)).toEqual(['Here is your pipeline.']);
    expect(getThread().turns.filter((t) => t.role === 'user')).toHaveLength(1);
    expect(stub.calls).toHaveLength(1);
  });

  it('Retry on an answer that finished asks again in its place: the question is drawn once (CH-24)', async () => {
    const actions = threadActions(engine);
    fake.push({ text: 'Hi Sam.' }, { text: 'Hello again.' });
    await actions.send('hello');
    await actions.retry(lastTurn().id);
    expect(getThread().turns.map((t) => t.role)).toEqual(['user', 'assistant']);
    expect(texts(lastTurn())).toEqual(['Hello again.']);
  });
});

describe('the interrupted line', () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let host: HTMLDivElement;
  let root: Root;
  const $ = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const browser = (online: boolean) => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
    window.dispatchEvent(new Event(online ? 'online' : 'offline'));
  };
  const turns = (extra: Turn[] = []): Turn[] => [
    { id: 'u1', role: 'user', text: 'did Priya reply?', at: '2026-10-06T14:00:00Z' },
    {
      id: 'a1',
      role: 'assistant',
      blocks: [{ type: 'text', text: HALF }],
      status: 'error',
      error: { kind: 'network', message: 'Could not reach Claude.' },
      interrupted: true,
      at: '2026-10-06T14:00:01Z',
    },
    ...extra,
  ];
  async function show(list: Turn[], retry: (id: string) => void = () => {}) {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <ToastProvider>
            <Thread
              turns={list}
              actions={{ approve: async () => undefined, cancel: async () => {}, send: () => {}, retry }}
              running={false}
            />
          </ToastProvider>
        </MemoryRouter>,
      ),
    );
  }
  beforeEach(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    resetOnlineForTests();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    resetOnlineForTests();
  });

  it('is one quiet line under the words that arrived, with Continue, and no alert box', async () => {
    const picked: string[] = [];
    await show(turns(), (id) => picked.push(id));
    expect(host.textContent).toContain(HALF);
    const line = $('turn-interrupted')!;
    expect(line.textContent).toBe('Connection lost.Continue');
    expect(line.getAttribute('role')).toBe('status');
    expect($('turn-error')).toBeNull();
    await act(async () => $('turn-continue')!.click());
    expect(picked).toEqual(['a1']);
    expect(host.textContent).not.toMatch(/[—–!]/);
  });

  it('while offline it says when, and offers Continue by itself once the connection is back', async () => {
    await show(turns());
    await act(async () => browser(false));
    expect($('turn-continue')).toBeNull();
    expect($('turn-interrupted')!.textContent).toBe(
      "Connection lost.You can continue when you're back online.",
    );
    await act(async () => browser(true));
    expect($('turn-continue')!.textContent).toBe('Continue');
  });

  it('an older interrupted answer keeps its words and offers nothing', async () => {
    await show(
      turns([
        { id: 'u2', role: 'user', text: 'never mind', at: '2026-10-06T14:01:00Z' },
        {
          id: 'a2',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Sure.' }],
          status: 'done',
          at: '2026-10-06T14:01:01Z',
        },
      ]),
    );
    expect($('turn-continue')).toBeNull();
    expect($('turn-interrupted')!.textContent).toBe('Connection lost.What came through is kept.');
  });
});
