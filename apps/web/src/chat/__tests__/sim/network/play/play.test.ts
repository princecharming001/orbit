/**
 * Play the chat model by hand. Skipped unless ORBIT_PLAY_DIR names a session folder outside the repo. Each run builds
 * the session's world again, plays its earlier tool calls back through the real chat loop, and then:
 *
 *   ORBIT_PLAY_DO=start  writes what the model is sent for the student's message: the system prompt, the tools
 *   ORBIT_PLAY_DO=call   runs the call in <session>/operator/next.json and writes what the model reads back
 *
 * The commands that need no world (find a tool, say the reply, check the session) are in desk.ts, run by node alone.
 * ORBIT_PLAY_NETS is the folder of the real networks, which never enter the repo.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../integrations/anthropic', async (orig) =>
  (await import('../judge')).withScriptedJudge(orig),
);

import { parseToolResult } from '../../../../agent/loop';
import type { LogEntry, Meta, ToolDef } from './desk';
import { cardOf, idOf, playTurn } from './turn';
import { buildWorld } from './world';

const dir = process.env.ORBIT_PLAY_DIR;
const todo = process.env.ORBIT_PLAY_DO;

describe.skipIf(!dir)('play the chat by hand', () => {
  it(`${todo}`, async () => {
    const at = (f: string) => resolve(dir!, f);
    if (resolve(dir!).startsWith(resolve(process.cwd(), '../..')))
      throw new Error('The session folder must be outside the repo.');
    // nothing leaves the machine: a model or a page this run has no stand-in for is out of reach, as when offline
    const blocked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      blocked.push(String(input instanceof Request ? input.url : input).split('?')[0]!);
      throw new TypeError('fetch failed (a played session has no network)');
    }) as typeof fetch;

    const t0 = performance.now();
    const meta = JSON.parse(readFileSync(at('operator/meta.json'), 'utf8')) as Meta;
    const { user, people } = await buildWorld({ world: meta.world, nets: process.env.ORBIT_PLAY_NETS });
    const built = performance.now();
    const log = existsSync(at('operator/log.jsonl'))
      ? readFileSync(at('operator/log.jsonl'), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as LogEntry)
      : [];
    const next =
      todo === 'call'
        ? (JSON.parse(readFileSync(at('operator/next.json'), 'utf8')) as LogEntry & { kind: 'call' })
        : undefined;
    const all = next ? [...log, next] : log;
    const played = await playTurn({ user, said: meta.message, now: new Date(meta.now), log: all });
    const time = () =>
      appendFileSync(
        at('operator/timing.jsonl'),
        `${JSON.stringify({ do: todo, tool: next?.tool, people, worldMs: Math.round(built - t0), turnMs: Math.round(performance.now() - built), blocked: [...new Set(blocked)], errors: played.errors })}\n`,
      );

    if (!next) {
      if (!played.first)
        throw new Error(
          'The chat answers this message without asking the model, so there is nothing to play.',
        );
      const body = played.first;
      writeFileSync(at('operator/request.json'), JSON.stringify(body, null, 2));
      const system = (body.system as { text: string }[]).map((b) => b.text);
      // what the loop adds for this turn goes out as a system message just after the student's own
      const turn = body.messages
        .filter((m) => (m.role as string) === 'system')
        .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
        .flatMap((b) => (b.type === 'text' ? [b.text] : []));
      writeFileSync(at('system.txt'), `${[...system, ...turn].join('\n\n')}\n`);
      const tools = (body.tools ?? []) as unknown as (ToolDef & { defer_loading?: boolean; type?: string })[];
      const plain = ({ name, description, input_schema }: ToolDef) => ({ name, description, input_schema });
      writeFileSync(
        at('tools.json'),
        JSON.stringify(
          tools
            .filter((t) => !t.defer_loading)
            .map((t) => (t.input_schema ? plain(t) : { type: t.type, name: t.name })),
          null,
          2,
        ),
      );
      writeFileSync(
        at('operator/deferred.json'),
        JSON.stringify(tools.filter((t) => t.defer_loading).map(plain)),
      );
      time();
      return;
    }

    const i = all.length - 1;
    const result = played.results.get(idOf(i));
    const env = played.envelopes.get(idOf(i));
    time();
    if (!result) throw new Error(`The turn ended before the tool answered. ${played.errors.join(' ')}`);
    // the calls before this one must have gone as they did when they were made
    const drift = log.flatMap((e, k) =>
      e.kind === 'call' && played.results.get(idOf(k))?.text !== e.result ? [k + 1] : [],
    );
    if (drift.length) appendFileSync(at('operator/drift.jsonl'), `${JSON.stringify({ at: i + 1, drift })}\n`);
    let data: unknown;
    try {
      data = parseToolResult(result.text);
    } catch {
      // an input the schema refused is answered in plain words
    }
    const entry: LogEntry = { ...next, result: result.text, isError: result.isError, data };
    appendFileSync(at('operator/log.jsonl'), `${JSON.stringify(entry)}\n`);
    if (env)
      appendFileSync(at('cards.jsonl'), `${JSON.stringify(cardOf(i + 1, next.tool, next.input, env))}\n`);
    writeFileSync(at('operator/out.txt'), `${result.text}\n`);
    expect(result.text).toBeTruthy();
  }, 900_000);
});
