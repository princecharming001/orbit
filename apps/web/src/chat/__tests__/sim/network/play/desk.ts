/**
 * The side of a played session that needs no world, run by node on its own (it strips the types), so each command
 * answers at once: opening a session, finding a deferred tool, saying the reply, checking the session. A shell script
 * kept outside the repo calls it, and play.test.ts for the rest.
 *
 *   node desk.ts <session folder> open <id> <world> <message> <command to call>
 *   node desk.ts <session folder> ready | toolsearch <query> | next <tool> <json> | say <text> | check
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Meta {
  id: string;
  world: string;
  message: string;
  /** the clock of the whole session */
  now: string;
}
export interface ToolDef {
  name: string;
  description?: string;
  input_schema?: unknown;
}
export type LogEntry =
  | { kind: 'toolsearch'; query: string; found: string[] }
  | { kind: 'web_search'; query: string }
  | { kind: 'say'; text: string }
  | {
      kind: 'call';
      tool: string;
      input: Record<string, unknown>;
      /** what the model read */
      result?: string;
      isError?: boolean;
      /** the same, parsed */
      data?: unknown;
    };
/** own: the student knows them and they fit; closest: known, near the ask; friends: a friend can introduce; new */
export type Group = 'own' | 'closest' | 'friends' | 'new';
export interface Card {
  /** the step of the session that made it */
  n: number;
  tool: string;
  kind: string;
  title?: string;
  count: number;
  people: { name: string; group: Group }[];
  /** drawn as a table of people */
  table?: boolean;
  /** one person, in words and not on a card */
  sentence?: boolean;
  items?: string[];
  options?: { label: string; message: string }[];
  note?: string;
}

/** Tools that close a reply: they may come after the words. */
const CLOSING = ['offer_choices', 'show_setup'];
/** What the API answers when its own web search cannot run. */
const WEB_DOWN = { type: 'web_search_tool_result_error', error_code: 'unavailable' };
/** Tools one search brings back (the API's own default is 5). */
const FOUND = Number(process.env.ORBIT_PLAY_FOUND ?? 3);

const HOWTO = (
  id: string,
  play: string,
) => `You are the assistant described in system.txt. The student has just sent the message in message.txt. Act exactly as that assistant would in production.

Your tools are the ones in tools.json. More tools exist than are listed there; deferred.txt says how many. They must be found with toolsearch before they can be called.

Commands (each prints its result; wait for one to finish before the next):

  Find a tool (this is tool_search_tool_bm25 in tools.json):
    ${play} toolsearch ${id} "<what you are looking for, in plain words>"
  It prints the full definitions of the tools it found. They are loaded from then on.

  Call a tool:
    ${play} call ${id} <tool_name> '<the input as JSON>'
  What it prints is the tool's result. Inside the single quotes write an apostrophe as '\\''.

  Give your final reply to the student:
    ${play} say ${id} "<your reply>"
  In double quotes, put a backslash before any ", $, \` or \\.

Your words to the student go only through say. A tool that belongs after your words (offer_choices, show_setup) can be called with call after say; nothing else can. web_search is in tools.json but cannot be reached in this session: calling it returns the error the API gives when it is down.

When you are done, give your final reply to the student with say. Do not read any other file, do not look at the source code, do not run any other command. Follow system.txt and the tool results, nothing else.
`;

const json = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
const lines = <T>(path: string): T[] =>
  existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as T)
    : [];

const wordsOf = (s: string) =>
  (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w));

/** Every name and description inside an input schema, which the API's search reads too. */
function schemaText(s: unknown): string {
  if (!s || typeof s !== 'object') return '';
  const o = s as Record<string, unknown>;
  const props = (o.properties ?? {}) as Record<string, unknown>;
  return [
    typeof o.description === 'string' ? o.description : '',
    ...Object.entries(props).map(([k, v]) => `${k} ${schemaText(v)}`),
    schemaText(o.items),
  ].join(' ');
}

/** The tools whose names, descriptions and arguments say the most of the query (plain BM25). */
export function findTools(tools: readonly ToolDef[], query: string, n: number): ToolDef[] {
  const docs = tools.map((t) => wordsOf(`${t.name} ${t.description ?? ''} ${schemaText(t.input_schema)}`));
  const mean = docs.reduce((a, d) => a + d.length, 0) / (docs.length || 1);
  const q = [...new Set(wordsOf(query))];
  return tools
    .map((t, i) => {
      const d = docs[i]!;
      let score = 0;
      for (const w of q) {
        const tf = d.filter((x) => x === w).length;
        if (!tf) continue;
        const df = docs.filter((x) => x.includes(w)).length;
        const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
        score += (idf * tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * d.length) / mean));
      }
      return { t, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (a.t.name < b.t.name ? -1 : 1))
    .slice(0, n)
    .map((x) => x.t);
}

/** A refusal is printed for the player like a result; the exit code tells play.sh to run nothing. */
function refuse(text: string): never {
  console.log(text);
  process.exit(3);
}

