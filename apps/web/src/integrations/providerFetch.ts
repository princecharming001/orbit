/**
 * Own keys from providers other than Anthropic. Orbit's chat and drafting are written against Anthropic's Messages API
 * (through its SDK: the tool runner, streaming, structured output). Rather than a second code path, the SDK is given a
 * `fetch` that answers its POST /v1/messages itself: it translates the request into OpenAI's Chat Completions shape,
 * sends it to OpenAI, Gemini's OpenAI-compatible endpoint or any compatible address with the student's key, and
 * translates the answer back into a Messages response (or a Messages event stream, when the SDK streams). Everything
 * above the SDK runs unchanged.
 *
 * What does not carry over is dropped: Anthropic's server tools (web search, tool search), thinking, prompt caching
 * and context management. Every client tool is sent as a function (deferred ones too, the always-loaded ones first, at
 * most 128). A request the browser cannot make at all (offline, or a service that does not allow requests from web
 * pages) throws from fetch, which the SDK reports as a connection error.
 */
import type { OwnAiKey } from './prefs';
import { PROVIDERS, providerBaseUrl, providerModel } from './providers';

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** The most functions OpenAI takes in one request. */
export const MAX_FUNCTIONS = 128;

/** Keys some providers refuse in a function's JSON Schema (Gemini's endpoint reads a subset of it). */
const GEMINI_DROP = new Set([
  '$schema',
  '$id',
  'additionalProperties',
  'propertyNames',
  'patternProperties',
  'unevaluatedProperties',
]);

function cleanSchema(schema: unknown, drop: Set<string>): unknown {
  if (Array.isArray(schema)) return schema.map((s) => cleanSchema(s, drop));
  if (!isObj(schema)) return schema;
  const out: Json = {};
  for (const [k, v] of Object.entries(schema)) {
    if (drop.has(k)) continue;
    // a property named like a dropped keyword is still a property
    out[k] =
      k === 'properties' && isObj(v) ? mapValues(v, (x) => cleanSchema(x, drop)) : cleanSchema(v, drop);
  }
  return out;
}

function mapValues(o: Json, f: (v: unknown) => unknown): Json {
  const out: Json = {};
  for (const [k, v] of Object.entries(o)) out[k] = f(v);
  return out;
}

