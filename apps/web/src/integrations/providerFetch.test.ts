/**
 * Own keys from OpenAI, Gemini and OpenAI-compatible services: the Messages requests Orbit's SDK makes are translated
 * to Chat Completions and the answers back, for plain answers, streams and tool calls. Every request goes to a mocked
 * fetch; no key here is real.
 */
import Anthropic, { APIConnectionError, AuthenticationError } from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import type { OwnAiKey } from './prefs';
import {
  chatStreamToEvents,
  fromChatCompletion,
  MAX_FUNCTIONS,
  providerFetch,
  repairToolPairs,
  toChatCompletions,
} from './providerFetch';
import { baseUrlProblem, guessProvider, providerBaseUrl } from './providers';

const OPENAI: OwnAiKey = { provider: 'openai', key: 'sk-test-not-a-real-key-000000000000' };
const GEMINI: OwnAiKey = { provider: 'gemini', key: 'AIza-test-not-a-real-key-0000000000' };
const OTHER: OwnAiKey = {
  provider: 'compatible',
  key: 'test-key',
  baseUrl: 'https://llm.example.com/v1/chat/completions',
  model: 'my-model',
};

const TOOL = {
  name: 'find_people',
  description: 'Find people',
  input_schema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: { query: { type: 'string' }, additionalProperties: { type: 'string' } },
    required: ['query'],
    additionalProperties: false,
  },
};

interface Call {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** A fetch that records each request and answers with the next response. */
function mockFetch(...answers: (() => Response)[]) {
  const calls: Call[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({
      url: String(url),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: JSON.parse(String(init?.body ?? '{}')),
    });
    const next = answers.shift();
    if (!next) throw new Error('no more answers');
    return next();
  }) as typeof fetch;
  return { f, calls };
}

const json =
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const chatSse = (chunks: unknown[]) => () =>
  new Response(`${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('')}data: [DONE]\n\n`, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });

const sdk = (cfg: OwnAiKey, f: typeof fetch) =>
  new Anthropic({
    apiKey: 'unused',
    fetch: providerFetch(cfg, f),
    maxRetries: 0,
    dangerouslyAllowBrowser: true,
  });

describe('the request, translated', () => {
  it('turns system, text, tool calls and tool results into Chat Completions messages', () => {
    const req = toChatCompletions(
      {
        model: 'claude-opus-5-5',
        max_tokens: 1000,
        system: [
          { type: 'text', text: 'You are Orbit.' },
          { type: 'text', text: 'Be brief.' },
        ],
        messages: [
          { role: 'user', content: 'Who do I know at Stripe?' },
          {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'hmm', signature: 'x' },
              { type: 'text', text: 'Looking.' },
              { type: 'tool_use', id: 'toolu_1', name: 'find_people', input: { query: 'Stripe' } },
            ],
          },
          {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'toolu_1',
                content: [{ type: 'text', text: 'Ana at Stripe' }],
              },
              { type: 'text', text: 'Thanks' },
            ],
          },
        ],
        tools: [TOOL, { type: 'web_search_20250305', name: 'web_search', max_uses: 5 }],
        tool_choice: { type: 'auto' },
        thinking: { type: 'adaptive' },
        cache_control: { type: 'ephemeral' },
      },
      OPENAI,
    );
    expect(req.model).toBe('gpt-4.1-mini');
    expect(req.max_completion_tokens).toBe(1000);
    expect(req.max_tokens).toBeUndefined();
    expect(req.messages).toEqual([
      { role: 'system', content: 'You are Orbit.\n\nBe brief.' },
      { role: 'user', content: 'Who do I know at Stripe?' },
      {
        role: 'assistant',
        content: 'Looking.',
        tool_calls: [
          {
            id: 'toolu_1',
            type: 'function',
            function: { name: 'find_people', arguments: '{"query":"Stripe"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'toolu_1', content: 'Ana at Stripe' },
      { role: 'user', content: 'Thanks' },
    ]);
    // the client tool as a function, Anthropic's server tool left out
    const tools = req.tools as { function: { name: string; parameters: Record<string, unknown> } }[];
    expect(tools.map((t) => t.function.name)).toEqual(['find_people']);
    expect(tools[0]!.function.parameters.$schema).toBeUndefined();
    expect(tools[0]!.function.parameters.additionalProperties).toBe(false);
    expect(req.tool_choice).toBe('auto');
    expect(req).not.toHaveProperty('thinking');
    expect(req).not.toHaveProperty('cache_control');
  });

  it("for Gemini: max_tokens, and schema keywords its endpoint refuses taken out (a property's name kept)", () => {
    const req = toChatCompletions({ model: 'x', max_tokens: 50, messages: [], tools: [TOOL] }, GEMINI);
    expect(req.model).toBe('gemini-2.5-flash');
    expect(req.max_tokens).toBe(50);
    const params = (req.tools as { function: { parameters: Record<string, unknown> } }[])[0]!.function
      .parameters;
    expect(params.additionalProperties).toBeUndefined();
    expect(Object.keys(params.properties as object)).toEqual(['query', 'additionalProperties']);
  });

  it('structured output becomes response_format, a forced tool becomes a named function', () => {
    const req = toChatCompletions(
      {
        model: 'x',
        max_tokens: 10,
        messages: [{ role: 'user', content: 'hi' }],
        output_config: {
          effort: 'low',
          format: { type: 'json_schema', schema: { type: 'object', properties: {} } },
        },
        tools: [TOOL],
        tool_choice: { type: 'tool', name: 'find_people', disable_parallel_tool_use: true },
      },
      OPENAI,
    );
    expect(req.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'answer', schema: { type: 'object', properties: {} }, strict: false },
    });
    expect(req.tool_choice).toEqual({ type: 'function', function: { name: 'find_people' } });
    expect(req.parallel_tool_calls).toBe(false);
  });

  it('keeps the always-loaded tools when there are more than OpenAI takes', () => {
    const many = Array.from({ length: MAX_FUNCTIONS + 10 }, (_, i) => ({
      name: `t${i}`,
      input_schema: { type: 'object' },
      ...(i < 20 ? { defer_loading: true } : {}),
    }));
    const req = toChatCompletions({ model: 'x', messages: [], tools: many }, OPENAI);
    const names = (req.tools as { function: { name: string } }[]).map((t) => t.function.name);
    expect(names).toHaveLength(MAX_FUNCTIONS);
    expect(names).toContain(`t${MAX_FUNCTIONS + 9}`);
    expect(names).not.toContain('t19');
  });

  it('answers a tool call left without a result, and drops a result nothing asked for', () => {
    const fixed = repairToolPairs([
      { role: 'assistant', content: null, tool_calls: [{ id: 'a' }, { id: 'b' }] },
      { role: 'tool', tool_call_id: 'b', content: 'B' },
      { role: 'tool', tool_call_id: 'zzz', content: 'stray' },
      { role: 'user', content: 'next' },
    ]);
    expect(fixed).toEqual([
      { role: 'assistant', content: null, tool_calls: [{ id: 'a' }, { id: 'b' }] },
      { role: 'tool', tool_call_id: 'a', content: '(no result)' },
      { role: 'tool', tool_call_id: 'b', content: 'B' },
      { role: 'user', content: 'next' },
    ]);
  });

  it('sends images as data URLs', () => {
    const req = toChatCompletions(
      {
        model: 'x',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'What is this?' },
              { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
            ],
          },
        ],
      },
      OPENAI,
    );
    expect((req.messages as { content: unknown }[])[0]!.content).toEqual([
      { type: 'text', text: 'What is this?' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
    ]);
  });
});

