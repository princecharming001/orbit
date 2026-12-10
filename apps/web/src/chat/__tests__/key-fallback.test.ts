/**
 * CH-11: one saved key that Anthropic turns down must not stop the chat. The message that finds out is answered anyway
 * (on Orbit's shared Claude when there is one, else with the commands), nothing says "needs a Claude key" in its place,
 * and the student can remove the key or paste another in the chat. A wrong key pasted into the card is not kept.
 * Model calls go through the scripted fetch, never the API.
 */
import type { User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import {
  looksLikeKey,
  saveAndTestKey,
  setLlmClientFactoryForTests,
  testApiKey,
} from '../../integrations/anthropic';
import { clearPrefs, flushPrefs, keyRejected, ownKey, readPrefs, writePrefs } from '../../integrations/prefs';
import { setSharedClaudeUrlForTests } from '../../integrations/shared-claude';
import { createChatEngine } from '../agent';
import { makeChatClient, setChatClientFactoryForTests } from '../agent/client';
import { ChatStore } from '../agent/store';
import { type FakeAnthropic, messageRequests, scriptedFetch } from '../test/fakeAnthropic';
import { makeStubRegistry, type StubRegistry } from '../test/stubRegistry';
import type { ChatEngine, TurnEvent } from '../types';

const OLD_KEY = 'sk-ant-api03-this-one-worked-yesterday-0123456789';
const NEW_KEY = 'sk-ant-api03-a-brand-new-key-0123456789abcdef';
const REJECT = { error: { status: 401, type: 'authentication_error', message: 'invalid x-api-key' } };

let user: User;
let stub: StubRegistry;
let fake: FakeAnthropic;
let engine: ChatEngine;

async function send(conversationId: string, text: string) {
  const events: TurnEvent[] = [];
  await engine.send(conversationId, text, (e) => events.push(e));
  return events;
}
const kinds = (events: TurnEvent[]) => events.map((e) => e.type);

beforeEach(async () => {
  await wipeDatabase();
  await clearPrefs();
  user = await createLocalUser({ fullName: 'Sam Lee', firstName: 'Sam', timezone: 'America/New_York' });
  stub = makeStubRegistry();
  fake = scriptedFetch();
  setChatClientFactoryForTests((key) => makeChatClient(key, { fetch: fake.fetch, maxRetries: 0 }));
  engine = createChatEngine({
    registry: stub.registry,
    execute: stub.execute,
    user: () => user,
    store: new ChatStore(),
    prefixMismatch: 'error',
  });
});
afterEach(() => {
  setChatClientFactoryForTests(undefined);
  setLlmClientFactoryForTests(undefined);
  setSharedClaudeUrlForTests(undefined);
});

describe('a saved key Anthropic turns down (CH-11)', () => {
  it('still answers the message, with the commands, and says how to fix the key', async () => {
    writePrefs({ anthropicApiKey: OLD_KEY });
    const c = await engine.startConversation({ temporary: false });
    fake.push(REJECT);
    const events = await send(c.id, 'who went quiet');
    // the student sees an answer, not a failure card
    expect(kinds(events)).not.toContain('error');
    expect(kinds(events).at(-1)).toBe('done');
    expect(stub.calls.map((x) => x.name)).toEqual(['list_pipeline']);
    expect(stub.calls[0]!.ctx.caller).toBe('router');
    // only the one request that found out went to Anthropic
    expect(messageRequests(fake)).toHaveLength(1);
    // the chat is on its commands now, and says which key and what to do, without ever holding the key
    expect(keyRejected(readPrefs())).toBe(true);
    expect(ownKey(readPrefs())).toBeUndefined();
    expect(engine.mode()).toBe('router');
    const note = engine.modeNote()!;
    expect(note.fixKey).toBe(true);
    expect(note.text).toMatch(/^The key you saved did not work/);
    expect(note.text).not.toMatch(/[—–!]/);
    expect(JSON.stringify(readPrefs().lastLlmError ?? '')).not.toContain(OLD_KEY);
    // the next message does not try the key again
    await send(c.id, 'who went quiet');
    expect(messageRequests(fake)).toHaveLength(1);
    // the thread keeps the answer, and no failure note
    const { messages } = await engine.loadConversation(c.id);
    expect(messages.filter((m) => m.role === 'assistant')).toHaveLength(2);
  });

  it('is answered by Orbit shared Claude when there is one', async () => {
    setSharedClaudeUrlForTests('https://claude.example.test');
    writePrefs({ anthropicApiKey: OLD_KEY });
    const c = await engine.startConversation({ temporary: false });
    fake.push(REJECT, { text: 'Nobody went quiet this week.' });
    const events = await send(c.id, 'hello there, how is my week looking');
    expect(kinds(events)).not.toContain('error');
    expect(kinds(events).at(-1)).toBe('done');
    const said = events
      .filter((e): e is Extract<TurnEvent, { type: 'text' }> => e.type === 'text')
      .map((e) => e.delta)
      .join('');
    expect(said).toContain('Nobody went quiet this week.');
    const sent = messageRequests(fake);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.headers['x-api-key']).toBe(OLD_KEY);
    expect(sent[1]!.headers['x-api-key']).toBe('orbit-shared');
    // the chat stays on the shared Claude, and still offers the fix
    expect(engine.mode()).toBe('llm');
    expect(engine.modeNote()).toMatchObject({ fixKey: true });
    expect(engine.modeNote()?.text).toMatch(/using its own AI/);
  });

  it('goes back to normal once the key is removed or another is saved', async () => {
    writePrefs({ anthropicApiKey: OLD_KEY });
    const c = await engine.startConversation({ temporary: false });
    fake.push(REJECT);
    await send(c.id, 'who went quiet');
    expect(engine.modeNote()?.fixKey).toBe(true);
    // a different key is a fresh start: it is used until Anthropic says otherwise
    writePrefs({ anthropicApiKey: NEW_KEY });
    expect(keyRejected(readPrefs())).toBe(false);
    expect(engine.mode()).toBe('llm');
    expect(engine.modeNote()).toBeUndefined();
    // and removing the key leaves the commands, with the plain "not set up" note
    writePrefs({ anthropicApiKey: undefined, rejectedKey: undefined });
    expect(engine.mode()).toBe('router');
    expect(engine.modeNote()?.fixKey).toBeUndefined();
    expect(engine.modeNote()?.text).toBe('Type a company or a name, or tap a button.');
  });

  it('is tried again when the same key is pasted and tested', async () => {
    writePrefs({ anthropicApiKey: OLD_KEY });
    const c = await engine.startConversation({ temporary: false });
    fake.push(REJECT);
    await send(c.id, 'who went quiet');
    expect(keyRejected(readPrefs())).toBe(true);
    // the student fixed their billing and tests the same key: it works, so it is back in use
    setLlmClientFactoryForTests(() => ({ messages: { create: async () => ({}) } }) as never);
    expect(await testApiKey()).toEqual({ ok: true });
    expect(keyRejected(readPrefs())).toBe(false);
    expect(engine.mode()).toBe('llm');
  });
});