function systemText(system: unknown): string {
  if (typeof system === 'string') return system;
  return arr(system)
    .map((b) => (isObj(b) && b.type === 'text' ? (str(b.text) ?? '') : ''))
    .filter(Boolean)
    .join('\n\n');
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  return arr(content)
    .map((b) => {
      if (!isObj(b)) return '';
      if (b.type === 'text') return str(b.text) ?? '';
      if (b.type === 'image') return '[image]';
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

function imagePart(b: Json): Json | undefined {
  const src = isObj(b.source) ? b.source : undefined;
  if (!src) return undefined;
  if (src.type === 'base64' && str(src.data))
    return {
      type: 'image_url',
      image_url: { url: `data:${str(src.media_type) ?? 'image/png'};base64,${src.data}` },
    };
  if (src.type === 'url' && str(src.url)) return { type: 'image_url', image_url: { url: src.url } };
  return undefined;
}

/** One Messages message as Chat Completions messages: tool results become `tool` messages ahead of the rest. */
function convertMessage(m: Json): Json[] {
  const role = m.role === 'assistant' ? 'assistant' : 'user';
  if (typeof m.content === 'string') return [{ role, content: m.content }];
  const blocks = arr(m.content).filter(isObj);
  if (role === 'assistant') {
    const text = blocks
      .filter((b) => b.type === 'text')
      .map((b) => str(b.text) ?? '')
      .join('');
    const calls = blocks
      .filter((b) => b.type === 'tool_use')
      .map((b) => ({
        id: str(b.id) ?? '',
        type: 'function',
        function: { name: str(b.name) ?? '', arguments: JSON.stringify(b.input ?? {}) },
      }));
    if (!text && !calls.length) return [];
    return [{ role, content: text || null, ...(calls.length ? { tool_calls: calls } : {}) }];
  }
  const out: Json[] = [];
  const parts: Json[] = [];
  for (const b of blocks) {
    if (b.type === 'tool_result')
      out.push({
        role: 'tool',
        tool_call_id: str(b.tool_use_id) ?? '',
        content: `${b.is_error ? 'Error: ' : ''}${toolResultText(b.content)}` || '(no result)',
      });
    else if (b.type === 'text' && str(b.text)) parts.push({ type: 'text', text: b.text });
    else if (b.type === 'image') {
      const p = imagePart(b);
      if (p) parts.push(p);
    } else if (b.type === 'document') {
      const src = isObj(b.source) ? b.source : undefined;
      if (src?.type === 'text' && str(src.data)) parts.push({ type: 'text', text: src.data });
      else
        parts.push({
          type: 'text',
          text: '[A document was attached that this AI provider cannot read here.]',
        });
    }
  }
  if (parts.length)
    out.push({
      role: 'user',
      content: parts.every((p) => p.type === 'text') ? parts.map((p) => p.text).join('\n\n') : parts,
    });
  return out;
}

/**
 * Chat Completions requires every tool call to be answered right after it, and every tool message to answer one. The
 * chat stores its history that way already; this keeps one stray block from failing the whole request.
 */
export function repairToolPairs(messages: Json[]): Json[] {
  const out: Json[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role === 'tool') continue; // placed with the assistant message that asked for it
    out.push(m);
    const calls = arr(m.tool_calls).filter(isObj);
    if (m.role !== 'assistant' || !calls.length) continue;
    const answers = new Map<string, Json>();
    let j = i + 1;
    while (j < messages.length && messages[j]!.role === 'tool') {
      answers.set(str(messages[j]!.tool_call_id) ?? '', messages[j]!);
      j++;
    }
    for (const c of calls) {
      const id = str(c.id) ?? '';
      out.push(answers.get(id) ?? { role: 'tool', tool_call_id: id, content: '(no result)' });
    }
    i = j - 1;
  }
  return out;
}

function convertTools(tools: unknown, provider: OwnAiKey['provider']): Json[] {
  const drop = provider === 'gemini' ? GEMINI_DROP : new Set(['$schema']);
  const client = arr(tools).filter(
    (t): t is Json => isObj(t) && isObj(t.input_schema) && (t.type === undefined || t.type === 'custom'),
  );
  // the always-loaded tools first, so a cut at MAX_FUNCTIONS drops deferred ones
  const ordered = [...client.filter((t) => !t.defer_loading), ...client.filter((t) => t.defer_loading)];
  return ordered.slice(0, MAX_FUNCTIONS).map((t) => ({
    type: 'function',
    function: {
      name: str(t.name) ?? '',
      ...(str(t.description) ? { description: t.description } : {}),
      parameters: cleanSchema(t.input_schema, drop),
    },
  }));
}

function convertToolChoice(choice: unknown): unknown {
  if (!isObj(choice)) return undefined;
  if (choice.type === 'auto') return 'auto';
  if (choice.type === 'any') return 'required';
  if (choice.type === 'none') return 'none';
  if (choice.type === 'tool' && str(choice.name))
    return { type: 'function', function: { name: choice.name } };
  return undefined;
}

/** A Messages request body as a Chat Completions request for this key's provider. */
export function toChatCompletions(body: Json, cfg: OwnAiKey): Json {
  const messages: Json[] = [];
  const sys = systemText(body.system);
  if (sys) messages.push({ role: 'system', content: sys });
  for (const m of arr(body.messages)) if (isObj(m)) messages.push(...convertMessage(m));
  const model = providerModel(cfg);
  const req: Json = { model, messages: repairToolPairs(messages) };
  if (typeof body.max_tokens === 'number')
    req[cfg.provider === 'openai' ? 'max_completion_tokens' : 'max_tokens'] = body.max_tokens;
  const tools = convertTools(body.tools, cfg.provider);
  if (tools.length) {
    req.tools = tools;
    const choice = convertToolChoice(body.tool_choice);
    if (choice) req.tool_choice = choice;
    if (isObj(body.tool_choice) && body.tool_choice.disable_parallel_tool_use === true)
      req.parallel_tool_calls = false;
  }
  const stops = arr(body.stop_sequences).filter((s): s is string => typeof s === 'string');
  if (stops.length) req.stop = stops.slice(0, 4);
  // reasoning models take only their default temperature
  if (typeof body.temperature === 'number' && !/^(o\d|gpt-5)/.test(model)) req.temperature = body.temperature;
  const config = isObj(body.output_config) ? body.output_config : undefined;
  const format = isObj(config?.format)
    ? config.format
    : isObj(body.output_format)
      ? body.output_format
      : undefined;
  if (format?.type === 'json_schema' && isObj(format.schema))
    req.response_format = {
      type: 'json_schema',
      json_schema: {
        name: 'answer',
        schema: cleanSchema(format.schema, new Set(['$schema'])),
        strict: false,
      },
    };
  if (body.stream === true) {
    req.stream = true;
    if (cfg.provider === 'openai') req.stream_options = { include_usage: true };
  }
  return req;
}

/** Chat Completions' finish reason as a Messages stop reason. */
export function stopReason(finish: unknown, toolCalls: boolean): string {
  if (finish === 'tool_calls' || finish === 'function_call' || (toolCalls && finish !== 'length'))
    return 'tool_use';
  if (finish === 'length') return 'max_tokens';
  if (finish === 'content_filter') return 'refusal';
  return 'end_turn';
}

function usageOf(u: unknown): {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
} {
  const usage = isObj(u) ? u : {};
  const prompt = Number(usage.prompt_tokens ?? 0) || 0;
  const details = isObj(usage.prompt_tokens_details) ? usage.prompt_tokens_details : {};
  const cached = Math.min(prompt, Number(details.cached_tokens ?? 0) || 0);
  return {
    input_tokens: prompt - cached,
    output_tokens: Number(usage.completion_tokens ?? 0) || 0,
    cache_read_input_tokens: cached,
  };
}

function parseArgs(raw: unknown): unknown {
  if (isObj(raw)) return raw;
  try {
    const v = JSON.parse(str(raw) || '{}');
    return isObj(v) ? v : {};
  } catch {
    return {};
  }
}

let seq = 0;
const newId = (prefix: string) => `${prefix}_${Date.now().toString(36)}${(seq++).toString(36)}`;

/** A Chat Completions answer as a Messages response. `model` is the model the request named. */
export function fromChatCompletion(json: Json, model: string): Json {
  const choice = isObj(arr(json.choices)[0]) ? (arr(json.choices)[0] as Json) : {};
  const msg = isObj(choice.message) ? choice.message : {};
  const content: Json[] = [];
  const text = str(msg.content) ?? str(msg.refusal);
  if (text) content.push({ type: 'text', text, citations: null });
  const calls = arr(msg.tool_calls).filter(isObj);
  for (const c of calls) {
    const fn = isObj(c.function) ? c.function : {};
    content.push({
      type: 'tool_use',
      id: str(c.id) || newId('toolu'),
      name: str(fn.name) ?? '',
      input: parseArgs(fn.arguments),
    });
  }
  return {
    id: str(json.id) ?? newId('msg'),
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason:
      str(msg.refusal) && !str(msg.content) ? 'refusal' : stopReason(choice.finish_reason, calls.length > 0),
    stop_sequence: null,
    usage: usageOf(json.usage),
  };
}

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** A whole Messages response as the event stream the SDK reads when it streams. */
export function messageToEvents(message: Json): string {
  const usage = isObj(message.usage) ? message.usage : {};
  let out = sse('message_start', {
    type: 'message_start',
    message: { ...message, content: [], stop_reason: null, usage: { ...usage, output_tokens: 0 } },
  });
  arr(message.content).forEach((b, index) => {
    if (!isObj(b)) return;
    if (b.type === 'text') {
      out += sse('content_block_start', {
        type: 'content_block_start',
        index,
        content_block: { type: 'text', text: '' },
      });
      out += sse('content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: { type: 'text_delta', text: b.text },
      });
    } else if (b.type === 'tool_use') {
      out += sse('content_block_start', {
        type: 'content_block_start',
        index,
        content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} },
      });
      out += sse('content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input ?? {}) },
      });
    }
    out += sse('content_block_stop', { type: 'content_block_stop', index });
  });
  out += sse('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: message.stop_reason, stop_sequence: null },
    usage,
  });
  out += sse('message_stop', { type: 'message_stop' });
  return out;
}