describe('the answer, translated', () => {
  it('turns tool calls into tool_use blocks with their input, and usage into Messages usage', () => {
    const msg = fromChatCompletion(
      {
        id: 'chatcmpl-1',
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: 'One moment.',
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'find_people', arguments: '{"query":"Ramp"}' },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 20 } },
      },
      'claude-opus-5-5',
    );
    expect(msg).toMatchObject({
      type: 'message',
      role: 'assistant',
      model: 'claude-opus-5-5',
      stop_reason: 'tool_use',
      content: [
        { type: 'text', text: 'One moment.' },
        { type: 'tool_use', id: 'call_1', name: 'find_people', input: { query: 'Ramp' } },
      ],
      usage: { input_tokens: 100, output_tokens: 30, cache_read_input_tokens: 20 },
    });
  });

  it('a cut-off answer is max_tokens, a filtered one a refusal, arguments that are not JSON an empty input', () => {
    expect(
      fromChatCompletion({ choices: [{ finish_reason: 'length', message: { content: 'a' } }] }, 'm')
        .stop_reason,
    ).toBe('max_tokens');
    expect(
      fromChatCompletion({ choices: [{ finish_reason: 'content_filter', message: { content: '' } }] }, 'm')
        .stop_reason,
    ).toBe('refusal');
    const bad = fromChatCompletion(
      {
        choices: [
          {
            finish_reason: 'tool_calls',
            message: { tool_calls: [{ id: 'c', function: { name: 'x', arguments: '{oops' } }] },
          },
        ],
      },
      'm',
    );
    expect((bad.content as { input: unknown }[])[0]!.input).toEqual({});
  });
});

