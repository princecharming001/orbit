/**
 * One chat turn through the real engine, the real loop and the real SDK, with a hand in the model's place: the tool
 * calls made so far are streamed back as the model's own, and the request the loop sends next holds, as its last
 * message, exactly what the model would read.
 */
import type Anthropic from '@anthropic-ai/sdk';
import type { User } from '@orbit/core';
import { createChatEngine } from '../../../../agent';
import { type ChatClient, makeChatClient, SHARED_KEY } from '../../../../agent/client';
import { execute, registry } from '../../../../registry';
import { type ScriptTurn, scriptedFetch } from '../../../../test/fakeAnthropic';
import type { ResultEnvelope } from '../../../../types';
import type { Card, LogEntry } from './desk';
import { fixedIds, PROXY } from './world';

type Body = Anthropic.Beta.MessageCreateParamsStreaming;

/** The log as the model's own answers: one round for each tool call. */
export function scriptOf(log: readonly LogEntry[]): ScriptTurn[] {
  const out: ScriptTurn[] = [];
  let next: ScriptTurn = {};
  log.forEach((e, i) => {
    if (e.kind === 'toolsearch') (next.toolSearch ??= []).push({ query: e.query, found: e.found });
    else if (e.kind === 'web_search') (next.webSearch ??= []).push({ query: e.query, error: 'unavailable' });
    else if (e.kind === 'say') next.text = e.text;
    else {
      out.push({ ...next, toolCalls: [{ id: idOf(i), name: e.tool, input: e.input }] });
      next = {};
    }
  });
  return out;
}
export const idOf = (i: number) => `toolu_play_${i + 1}`;

export interface Played {
  /** the first request of the turn; undefined when the chat answered without the model */
  first?: Body;
  /** what the model reads for each tool call, by tool_use id */
  results: Map<string, { text: string; isError: boolean }>;
  envelopes: Map<string, ResultEnvelope>;
  errors: string[];
}

export async function playTurn(o: {
  user: User;
  said: string;
  now: Date;
  log: readonly LogEntry[];
}): Promise<Played> {
  const script = scriptOf(o.log);
  const fake = scriptedFetch(script);
  const bodies: Body[] = [];
  let reached!: () => void;
  const waiting = new Promise<void>((r) => {
    reached = r;
  });
  const real = makeChatClient(SHARED_KEY, {
    baseURL: PROXY,
    maxRetries: 0,
    fetch: async (input, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Body);
      if (bodies.length <= script.length) return fake.fetch(input, init);
      // the model's turn to speak: this request is what it would read
      reached();
      return new Promise<Response>((_, no) => {
        init?.signal?.addEventListener('abort', () => no(new DOMException('Aborted', 'AbortError')));
      });
    },
  });
  // one call a round where the model could make several at once, so the loop's limit on rounds would come too soon
  const client = {
    beta: {
      messages: {
        toolRunner: (p: object, opts: object) =>
          real.beta.messages.toolRunner({ ...p, max_iterations: 200 } as never, opts),
      },
    },
  } as unknown as ChatClient;
  const engine = createChatEngine({
    registry,
    execute,
    user: o.user,
    now: () => o.now,
    chatMode: () => 'smart',
    client: () => client,
    prefixMismatch: 'error',
  });
  fixedIds(1_000_000);
  const { id } = await engine.startConversation({ temporary: false });
  const envelopes = new Map<string, ResultEnvelope>();
  const errors: string[] = [];
  const stop = new AbortController();
  const sent = engine.send(
    id,
    o.said,
    (e) => {
      if (e.type === 'tool_result') envelopes.set(e.toolUseId, e.envelope);
      if (e.type === 'error') errors.push(`${e.kind}: ${e.message}`);
    },
    stop.signal,
  );
  await Promise.race([waiting, sent]);
  const results: Played['results'] = new Map();
  for (const m of bodies.at(-1)?.messages ?? [])
    if (m.role === 'user' && Array.isArray(m.content))
      for (const b of m.content)
        if (b.type === 'tool_result')
          results.set(b.tool_use_id, {
            text:
              typeof b.content === 'string'
                ? b.content
                : (b.content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join(''),
            isError: !!b.is_error,
          });
  const before = errors.slice();
  stop.abort();
  await Promise.race([sent, new Promise((r) => setTimeout(r, 2_000))]);
  return { first: bodies[0], results, envelopes, errors: before };
}

interface UiRow {
  name?: string;
  personId?: string;
  band?: string;
  person?: { displayName?: string };
}
interface Ui {
  title?: string;
  items?: { text?: string; label?: string }[];
  rows?: UiRow[];
  table?: { query?: string; result: { rows: UiRow[] } };
  fallback?: { tier: string; rows: UiRow[] }[];
  onlyOne?: { person?: { displayName?: string } };
  options?: { label: string; message: string }[];
  topic?: string;
}

/** What the student sees of a result: the kind of card, its title, how many rows, and who is on it. */
export function cardOf(n: number, tool: string, input: unknown, env: ResultEnvelope): Card {
  const data = (env.data ?? {}) as { ui?: Ui } & Ui;
  const ui = data.ui ?? data;
  const nameOf = (r: UiRow) => r.name ?? r.person?.displayName ?? '';
  const card: Card = { n, tool, kind: env.kind, title: ui.title ?? ui.table?.query, count: 0, people: [] };
  const friends =
    tool === 'search_network_more' && (input as { action?: string } | undefined)?.action === 'friends';
  if (env.kind === 'error') return { ...card, note: env.summary };
  if (ui.table) {
    const rows = ui.table.result.rows;
    return {
      ...card,
      table: true,
      count: rows.length,
      people: rows.map((r) => ({ name: nameOf(r), group: r.personId ? 'own' : 'new' })),
    };
  }
  if (env.kind === 'people_table') {
    const fit = (ui.rows ?? []).filter((r) => !r.band || r.band === 'strong' || r.band === 'likely');
    const near = (ui.fallback ?? []).flatMap((s) => s.rows);
    return {
      ...card,
      table: true,
      count: fit.length + near.length,
      people: [
        ...fit.map((r) => ({ name: nameOf(r), group: 'own' as const })),
        ...near.map((r) => ({ name: nameOf(r), group: 'closest' as const })),
      ],
    };
  }
  if (ui.onlyOne?.person?.displayName)
    return { ...card, sentence: true, people: [{ name: ui.onlyOne.person.displayName, group: 'own' }] };
  if (ui.options) return { ...card, count: ui.options.length, options: ui.options };
  if (ui.items)
    return {
      ...card,
      count: ui.items.length,
      people: friends ? ui.items.map((i) => ({ name: i.text ?? '', group: 'friends' as const })) : [],
      ...(friends ? {} : { items: ui.items.map((i) => i.text ?? i.label ?? '') }),
    };
  return card;
}