describe('a key pasted into the card (CH-11)', () => {
  const rejecting = () =>
    setLlmClientFactoryForTests(
      () =>
        ({
          messages: {
            create: async () => {
              const { default: Anthropic } = await import('@anthropic-ai/sdk');
              throw new Anthropic.AuthenticationError(401, undefined, 'invalid x-api-key', new Headers());
            },
          },
        }) as never,
    );

  it('recognises something that is not a key before anything is saved or sent', () => {
    expect(looksLikeKey('not-a-key')).toBe(false);
    expect(looksLikeKey('sk-ant-api03 with spaces in it 0123456789')).toBe(false);
    expect(looksLikeKey('')).toBe(false);
    expect(looksLikeKey(` ${NEW_KEY} `)).toBe(true);
  });

  it('does not keep a key Anthropic turns down, and the key saved before it stays', async () => {
    writePrefs({ anthropicApiKey: OLD_KEY });
    rejecting();
    const r = await saveAndTestKey(NEW_KEY);
    expect(r).toMatchObject({ ok: false, kept: false, rejected: true });
    await flushPrefs();
    expect(readPrefs().anthropicApiKey).toBe(OLD_KEY);
    expect(keyRejected(readPrefs())).toBe(false);
    expect(engine.mode()).toBe('llm');
  });

  it('keeps nothing when there was no key before', async () => {
    rejecting();
    const r = await saveAndTestKey(NEW_KEY);
    expect(r.rejected).toBe(true);
    await flushPrefs();
    expect(readPrefs().anthropicApiKey).toBeUndefined();
    expect(engine.mode()).toBe('router');
  });

  it('keeps a key it could not test (offline) and says so', async () => {
    setLlmClientFactoryForTests(
      () =>
        ({
          messages: {
            create: async () => {
              const { default: Anthropic } = await import('@anthropic-ai/sdk');
              throw new Anthropic.APIConnectionError({ message: 'offline' });
            },
          },
        }) as never,
    );
    const r = await saveAndTestKey(NEW_KEY);
    expect(r).toMatchObject({ ok: false, kept: true, rejected: false });
    expect(ownKey(readPrefs())).toBe(NEW_KEY);
    expect(readPrefs().aiKey).toEqual({ provider: 'anthropic', key: NEW_KEY });
    expect(keyRejected(readPrefs())).toBe(false);
  });
});
