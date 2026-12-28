/**
 * The fast path for small talk in Gravity (agent/fastReply.ts). A greeting, a thanks or a laugh is answered by the
 * light model with no tools and no thinking, streamed at once; everything else, and anything the fast path cannot
 * answer, goes the full way exactly as before. Runs on the demo account with the scripted Anthropic fake.
 */
import type { User } from '@orbit/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadDemo } from '../../engine/demo';
import { LIGHT_MODEL } from '../../integrations/anthropic';
import { CHAT_MODEL as MODEL } from '../../integrations/llmState';
import { clearPrefs, writePrefs } from '../../integrations/prefs';
import { createChatEngine } from '../agent';
import { makeChatClient, setChatClientFactoryForTests } from '../agent/client';
import { isPureSmallTalk, pickEffort } from '../agent/effort';
import { FAST_REPLY_MAX_TOKENS, recentLines, resetFastReplyForTests } from '../agent/fastReply';
import { routeUtterance } from '../agent/router';
import { routerContextFor } from '../agent/routerContext';
import { ChatStore } from '../agent/store';
import { routedText } from '../clarify';
import { execute, registry } from '../registry';
import { type FakeAnthropic, messageRequests, scriptedFetch } from '../test/fakeAnthropic';
import type { ChatMessage, TurnEvent } from '../types';
import { NOW } from './helpers';

let user: User;
let ctx: Awaited<ReturnType<typeof routerContextFor>>;
beforeAll(async () => {
  user = await loadDemo({ reset: true, now: NOW });
  ctx = await routerContextFor(user.id, NOW);
}, 90_000);

const pick = (text: string, extra: Parameters<typeof pickEffort>[1] = {}) =>
  pickEffort(text, {
    intent: routeUtterance(routedText(text), { registry, ...ctx, firstName: user.firstName }),
    registry,
    ...extra,
  });

describe('which messages take the fast path', () => {
  it.each([
    'hi',
    'hey',
    'Hello',
    'good morning',
    'yo',
    'how are you',
    'thanks',
    'thank you so much',
    'lol',
    'bye',
    'hey thanks',
  ])('fast: %s', (text) => {
    expect(pick(text), text).toMatchObject({ effort: 'low', fast: true });
  });

  it.each([
    'hi can you show my drafts',
    'thanks, draft a thank you to Lena',
    'ok',
    'yes',
    'who went quiet',
    "i'm so stressed",
    'who are you',
    'tell me a joke',
    'what is 2+2',
    'show my pipeline',
    'should I email Lena again or wait',
  ])('full path: %s', (text) => {
    expect(pick(text).fast, text).toBeFalsy();
  });

  it('never after a draft, and never when the student is answering a question', () => {
    expect(pick('thanks', { afterJudgement: true }).fast).toBeFalsy();
    expect(pick('hi', { answeringQuestion: true }).fast).toBeFalsy();
    expect(pick('thanks', { answeringQuestion: true }).fast).toBeFalsy();
  });

  it('only a few words of small talk and nothing else', () => {
    expect(isPureSmallTalk('hi')).toBe(true);
    expect(isPureSmallTalk('hey hey hey hey hey hey hey hey hey hey')).toBe(false);
    expect(isPureSmallTalk('')).toBe(false);
  });
});