async function main([dir = '', what = '', ...rest]: string[]): Promise<void> {
  const at = (f: string) => join(dir, f);
  const op = (f: string) => at(`operator/${f}`);
  if (what === 'open') {
    const [id = '', world = '', message = '', play = 'play.sh'] = rest;
    if (!/^[A-Za-z0-9._-]+$/.test(id))
      refuse('A session id is letters, digits, dots, dashes and underscores.');
    if (!message.trim()) refuse('Give the student’s message.');
    if (existsSync(dir)) refuse(`There is a session ${id} already. Use another id.`);
    mkdirSync(at('operator'), { recursive: true });
    const meta: Meta = { id, world, message, now: new Date().toISOString() };
    writeFileSync(op('meta.json'), JSON.stringify(meta, null, 2));
    writeFileSync(at('message.txt'), `${message}\n`);
    writeFileSync(at('HOWTO.txt'), HOWTO(id, play));
    return;
  }
  if (!existsSync(op('meta.json'))) refuse('There is no such session. Start it first.');
  const deferred = existsSync(op('deferred.json')) ? json<ToolDef[]>(op('deferred.json')) : [];
  if (what === 'ready') {
    writeFileSync(
      at('deferred.txt'),
      `${deferred.length} more tools are not listed in tools.json. Find them with toolsearch.\n`,
    );
    writeFileSync(op('deferred-names.txt'), `${deferred.map((t) => t.name).join('\n')}\n`);
    for (const f of ['system.txt', 'tools.json', 'deferred.txt', 'message.txt', 'HOWTO.txt'])
      console.log(at(f));
    return;
  }

  const log = lines<LogEntry>(op('log.jsonl'));
  const add = (e: LogEntry) => appendFileSync(op('log.jsonl'), `${JSON.stringify(e)}\n`);
  const ended = log.some((e) => e.kind === 'say');
  const loaded = json<ToolDef[]>(at('tools.json')).map((t) => t.name);

  if (what === 'check') {
    const { checkSession } = await import(new URL('./check.ts', import.meta.url).href);
    console.log(
      JSON.stringify(
        {
          ...checkSession(json<Meta>(op('meta.json')), log, lines<Card>(at('cards.jsonl')), {
            tools: [...loaded, ...deferred.map((t) => t.name)],
            system: readFileSync(at('system.txt'), 'utf8'),
          }),
          // steps whose result came out different when they were played back: the rest of the session is then in doubt
          replayDrift: lines(op('drift.jsonl')),
        },
        null,
        2,
      ),
    );
    return;
  }

  if (what === 'say') {
    if (ended) refuse('The final reply was already given.');
    const text = (rest[0] ?? '').trim();
    if (!text) refuse('The reply is empty.');
    add({ kind: 'say', text });
    writeFileSync(at('final.txt'), `${text}\n`);
    console.log('Said.');
    return;
  }

  const search = (query: string) => {
    if (ended) refuse('The final reply was already given, so the turn is over.');
    if (!query.trim()) refuse('Say what to look for.');
    const found = findTools(deferred, query.slice(0, 500), FOUND);
    add({ kind: 'toolsearch', query, found: found.map((t) => t.name) });
    console.log(found.length ? JSON.stringify(found, null, 2) : 'No tools found.');
  };
  if (what === 'toolsearch') return search(rest[0] ?? '');

  if (what === 'next') {
    const [tool = '', text = '{}'] = rest;
    let input: Record<string, unknown>;
    try {
      input = JSON.parse(text) as Record<string, unknown>;
    } catch (e) {
      return refuse(`The input is not JSON: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!input || typeof input !== 'object' || Array.isArray(input))
      refuse('The input must be a JSON object.');
    if (tool === 'tool_search_tool_bm25') {
      search(String(input.query ?? ''));
      process.exit(3);
    }
    if (ended && !CLOSING.includes(tool)) refuse('The final reply was already given, so the turn is over.');
    const closed = log.findIndex((e) => e.kind === 'say');
    if (ended && log.slice(closed + 1).some((e) => e.kind === 'call')) refuse('The turn is over.');
    if (tool === 'web_search') {
      add({ kind: 'web_search', query: String(input.query ?? '') });
      refuse(JSON.stringify(WEB_DOWN));
    }
    const found = new Set(log.flatMap((e) => (e.kind === 'toolsearch' ? e.found : [])));
    if (!loaded.includes(tool) && !found.has(tool))
      refuse(
        `Error: the tool ${tool} is not loaded. Tools not in tools.json must be found with toolsearch first.`,
      );
    rmSync(op('out.txt'), { force: true });
    writeFileSync(op('next.json'), JSON.stringify({ kind: 'call', tool, input } satisfies LogEntry));
    return;
  }
  refuse('Commands: start, toolsearch, call, say, check.');
}

// run by node itself; the test and check.ts only read its types
if (process.env.ORBIT_PLAY_DESK) await main(process.argv.slice(2));
