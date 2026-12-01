/**
 * Warming up while the student types (agent/prewarm.ts): on Orbit's shared access the composer pings the server
 * function's warm path at most every few minutes, with a plain GET; with the student's own key, or without Claude,
 * nothing goes out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPrefs, writePrefs } from '../../integrations/prefs';
import { setSharedClaudeUrlForTests } from '../../integrations/shared-claude';
import { prewarmChat, resetPrewarmForTests, WARM_EVERY_MS } from '../agent/prewarm';

const BASE = 'https://proxy.test/functions/v1/orbit-claude';

describe('prewarming the chat', () => {
  let calls: [string, RequestInit | undefined][];
  beforeEach(async () => {
    await clearPrefs();
    resetPrewarmForTests();
    calls = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      return new Response(null, { status: 204 });
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSharedClaudeUrlForTests(undefined);
  });

  it('pings the shared access warm path with a plain GET, at most every few minutes', () => {
    setSharedClaudeUrlForTests(BASE);
    const t = 1_000_000;
    prewarmChat(t);
    prewarmChat(t + 1000);
    prewarmChat(t + WARM_EVERY_MS - 1);
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toBe(`${BASE}/warm`);
    expect(calls[0]![1]).toMatchObject({ method: 'GET', credentials: 'omit' });
    // no custom header, so the browser sends no preflight
    expect(calls[0]![1]?.headers).toBeUndefined();
    prewarmChat(t + WARM_EVERY_MS);
    expect(calls).toHaveLength(2);
  });

  it('sends nothing with the student own key, or when the chat runs on commands', () => {
    setSharedClaudeUrlForTests(null);
    prewarmChat();
    expect(calls).toHaveLength(0);
    writePrefs({ anthropicApiKey: 'sk-ant-test' });
    setSharedClaudeUrlForTests(BASE);
    prewarmChat();
    expect(calls).toHaveLength(0);
  });
});