describe('the engine in Gravity', () => {
  let fake: FakeAnthropic;
  let store: ChatStore;
  const engineFor = (mode: 'auto' | 'smart' | 'quick') =>
    createChatEngine({ registry, execute, user: () => user, store, now: () => NOW, chatMode: () => mode });
  const send = async (engine: ReturnType<typeof engineFor>, id: string, text: string) => {
    const events: TurnEvent[] = [];
    await engine.send(id, text, (e) => events.push(e));
    return events;
  };

  beforeEach(() => {
    resetFastReplyForTests();
    fake = scriptedFetch();
    store = new ChatStore();
    setChatClientFactoryForTests((key) => makeChatClient(key, { fetch: fake.fetch, maxRetries: 0 }));
    writePrefs({ anthropicApiKey: 'sk-ant-test' });
  });
  afterEach(async () => {
    setChatClientFactoryForTests(undefined);
    await clearPrefs();
  });

  it('answers "hi" with the light model: no tools, no thinking, a short answer, streamed and stored', async () => {
    const engine = engineFor('auto');
    const c = await engine.startConversation({ temporary: false });
    fake.push({ text: 'hey Sam. two people are waiting on you, want to start there?' });
    const events = await send(engine, c.id, 'hi');
    expect(events.filter((e) => e.type === 'text').length).toBeGreaterThan(1);
    expect(events.at(-1)).toMatchObject({ type: 'done' });
    expect(events.find((e) => e.type === 'error')).toBeUndefined();

    const reqs = messageRequests(fake);
    expect(reqs).toHaveLength(1);
    const body = reqs[0]!.body;
    expect(body.model).toBe(LIGHT_MODEL);
    expect(body.stream).toBe(true);
    expect(body.max_tokens).toBe(FAST_REPLY_MAX_TOKENS);
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.tools).toBeUndefined();
    expect(body.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: 'hi' }] }]);
    const system = body.system.map((b: { text: string }) => b.text).join('\n');
    expect(system).toMatch(/You are the AI inside Orbit/);
    expect(system).toMatch(/You have no tools in this reply/);
    // the student's own context, so the one nudge is real
    expect(system).toMatch(/Context:/);
    // a fraction of the full request: no tool list, no frozen rules
    expect(JSON.stringify(body).length).toBeLessThan(25_000);
    // a student's own key goes straight to Anthropic: no Orbit header there
    expect(reqs[0]!.headers['x-orbit-call']).toBeUndefined();

    const rows = await store.messages(c.id);
    expect(rows.map((r) => [r.role, r.meta ?? ''])).toEqual([
      ['user', ''],
      ['assistant', ''],
    ]);
    expect(rows[1]!.model).toBe(LIGHT_MODEL);
    expect(rows[1]!.content).toEqual([
      { type: 'text', text: 'hey Sam. two people are waiting on you, want to start there?' },
    ]);
    expect(rows[1]!.usage?.effortReason).toMatch(/fast path/);
  });

  it('the next real question goes the full way, with the greeting in its history as plain text', async () => {
    const engine = engineFor('auto');
    const c = await engine.startConversation({ temporary: false });
    fake.push({ text: 'hey Sam.' });
    await send(engine, c.id, 'hi');
    fake.push({ text: 'Nobody went quiet this week.' });
    await send(engine, c.id, 'who went quiet');
    const reqs = messageRequests(fake);
    expect(reqs).toHaveLength(2);
    const full = reqs[1]!.body;
    expect(full.model).toBe(MODEL);
    expect(full.tools.length).toBeGreaterThan(10);
    const said = full.messages
      .filter((m: { role: string }) => m.role === 'user' || m.role === 'assistant')
      .map((m: { role: string; content: { type: string; text?: string }[] }) => [
        m.role,
        m.content.find((b) => b.type === 'text')?.text,
      ]);
    expect(said.slice(0, 3)).toEqual([
      ['user', 'hi'],
      ['assistant', 'hey Sam.'],
      ['user', 'who went quiet'],
    ]);
    // and a "thanks" after it reads the last lines, so it knows what it is for
    fake.push({ text: 'anytime.' });
    await send(engine, c.id, 'thanks');
    const last = messageRequests(fake).at(-1)!.body;
    expect(last.model).toBe(LIGHT_MODEL);
    expect(last.messages.map((m: { role: string }) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
    ]);
  });

  it('falls back to the full turn when the fast path fails, and stops trying after the server refuses it', async () => {
    const engine = engineFor('auto');
    const c = await engine.startConversation({ temporary: false });
    fake.push({
      error: { status: 400, type: 'invalid_request_error', message: 'That call type is not available here.' },
    });
    fake.push({ text: 'hey Sam.' });
    const events = await send(engine, c.id, 'hi');
    expect(events.find((e) => e.type === 'error')).toBeUndefined();
    expect(
      events
        .filter((e) => e.type === 'text')
        .map((e) => (e as { delta: string }).delta)
        .join(''),
    ).toBe('hey Sam.');
    const reqs = messageRequests(fake);
    expect(reqs.map((r) => r.body.model)).toEqual([LIGHT_MODEL, MODEL]);
    // the student's message is stored once, by the full turn
    const users = (await store.messages(c.id)).filter((r) => r.role === 'user' && !r.meta);
    expect(users).toHaveLength(1);
    fake.push({ text: 'anytime.' });
    await send(engine, c.id, 'thanks');
    expect(messageRequests(fake).at(-1)!.body.model).toBe(MODEL);
  });

  it('Nova (Smart) never takes the fast path', async () => {
    const engine = engineFor('smart');
    const c = await engine.startConversation({ temporary: false });
    fake.push({ text: 'hey Sam.' });
    await send(engine, c.id, 'hi');
    expect(messageRequests(fake).map((r) => r.body.model)).toEqual([MODEL]);
  });
});

describe('the lines the fast reply reads', () => {
  const row = (role: ChatMessage['role'], content: unknown, meta?: ChatMessage['meta']): ChatMessage =>
    ({
      id: 'r',
      conversationId: 'c',
      userId: 'u',
      seq: 0,
      role,
      content,
      meta,
      createdAt: '',
    }) as ChatMessage;

  it('keeps only what was said, joins one side, opens on the student and ends on Orbi', () => {
    const lines = recentLines([
      row('assistant', [{ type: 'text', text: 'welcome' }]),
      row('user', [{ type: 'text', text: 'who went quiet' }]),
      row('assistant', [
        { type: 'thinking', thinking: '' },
        { type: 'tool_use', id: 't', name: 'x', input: {} },
      ]),
      row('user', [{ type: 'tool_result', tool_use_id: 't', content: '{}' }]),
      row('system', [{ type: 'text', text: 'Today: ...' }], 'snapshot'),
      row('assistant', [{ type: 'text', text: 'Lena went quiet.' }]),
      row('user', [{ type: 'text', text: 'dangling' }]),
    ]);
    expect(lines).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'who went quiet' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Lena went quiet.' }] },
    ]);
  });
});