describe('through the SDK', () => {
  it('messages.create goes to the provider with the key as a bearer token, and reads back as a Message', async () => {
    const { f, calls } = mockFetch(
      json({
        id: 'c1',
        choices: [{ finish_reason: 'stop', message: { content: 'Hello there' } }],
        usage: { prompt_tokens: 5, completion_tokens: 2 },
      }),
    );
    const res = await sdk(OPENAI, f).messages.create({
      model: 'claude-haiku-5-5',
      max_tokens: 16,
      messages: [{ role: 'user', content: 'ok' }],
    });
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${OPENAI.key}`);
    expect(res.content).toEqual([{ type: 'text', text: 'Hello there', citations: null }]);
    expect(res.usage.output_tokens).toBe(2);
  });

  it('an OpenAI-compatible address is used as given, with its model', async () => {
    const { f, calls } = mockFetch(
      json({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }),
    );
    await sdk(OTHER, f).messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 5,
      messages: [{ role: 'user', content: 'x' }],
    });
    expect(calls[0]!.url).toBe('https://llm.example.com/v1/chat/completions');
    expect(calls[0]!.body.model).toBe('my-model');
  });

  it('streams: words as they come, tool calls whole at the end with their arguments joined', async () => {
    const { f, calls } = mockFetch(
      chatSse([
        { id: 's1', choices: [{ delta: { role: 'assistant', content: 'Let me ' } }] },
        { choices: [{ delta: { content: 'check.' } }] },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_9',
                    type: 'function',
                    function: { name: 'find_people', arguments: '{"que' },
                  },
                ],
              },
            },
          ],
        },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ry":"Ramp"}' } }] } }] },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        { choices: [], usage: { prompt_tokens: 40, completion_tokens: 9 } },
      ]),
    );
    const texts: string[] = [];
    const stream = sdk(OPENAI, f).beta.messages.stream({
      model: 'claude-opus-5-5',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'Ramp?' }],
      tools: [TOOL as never],
    });
    stream.on('text', (t) => texts.push(t));
    const msg = await stream.finalMessage();
    expect(calls[0]!.body.stream).toBe(true);
    expect(calls[0]!.body.stream_options).toEqual({ include_usage: true });
    expect(texts).toEqual(['Let me ', 'check.']);
    expect(msg.stop_reason).toBe('tool_use');
    expect(msg.content[0]).toMatchObject({ type: 'text', text: 'Let me check.' });
    expect(msg.content[1]).toMatchObject({
      type: 'tool_use',
      id: 'call_9',
      name: 'find_people',
      input: { query: 'Ramp' },
    });
    expect(msg.usage).toMatchObject({ input_tokens: 40, output_tokens: 9 });
  });

  it('a provider that answers a stream request in one piece is replayed as a stream', async () => {
    const { f } = mockFetch(
      json({ choices: [{ finish_reason: 'stop', message: { content: 'All at once' } }] }),
    );
    const msg = await sdk(GEMINI, f)
      .beta.messages.stream({
        model: 'claude-opus-5-5',
        max_tokens: 10,
        messages: [{ role: 'user', content: 'x' }],
      })
      .finalMessage();
    expect(msg.content[0]).toMatchObject({ type: 'text', text: 'All at once' });
    expect(msg.stop_reason).toBe('end_turn');
  });

  it('a turned-down key is an authentication error, Gemini’s 400 for a bad key included', async () => {
    const openai = mockFetch(json({ error: { message: 'Incorrect API key provided' } }, 401));
    await expect(
      sdk(OPENAI, openai.f).messages.create({
        model: 'm',
        max_tokens: 1,
        messages: [{ role: 'user', content: 'x' }],
      }),
    ).rejects.toBeInstanceOf(AuthenticationError);
    const gemini = mockFetch(
      json([{ error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } }], 400),
    );
    await expect(
      sdk(GEMINI, gemini.f).messages.create({
        model: 'm',
        max_tokens: 1,
        messages: [{ role: 'user', content: 'x' }],
      }),
    ).rejects.toBeInstanceOf(AuthenticationError);
  });

  it('a request the browser cannot make (offline, or blocked by CORS) is a connection error', async () => {
    const f = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    await expect(
      sdk(OTHER, f).messages.create({
        model: 'm',
        max_tokens: 1,
        messages: [{ role: 'user', content: 'x' }],
      }),
    ).rejects.toBeInstanceOf(APIConnectionError);
  });
});

describe('stream conversion on its own', () => {
  it('ends cleanly when the provider closes without [DONE]', async () => {
    const body = new Response('data: {"choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\n')
      .body!;
    const text = await new Response(chatStreamToEvents(body, 'm')).text();
    expect(text).toContain('"text_delta"');
    expect(text.trim().endsWith('data: {"type":"message_stop"}')).toBe(true);
  });
});

describe('providers', () => {
  it('tells a key by its shape', () => {
    expect(guessProvider('sk-ant-api03-abcdefghijklmnopqrstuvwxyz')).toBe('anthropic');
    expect(guessProvider('sk-proj-abcdefghijklmnopqrstuvwxyz')).toBe('openai');
    expect(guessProvider('AIzaSyabcdefghijklmnopqrstuvwxyz0123')).toBe('gemini');
    expect(guessProvider('hello')).toBeUndefined();
  });

  it('an "Other" address must be https (or this computer), and loses a trailing /chat/completions', () => {
    expect(baseUrlProblem('http://example.com/v1')).toMatch(/https/);
    expect(baseUrlProblem('http://localhost:11434/v1')).toBeUndefined();
    expect(baseUrlProblem('nope')).toMatch(/does not look right/);
    expect(providerBaseUrl(OTHER)).toBe('https://llm.example.com/v1');
  });
});
