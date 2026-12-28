/**
 * Commands typed in the chat box ("/email 20 seed investors in fintech"): which ones there are, and what the words
 * after one mean (docs/plan/47-outreach-commands.md §4). Read without a model, and pure: a command hands what it read
 * to the screen that runs it. Nothing in the app reads this list yet; the composer will.
 */
import { type GoalKind, normalizeEmail } from '@orbit/core';
import type { BatchOutreach } from '../db/schema';
import { namesGroups, whoPart } from '../engine/outreachAsks';
import { nameFromHandle } from '../engine/people';

/** What a command may use of the screen it was typed in. */
export interface SlashContext {
  /** the student's active goals, the first one first: they decide the purpose when the words do not */
  goalKinds?: readonly GoalKind[];
  /** start an outreach with what the student asked for */
  openOutreach(ask: OutreachAsk): Promise<void>;
  /** keep what the student thinks of Orbit, or read it back to the owner */
  leaveFeedback(words: string): Promise<void>;
}

export interface SlashCommand {
  name: string;
  title: string;
  /** about four words */
  description: string;
  argHint: string;
  /** false: picking it runs it */
  needsArgs: boolean;
  run(ctx: SlashContext, args: string): Promise<void>;
}

/** A person from a pasted list. Nothing is saved until the student presses the button. */
export interface PastedPerson {
  email: string;
  name: string;
  company?: string;
  /** the name was made from the address */
  checkName?: true;
}

export interface OutreachAsk {
  channel: BatchOutreach['channel'];
  purpose: BatchOutreach['purpose'];
  /** who to look for, in the student's words; empty for a pasted or a saved list */
  query: string;
  /** how many they asked for, 1 to 40 */
  count?: number;
  list?: 'to_contact' | 'targets';
  pasted?: PastedPerson[];
  /**
   * the whole message, only when it may name groups and what each gets: for `groupsFromMessage` once the batch is
   * made. `query` then has none of it.
   */
  message?: string;
  /** the conversation's name: no slash and nothing pasted in it */
  title: string;
  /** the turn as it is kept: as typed, but never the pasted addresses */
  turn: string;
}

export const MAX_COUNT = 40;

const outreachCommand = (
  channel: BatchOutreach['channel'],
  title: string,
  description: string,
): SlashCommand => ({
  name: channel,
  title,
  description,
  argHint: '20 seed investors in fintech',
  needsArgs: true,
  async run(ctx, args) {
    if (args.trim()) await ctx.openOutreach(readOutreach(channel, args, ctx.goalKinds));
  },
});

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  outreachCommand('email', 'Email outreach', 'Find people, email many'),
  outreachCommand('linkedin', 'LinkedIn outreach', 'Find people, message many'),
  {
    name: 'fb',
    title: 'Feedback',
    description: 'Tell us about Orbit',
    argHint: "What's good, or what's broken?",
    needsArgs: true,
    async run(ctx, args) {
      if (args.trim()) await ctx.leaveFeedback(args.trim());
    },
  },
];

/** The command a message starts with. A path, a typo or a stray slash is an ordinary message: undefined. */
export function parseSlash(text: string): { command: SlashCommand; args: string } | undefined {
  const m = /^\/([a-z]+)(?:\s([\s\S]*))?$/i.exec(text);
  const command = m && SLASH_COMMANDS.find((c) => c.name === m[1]!.toLowerCase());
  return command ? { command, args: (m[2] ?? '').trim() } : undefined;
}

