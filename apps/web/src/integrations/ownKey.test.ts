/**
 * The student's own key from any provider, end to end through the real SDK with a mocked network: saving and testing
 * it, structured drafting calls on it, an old Anthropic key still counting, and the monthly limit set in AI settings.
 * No key here is real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  describeLlmFailure,
  llmTriage,
  MONTHLY_CAP_MESSAGE,
  overDailyCap,
  recordTokens,
  reserveRequest,
  saveAndTestKey,
  testApiKey,
} from './anthropic';
import {
  clearPrefs,
  flushPrefs,
  monthsLlmUsage,
  NO_KEY,
  ownAiKey,
  readPrefs,
  savedAiKey,
  writePrefs,
} from './prefs';

const OPENAI_KEY = 'sk-proj-test-not-a-real-key-0000000000';
const GEMINI_KEY = 'AIzaTestNotARealKey00000000000000000';

interface Seen {
  url: string;
  auth: string | undefined;
  body: Record<string, unknown>;
}

function stubNetwork(answer: (seen: Seen) => Response) {
  const seen: Seen[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const s: Seen = {
        url: String(url),
        auth: (init?.headers as Record<string, string> | undefined)?.authorization,
        body: JSON.parse(String(init?.body ?? '{}')),
      };
      seen.push(s);
      return answer(s);
    }),
  );
  return seen;
}

const completion = (content: string, usage = { prompt_tokens: 10, completion_tokens: 2 }) =>
  new Response(
    JSON.stringify({ id: 'c', choices: [{ finish_reason: 'stop', message: { content } }], usage }),
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
    },
  );

beforeEach(async () => {
  await clearPrefs();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('saving a key from another provider', () => {
  it('saves an OpenAI key, tests it with one tiny request to OpenAI, and keeps it', async () => {
    const seen = stubNetwork(() => completion('ok'));
    const r = await saveAndTestKey(OPENAI_KEY, { provider: 'openai' });
    expect(r).toMatchObject({ ok: true, kept: true });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(seen[0]!.auth).toBe(`Bearer ${OPENAI_KEY}`);
    expect(seen[0]!.body).toMatchObject({ model: 'gpt-4.1-mini', max_completion_tokens: 16 });
    expect(ownAiKey(readPrefs())).toEqual({ provider: 'openai', key: OPENAI_KEY });
  });

  it('tells a Gemini key by its shape and uses the model the student picked', async () => {
    const seen = stubNetwork(() => completion('ok'));
    expect((await saveAndTestKey(GEMINI_KEY, { model: 'gemini-2.5-pro' })).ok).toBe(true);
    expect(seen[0]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    expect(seen[0]!.body.model).toBe('gemini-2.5-pro');
    expect(savedAiKey(readPrefs())?.provider).toBe('gemini');
  });

  it('does not keep a key the provider turns down, and the one saved before stays', async () => {
    writePrefs({ anthropicApiKey: 'sk-ant-api03-older-key-that-works-000000' });
    stubNetwork(
      () =>
        new Response(JSON.stringify({ error: { message: 'Incorrect API key provided' } }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const r = await saveAndTestKey(OPENAI_KEY, { provider: 'openai' });
    expect(r).toMatchObject({ ok: false, kept: false, rejected: true, error: 'OpenAI rejected this key.' });
    await flushPrefs();
    expect(savedAiKey(readPrefs())).toEqual({
      provider: 'anthropic',
      key: 'sk-ant-api03-older-key-that-works-000000',
    });
  });

  it('a service the browser cannot reach is a network failure, said as such', async () => {
    writePrefs({
      aiKey: { provider: 'compatible', key: 'k', baseUrl: 'https://llm.example.com/v1', model: 'm' },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    const r = await testApiKey();
    expect(r).toMatchObject({ ok: false, reason: 'network' });
  }, 20_000);
});

describe('drafting and reading on an OpenAI key', () => {
  it('a structured call goes to OpenAI with a JSON schema and its answer is read', async () => {
    writePrefs({ aiKey: { provider: 'openai', key: OPENAI_KEY }, llmFeatures: { emailTriage: true } });
    const seen = stubNetwork(() =>
      completion(
        JSON.stringify({ category: 'networking', is_networking: true, topic: 'coffee', confidence: 0.8 }),
      ),
    );
    const r = await llmTriage(
      'Coffee?',
      [{ fromEmail: 'a@b.com', direction: 'inbound', body: 'Coffee next week?' }],
      'me@x.edu',
    );
    expect(r?.isNetworking).toBe(true);
    const body = seen[0]!.body as { response_format?: { type: string }; messages: { role: string }[] };
    expect(body.response_format?.type).toBe('json_schema');
    expect(body.messages[0]!.role).toBe('system');
    // the tokens count against this month's use of the student's own key
    expect(monthsLlmUsage(readPrefs()).own).toEqual({ requests: 1, tokens: 12 });
  });
});

describe('an Anthropic key saved by an older build', () => {
  it('still counts as a Claude key, and removing the key removes it', () => {
    writePrefs({ anthropicApiKey: 'sk-ant-api03-from-an-older-build-0000' });
    expect(ownAiKey(readPrefs())).toEqual({
      provider: 'anthropic',
      key: 'sk-ant-api03-from-an-older-build-0000',
    });
    writePrefs(NO_KEY);
    expect(savedAiKey(readPrefs())).toBeUndefined();
  });
});

describe('the monthly limit on the student own key', () => {
  it('stops before the request once this month reaches it, with a short message', () => {
    writePrefs({ aiKey: { provider: 'openai', key: OPENAI_KEY }, ownKeyMonthlyTokens: 1000 });
    reserveRequest();
    recordTokens({ input_tokens: 900, output_tokens: 100 });
    const cap = overDailyCap();
    expect(cap?.reason).toBe('cap');
    expect(cap?.message).toBe(MONTHLY_CAP_MESSAGE);
    expect(() => reserveRequest()).toThrow(MONTHLY_CAP_MESSAGE);
    expect(describeLlmFailure(cap!)).toEqual({
      title: "You've reached this month's limit for your key",
      body: 'It resets on the 1st. You can raise it in AI settings.',
    });
    // no limit set: the month goes on
    writePrefs({ ownKeyMonthlyTokens: undefined });
    expect(overDailyCap()).toBeUndefined();
  });

  it("never limits Orbit's included AI, whose use is counted apart", () => {
    writePrefs({ ownKeyMonthlyTokens: 10 });
    reserveRequest();
    recordTokens({ input_tokens: 500, output_tokens: 0 });
    expect(overDailyCap()).toBeUndefined();
    expect(monthsLlmUsage(readPrefs())).toMatchObject({
      shared: { requests: 1, tokens: 500 },
      own: { tokens: 0 },
    });
  });
});
