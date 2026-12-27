/**
 * A draft's words as they are written (`stream: true` on /drafts/compose, /drafts/words and /replies/draft), as server-sent events.
 * Each event is one `data: <json>` line and an empty line (DraftStreamEvent in @orbit/core server/api):
 *
 *   {"type":"delta","field":"body"|"subject","text"}   more of that text, to append
 *   {"type":"reset"}                                   the first try failed the checks: both texts start again
 *   {"type":"done","draft"}                            the draft as checked and saved, what the plain route answers
 *   {"type":"error","status","error":{code,message}}   it failed after words had started
 *
 * The stream opens with the first word, so a refusal before it is the usual JSON error with its status. What streams is
 * a preview: every check that rejects or rewrites runs on the whole text, and `done` has the result. A line starting
 * with `:` keeps the connection open. The tab going away stops nothing: the draft is finished, saved and pulled.
 */
import type { DraftStreamEvent, DraftWords, ServerDraft } from '@orbit/core/server/api';
import type { Behind } from '../behind.ts';
import { HttpError } from '../http.ts';
import type { OnWords } from './compose.ts';

/** How often a quiet stream says it is still there. */
const KEEP_ALIVE_MS = 10_000;

/**
 * The string fields of a JSON object that is still being written, as far as they go. Only the object's own fields are
 * read; one not begun yet, or null, is left out.
 */
export function partialStrings<K extends string>(
  json: string,
  keys: readonly K[],
): Partial<Record<K, string>> {
  const out: Partial<Record<K, string>> = {};
  let depth = 0;
  let key: string | undefined;
  let value = false;
  for (let i = 0; i < json.length; i++) {
    const c = json[i]!;
    if (c === '"') {
      const from = i + 1;
      let to = from;
      while (to < json.length && json[to] !== '"') to += json[to] === '\\' ? 2 : 1;
      const text = unescaped(json.slice(from, to));
      i = to;
      if (depth !== 1) continue;
      if (!value) key = text;
      else if (key !== undefined && (keys as readonly string[]).includes(key)) out[key as K] = text;
    } else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') depth--;
    else if (depth === 1 && c === ':') value = true;
    else if (depth === 1 && c === ',') value = false;
  }
  return out;
}

/** A JSON string's insides as text, without an escape or a pair of characters that is only half there. */
function unescaped(raw: string): string {
  // at most a \\uXXXX is cut, so what is left after dropping the last escape always reads
  for (const s of [raw, raw.replace(/\\(?:u[0-9a-fA-F]{0,3})?$/, '')]) {
    try {
      return (JSON.parse(`"${s}"`) as string).replace(/[\ud800-\udbff]$/, '');
    } catch {
      // the last escape is not all there yet
    }
  }
  return '';
}

/**
 * Answers with the stream of `write`, which is given what to call with the words so far. Rejects as `write` does when
 * it fails before the first word.
 */
export async function streamDraft(
  write: (onWords: OnWords) => Promise<ServerDraft | DraftWords>,
  behind?: Behind,
): Promise<Response> {
  const encoder = new TextEncoder();
  let out: ReadableStreamDefaultController<Uint8Array> | undefined;
  const waiting: string[] = [];
  const put = (line: string) => {
    if (!out) return void waiting.push(line);
    try {
      out.enqueue(encoder.encode(line));
    } catch {
      // the tab is gone: the draft is still finished and saved
    }
  };
  const send = (e: DraftStreamEvent<ServerDraft | DraftWords>) => put(`data: ${JSON.stringify(e)}\n\n`);

  let first: () => void = () => {};
  const begun = new Promise<void>((ok) => {
    first = ok;
  });
  let turn = 1;
  const said = { subject: '', body: '' };
  const onWords: OnWords = (soFar, t) => {
    if (t !== turn || (['subject', 'body'] as const).some((f) => !soFar[f].startsWith(said[f]))) {
      if (said.subject || said.body) send({ type: 'reset' });
      turn = t;
      said.subject = said.body = '';
    }
    for (const field of ['subject', 'body'] as const) {
      const text = soFar[field].slice(said[field].length);
      if (!text) continue;
      said[field] = soFar[field];
      send({ type: 'delta', field, text });
      first();
    }
  };

  const work = write(onWords);
  behind?.(work.catch(() => undefined));
  // the first word, or the end when there never was one (a template): a refusal throws here
  await Promise.race([begun, work]);

  let alive: ReturnType<typeof setInterval> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      out = c;
      for (const line of waiting.splice(0)) put(line);
      alive = setInterval(() => put(':\n\n'), KEEP_ALIVE_MS);
      void work
        .then(
          (draft) => send({ type: 'done', draft }),
          (e) => {
            const known = e instanceof HttpError;
            if (!known) console.error('[orbit stream]', e instanceof Error ? (e.stack ?? e.message) : e);
            send({
              type: 'error',
              status: known ? e.status : 500,
              error: known
                ? { code: e.code, message: e.message }
                : { code: 'internal', message: 'That did not work. Try again.' },
            });
          },
        )
        .finally(() => {
          clearInterval(alive);
          try {
            c.close();
          } catch {
            // closed by the tab already
          }
        });
    },
    cancel() {
      clearInterval(alive);
    },
  });
  return new Response(body, {
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' },
  });
}