/** The commands that start with what is typed so far ("/em", "em", or "/" for all of them). */
export function matchSlash(prefix: string): SlashCommand[] {
  const typed = prefix.replace(/^\//, '').toLowerCase();
  return SLASH_COMMANDS.filter((c) => c.name.startsWith(typed));
}

/**
 * A number in front is how many, when a lower-case word follows: "30 analysts" asks for 30, "500 Startups alumni"
 * names a firm.
 */
export function readCount(args: string): { count?: number; rest: string } {
  const text = args.trim();
  const m = /^(\d{1,6})\s+(?=\p{Ll})/u.exec(text);
  if (!m) return { rest: text };
  return { count: Math.min(MAX_COUNT, Math.max(1, Number(m[1]))), rest: text.slice(m[0].length) };
}

const TO_CONTACT =
  /^(?:(?:all|everyone|everybody|people|the people)\s+)?(?:(?:in|on|from)\s+)?(?:(?:my|the)\s+)?to[\s-]contact(?:\s+(?:list|people|stage))?$/i;
const MY_LIST = /^(?:(?:all|everyone|everybody|people|the people)\s+)?(?:(?:in|on|from)\s+)?my\s+list$/i;
const TARGETS =
  /^(?:(?:all|everyone|everybody|people|the people)\s+)?(?:(?:in|on|at|from)\s+)?my\s+target(?:s|\s+(?:companies|people|list))$/i;

/** A list the student already keeps, when the words name one and nothing else. */
export function readList(words: string): OutreachAsk['list'] {
  const t = words.replace(/[.!?]+$/, '').trim();
  if (TO_CONTACT.test(t) || MY_LIST.test(t)) return 'to_contact';
  return TARGETS.test(t) ? 'targets' : undefined;
}

/** What the student wants from these people, as the words or their first goal says. Always theirs to change. */
export function guessPurpose(words: string, goalKinds: readonly GoalKind[] = []): BatchOutreach['purpose'] {
  if (/\b(?:investors?|fundrais\w*|vcs?|angels?)\b/i.test(words)) return 'investors';
  if (/\b(?:beta|testers?|try (?:my|our)|feedback on (?:my|our))\b/i.test(words)) return 'beta';
  return goalKinds[0] === 'fundraising' ? 'investors' : 'coffee';
}

// ---------- a pasted list ----------

const ADDRESS = /[a-z0-9._%+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/i;
const ADDRESSES = new RegExp(ADDRESS.source, 'gi');

/** One line as cells: tabs, commas and semicolons part them, and a quoted cell keeps its own ("Acme, Inc."). */
function cells(line: string): string[] {
  const out = [''];
  let quoted = false;
  for (const ch of line)
    if (ch === '"') quoted = !quoted;
    else if (!quoted && /[\t,;]/.test(ch)) out.push('');
    else out[out.length - 1] += ch;
  return out.map((c) => c.replace(/\s+/g, ' ').trim());
}

type Column = 'name' | 'first' | 'last' | 'company';

/** What a header cell calls its column. */
function columnOf(cell: string): Column | undefined {
  if (/^first/i.test(cell)) return 'first';
  if (/^(?:last|sur)/i.test(cell)) return 'last';
  if (/company|organi[sz]ation|employer|\bfirm\b/i.test(cell)) return 'company';
  return /name|person|contact/i.test(cell) ? 'name' : undefined;
}

/** "Jane Doe <jane@x.com>" and "Jane Doe jane@x.com": what stands next to the address in its own cell. */
const beside = (cell: string) =>
  cell
    .replace(ADDRESS, '')
    .replace(/[<>()[\]]|mailto:/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:–-]+|[\s:–-]+$/g, '')
    .trim();

/** The people in a pasted list: one per address, each address once. Empty when there is no address in it. */
export function readPasted(text: string): PastedPerson[] {
  const out: PastedPerson[] = [];
  const seen = new Set<string>();
  let columns: (Column | undefined)[] | undefined;
  const add = (address: string, name?: string, company?: string) => {
    const email = address.toLowerCase();
    const key = normalizeEmail(email);
    if (seen.has(key)) return;
    seen.add(key);
    const handle = email.split('@')[0]!;
    out.push({
      email,
      name: name || nameFromHandle(handle) || handle,
      ...(company ? { company } : {}),
      ...(name ? {} : { checkName: true as const }),
    });
  };
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row = cells(line);
    const found = line.match(ADDRESSES) ?? [];
    if (!found.length) {
      // a header says which column is which; any other line without an address is not a person
      if (!out.length && row.some((c) => /e-?mail|address/i.test(c))) columns = row.map(columnOf);
      continue;
    }
    if (found.length > 1) {
      // several people on one line: each cell is one of them
      for (const cell of row) {
        const here = cell.match(ADDRESSES) ?? [];
        for (const a of here) add(a, here.length === 1 ? beside(cell) : undefined);
      }
      continue;
    }
    const at = row.findIndex((c) => ADDRESS.test(c));
    const by = (c: Column) => {
      const i = columns?.indexOf(c) ?? -1;
      return i >= 0 && i !== at ? row[i] || undefined : undefined;
    };
    if (columns?.some(Boolean)) {
      const name = by('name') ?? [by('first'), by('last')].filter(Boolean).join(' ');
      add(found[0]!, name || beside(row[at] ?? ''), by('company'));
      continue;
    }
    const inCell = beside(row[at] ?? '');
    const rest = row.filter((c, i) => i !== at && c);
    add(found[0]!, inCell || rest[0], inCell ? rest[0] : rest[1]);
  }
  return out;
}

// ---------- the words after /email and /linkedin ----------

export function readOutreach(
  channel: BatchOutreach['channel'],
  args: string,
  goalKinds: readonly GoalKind[] = [],
): OutreachAsk {
  const name = channel === 'email' ? 'Email outreach' : 'LinkedIn outreach';
  const text = args.trim();
  const pasted = channel === 'email' ? readPasted(text) : [];
  if (pasted.length) {
    const who = `${pasted.length} pasted ${pasted.length === 1 ? 'person' : 'people'}`;
    const around = text
      .split(/\r?\n/)
      .filter((l) => !ADDRESS.test(l))
      .join(' ')
      .trim();
    return {
      channel,
      // the words around the list say why, never the addresses in it ("vc@firm.com")
      purpose: guessPurpose(around, goalKinds),
      query: '',
      pasted,
      ...(namesGroups(around) ? { message: around } : {}),
      title: `${name}: ${who}`,
      turn: `/${channel} ${who}`,
    };
  }
  const grouped = namesGroups(text);
  const { count, rest: words } = readCount(text);
  const rest = grouped ? whoPart(words) : words;
  const list = readList(rest);
  const query = rest.replace(/\s+/g, ' ');
  return {
    channel,
    purpose: guessPurpose(words, goalKinds),
    query: list ? '' : query,
    ...(count ? { count } : {}),
    ...(list ? { list } : {}),
    ...(grouped ? { message: text } : {}),
    title: `${name}: ${query.slice(0, 80).trimEnd()}`,
    turn: `/${channel} ${text}`,
  };
}