/**
 * A Chat Completions event stream as a Messages event stream. The words stream as they come; tool calls are gathered
 * (providers split their arguments differently) and sent whole at the end, each as one block.
 */
export function chatStreamToEvents(
  upstream: ReadableStream<Uint8Array>,
  model: string,
): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const reader = upstream.getReader();
  let buffer = '';
  let started = false;
  let textOpen = false;
  let index = 0;
  let finish: unknown;
  let usage: unknown;
  let failed = false;
  const tools = new Map<number, { id: string; name: string; args: string }>();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const emit = (s: string) => controller.enqueue(enc.encode(s));
      const start = (id?: string) => {
        if (started) return;
        started = true;
        emit(
          sse('message_start', {
            type: 'message_start',
            message: {
              id: id || newId('msg'),
              type: 'message',
              role: 'assistant',
              model,
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 0, output_tokens: 0 },
            },
          }),
        );
      };
      const handle = (chunk: Json) => {
        if (isObj(chunk.error)) {
          failed = true;
          emit(
            sse('error', {
              type: 'error',
              error: { type: 'api_error', message: str(chunk.error.message) ?? 'The AI provider stopped.' },
            }),
          );
          return;
        }
        start(str(chunk.id));
        if (chunk.usage) usage = chunk.usage;
        const choice = isObj(arr(chunk.choices)[0]) ? (arr(chunk.choices)[0] as Json) : undefined;
        if (!choice) return;
        if (choice.finish_reason) finish = choice.finish_reason;
        const delta = isObj(choice.delta) ? choice.delta : {};
        const text = str(delta.content);
        if (text) {
          if (!textOpen) {
            textOpen = true;
            emit(
              sse('content_block_start', {
                type: 'content_block_start',
                index,
                content_block: { type: 'text', text: '' },
              }),
            );
          }
          emit(
            sse('content_block_delta', {
              type: 'content_block_delta',
              index,
              delta: { type: 'text_delta', text },
            }),
          );
        }
        arr(delta.tool_calls).forEach((tc, n) => {
          if (!isObj(tc)) return;
          const at = typeof tc.index === 'number' ? tc.index : n;
          const fn = isObj(tc.function) ? tc.function : {};
          const t = tools.get(at) ?? { id: '', name: '', args: '' };
          if (str(tc.id) && !t.id) t.id = tc.id as string;
          if (str(fn.name) && !t.name) t.name = fn.name as string;
          if (str(fn.arguments)) t.args += fn.arguments;
          tools.set(at, t);
        });
      };
      const finishUp = () => {
        start();
        if (textOpen) {
          emit(sse('content_block_stop', { type: 'content_block_stop', index }));
          index++;
        }
        for (const [, t] of [...tools.entries()].sort((a, b) => a[0] - b[0])) {
          emit(
            sse('content_block_start', {
              type: 'content_block_start',
              index,
              content_block: { type: 'tool_use', id: t.id || newId('toolu'), name: t.name, input: {} },
            }),
          );
          emit(
            sse('content_block_delta', {
              type: 'content_block_delta',
              index,
              delta: { type: 'input_json_delta', partial_json: JSON.stringify(parseArgs(t.args)) },
            }),
          );
          emit(sse('content_block_stop', { type: 'content_block_stop', index }));
          index++;
        }
        emit(
          sse('message_delta', {
            type: 'message_delta',
            delta: { stop_reason: stopReason(finish, tools.size > 0), stop_sequence: null },
            usage: usageOf(usage),
          }),
        );
        emit(sse('message_stop', { type: 'message_stop' }));
        controller.close();
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (value) buffer += dec.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = done ? '' : (lines.pop() ?? '');
        let ended = false;
        for (const line of lines) {
          const m = line.match(/^data:\s?(.*)$/);
          if (!m) continue;
          const data = m[1]!.trim();
          if (!data) continue;
          if (data === '[DONE]') {
            ended = true;
            break;
          }
          try {
            const chunk = JSON.parse(data);
            if (isObj(chunk)) handle(chunk);
          } catch {
            // a line that is not JSON: skip it
          }
          if (failed) {
            controller.close();
            await reader.cancel().catch(() => undefined);
            return;
          }
        }
        if (ended || done) {
          if (!done) await reader.cancel().catch(() => undefined);
          finishUp();
          return;
        }
        // something was sent this round: let the reader take it before reading more
        if (lines.length) return;
      }
    },
    cancel() {
      void reader.cancel().catch(() => undefined);
    },
  });
}

