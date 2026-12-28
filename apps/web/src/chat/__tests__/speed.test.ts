/**
 * How long Orbit itself takes between Enter and the first visible word, for a message as small as "hi", on the demo
 * account in Gravity (Auto). The model is a fake that streams after a fixed delay (FAKE_TTFT_MS), so whatever time is
 * left over is Orbit's own: reading Dexie, building the context and the tools, the SDK, and the stream handling.
 * Nothing here talks to Anthropic. The numbers are printed for the record; the assertions hold the shape that keeps
 * a greeting fast.
 */
import type { User } from '@orbit/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadDemo } from '../../engine/demo';
import { CHAT_MODEL } from '../../integrations/llmState';
import { clearPrefs, refreshPrefs, writePrefs } from '../../integrations/prefs';
import { createChatEngine } from '../agent';
import { makeChatClient, setChatClientFactoryForTests } from '../agent/client';
import { resetFastReplyForTests } from '../agent/fastReply';
import { knowledgeTextFor } from '../agent/knowledge';
import { buildRunnerTools } from '../agent/loop';
import { routerContextFor } from '../agent/routerContext';
import { threadContextFor } from '../agent/routerThread';
import { buildSnapshot } from '../agent/snapshot';
import { ChatStore } from '../agent/store';
import { execute, registry } from '../registry';
import { scriptedFetch } from '../test/fakeAnthropic';
import type { TurnEvent } from '../types';
import { NOW } from './helpers';

/** The fake model's time to first token. */
const FAKE_TTFT_MS = 200;
const RUNS = 5;

let user: User;
const rows: [string, string][] = [];
const note = (what: string, v: string | number) => rows.push([what, String(v)]);
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const ms = (x: number) => `${x.toFixed(1)} ms`;

async function timed<T>(f: () => Promise<T> | T, n = RUNS): Promise<number> {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    await f();
    out.push(performance.now() - t);
  }
  return median(out);
}

beforeAll(async () => {
  await clearPrefs();
  user = await loadDemo({ reset: true, now: NOW });
  writePrefs({ anthropicApiKey: 'k', llmDailyRequestCap: 5000, llmDailyTokenCap: 50_000_000 });
}, 120_000);

afterAll(() => {
  setChatClientFactoryForTests(undefined);
  const width = Math.max(...rows.map(([w]) => w.length));
  console.log(
    `\n"hi" in Gravity, demo account, fake model at ${FAKE_TTFT_MS} ms to first token (medians of ${RUNS}):\n${rows
      .map(([w, v]) => `  ${w.padEnd(width)}  ${v}`)
      .join('\n')}\n`,
  );
});

describe('"hi" from Enter to the first word', () => {
  it('times each step Orbit takes before the model, and the whole turn against a fixed-latency model', async () => {
    const store = new ChatStore();
    const c = await store.createConversation({
      userId: user.id,
      model: CHAT_MODEL,
      temporary: false,
      now: NOW,
    });

    note('refresh prefs', ms(await timed(() => refreshPrefs())));
    note('router context (Dexie)', ms(await timed(() => routerContextFor(user.id, NOW))));
    note('thread context (Dexie)', ms(await timed(() => threadContextFor(store, c.id))));
    note(
      'snapshot (Dexie)',
      ms(await timed(() => buildSnapshot(user.id, NOW, { lastUserText: 'hi', conversationId: c.id }))),
    );
    note('playbook block', ms(await timed(() => knowledgeTextFor(user.id))));
    note(
      'tool definitions (CPU)',
      ms(
        await timed(() =>
          buildRunnerTools(registry, { onRun: async () => ({ kind: 'text', data: {}, summary: '' }) }),
        ),
      ),
    );

    const fast = await turn('auto', 'hi');
    const full = await turn('smart', 'hi');
    for (const [label, r] of [
      ['Gravity (fast path)', fast],
      ['Nova (full path)', full],
    ] as const) {
      note(`${label}: Enter to request sent (Orbit before the model)`, ms(r.toRequest));
      note(`${label}: answer start to first word shown`, ms(r.afterAnswer));
      note(`${label}: Enter to first word, fake model included`, ms(r.toFirstWord));
      note(`${label}: request body (chars)`, r.chars);
      note(`${label}: tools sent / loaded up front`, `${r.tools} / ${r.loaded}`);
      note(`${label}: system (chars)`, r.system);
      note(`${label}: model / effort / thinking`, r.shape);
    }
    // the greeting never carries the tool list or the frozen rules
    expect(fast.model).toBe('claude-haiku-5-5');
    expect(fast.tools).toBe(0);
    expect(fast.chars).toBeLessThan(full.chars / 4);
    expect(full.model).toBe(CHAT_MODEL);
  }, 300_000);
});

/** One timed message per run in the given mode: medians of RUNS runs, each in a new chat. */
async function turn(mode: 'auto' | 'smart', text: string) {
  const toRequest: number[] = [];
  const toFirstWord: number[] = [];
  const afterAnswer: number[] = [];
  let body: Record<string, unknown> | undefined;
  for (let i = 0; i < RUNS; i++) {
    resetFastReplyForTests();
    const fake = scriptedFetch([{ text: 'Hey Sam, good to see you. What are we working on today?' }]);
    let requestAt = 0;
    const slow: typeof fetch = async (input, init) => {
      requestAt = performance.now();
      await new Promise((r) => setTimeout(r, FAKE_TTFT_MS));
      return fake.fetch(input, init);
    };
    setChatClientFactoryForTests((key) => makeChatClient(key, { fetch: slow, maxRetries: 0 }));
    const engine = createChatEngine({
      registry,
      execute,
      user: () => user,
      store: new ChatStore(),
      now: () => NOW,
      chatMode: () => mode,
    });
    const conv = await engine.startConversation({ temporary: false });
    const start = performance.now();
    let first = 0;
    const events: TurnEvent[] = [];
    await engine.send(conv.id, text, (e) => {
      events.push(e);
      if (e.type === 'text' && !first) first = performance.now();
    });
    expect(events.find((e) => e.type === 'error')).toBeUndefined();
    toRequest.push(requestAt - start);
    toFirstWord.push(first - start);
    afterAnswer.push(first - requestAt - FAKE_TTFT_MS);
    body = fake.requests.at(-1)?.body;
  }
  const b = body as {
    model?: string;
    tools?: { defer_loading?: boolean }[];
    system?: { text: string }[];
    output_config?: unknown;
    thinking?: unknown;
  };
  return {
    toRequest: median(toRequest),
    toFirstWord: median(toFirstWord),
    afterAnswer: median(afterAnswer),
    chars: JSON.stringify(b).length,
    tools: b.tools?.length ?? 0,
    loaded: b.tools?.filter((t) => !t.defer_loading).length ?? 0,
    system: (b.system ?? []).reduce((n, x) => n + x.text.length, 0),
    model: b.model,
    shape: `${b.model} / ${JSON.stringify(b.output_config ?? null)} / ${JSON.stringify(b.thinking)}`,
  };
}