/** An error from the provider as the error response the SDK expects, with the status that says what it is. */
async function errorResponse(upstream: Response): Promise<Response> {
  let message = '';
  try {
    const text = await upstream.text();
    try {
      const j = JSON.parse(text);
      const e = Array.isArray(j) ? j[0]?.error : j?.error;
      message = str(isObj(e) ? e.message : e) ?? str(j?.message) ?? text;
    } catch {
      message = text;
    }
  } catch {}
  let status = upstream.status;
  // Gemini answers a key it does not know with 400 INVALID_ARGUMENT
  if (status === 400 && /api key not valid|invalid api key|api_key_invalid|incorrect api key/i.test(message))
    status = 401;
  const type =
    status === 401
      ? 'authentication_error'
      : status === 403
        ? 'permission_error'
        : status === 404
          ? 'not_found_error'
          : status === 429
            ? 'rate_limit_error'
            : status >= 500
              ? 'api_error'
              : 'invalid_request_error';
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (status < 500 && status !== 429 && status !== 408) headers['x-should-retry'] = 'false';
  const retry = upstream.headers.get('retry-after');
  if (retry) headers['retry-after'] = retry;
  return new Response(
    JSON.stringify({
      type: 'error',
      error: { type, message: message.slice(0, 500) || `The AI provider answered ${status}.` },
    }),
    { status, headers },
  );
}

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/**
 * The `fetch` the SDK uses for a key from another provider: POST /v1/messages is answered from the provider's Chat
 * Completions endpoint; anything else the SDK asks for is not available.
 */
export function providerFetch(cfg: OwnAiKey, base?: typeof fetch): typeof fetch {
  const send: typeof fetch = base ?? ((input, init) => fetch(input, init));
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = urlOf(input);
    if (!/\/v1\/messages(\?|$)/.test(url) || (init?.method ?? 'GET').toUpperCase() !== 'POST')
      return new Response(
        JSON.stringify({
          type: 'error',
          error: { type: 'not_found_error', message: 'Not available with this AI provider.' },
        }),
        { status: 404, headers: { 'content-type': 'application/json', 'x-should-retry': 'false' } },
      );
    let body: Json = {};
    try {
      const parsed = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
      if (isObj(parsed)) body = parsed;
    } catch {}
    const model = str(body.model) ?? providerModel(cfg);
    const upstream = await send(`${providerBaseUrl(cfg)}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.key}` },
      body: JSON.stringify(toChatCompletions(body, cfg)),
      signal: init?.signal ?? null,
    });
    if (!upstream.ok) return errorResponse(upstream);
    const streamed = (upstream.headers.get('content-type') ?? '').includes('text/event-stream');
    if (body.stream === true) {
      const events =
        streamed && upstream.body
          ? chatStreamToEvents(upstream.body, model)
          : // the provider answered in one piece: replayed as a stream
            new Response(messageToEvents(fromChatCompletion((await upstream.json()) as Json, model))).body!;
      return new Response(events, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    const json = (await upstream.json()) as Json;
    return new Response(JSON.stringify(fromChatCompletion(json, model)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
}

/**
 * The SDK client options for the student's own key: Anthropic's own API for a Claude key, the translating fetch for
 * any other provider (the SDK then never reaches Anthropic, so its API key is a stand-in).
 */
export function ownClientOptions(
  cfg: OwnAiKey,
  base?: typeof fetch,
): { apiKey: string; fetch?: typeof fetch } {
  if (cfg.provider === 'anthropic') return { apiKey: cfg.key, ...(base ? { fetch: base } : {}) };
  return { apiKey: 'own-provider-key', fetch: providerFetch(cfg, base) };
}

/** What the chat calls the AI on this key: "Claude", "OpenAI", "Gemini" or "your AI". */
export function providerLabel(cfg: OwnAiKey | undefined): { name: string; maker: string } {
  if (!cfg) return { name: 'Claude', maker: 'Anthropic' };
  const p = PROVIDERS[cfg.provider];
  return cfg.provider === 'compatible'
    ? { name: 'your AI', maker: 'your AI provider' }
    : { name: p.name, maker: p.maker };
}
