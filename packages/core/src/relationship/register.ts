/**
 * How the student writes to one person, for the message being written (plan 53 §4.3). Built from the student's own
 * messages when a draft is written: no model, nothing stored. What kind of message it is (a first note, picking a chat
 * back up, a reply) decides the length more than who it is to, so every number is read from messages of the same kind on
 * the same channel first, then leaned toward this person as there are more messages to them.
 */
import { seniorityOf } from '../drafts/sector';
import { wordEditDistance } from '../style/voice';
import { stripQuotedReply } from '../text/email';
import { writtenWords } from './open';

const DAY = 86_400_000;
/** The last message is this old: writing again picks the conversation back up. */
export const RESTART_DAYS = 3;
/** With fewer of the student's messages than this there is nothing to read a habit from. */
export const REGISTER_MIN = 5;
/** First messages to people of the same standing, before their habit counts. */
export const PEERS_MIN = 3;

export type Move = 'first' | 'restart' | 'reply' | 'follow_on';

/** Where a message stands in the conversation: from the one before it. */
export function moveOf(before: { out: boolean; at: string } | undefined, at: string | Date): Move {
  if (!before) return 'first';
  const gap = new Date(at).getTime() - Date.parse(before.at);
  if (gap >= RESTART_DAYS * DAY) return 'restart';
  return before.out ? 'follow_on' : 'reply';
}

const STUDENT =
  /\b(student|undergrad(?:uate)?|freshman|sophomore|junior at|senior at|incoming|intern\b|class of 20\d\d|b\.?s\.? candidate|(?:bs|ba|ms|mba|phd) candidate|(?:cs|eecs|econ|math|stats|data science|business|engineering) (?:@|at) (?:uc|u |univ|[a-z]+ (?:university|college)))/i;

/** Who someone is to a student, for how a first message to them reads: another student, or how senior they are. */
export function standingOf(p: { title?: string | null; headline?: string | null }): string {
  const said = `${p.title ?? ''} ${p.headline ?? ''}`.trim();
  if (!said) return 'unknown';
  const seniority = seniorityOf(p.title ?? p.headline ?? undefined);
  if (STUDENT.test(said) && seniority !== 'exec') return 'student';
  return seniority;
}

/** One message the student sent. */
export interface SentMessage {
  text: string;
  at: string;
  move: Move;
  /** to the person the draft is for */
  toThem?: boolean;
  /** who it went to, as a standing: 'senior', 'student' and so on */
  standing?: string;
  /** what Orbit wrote, when the message started as one of its drafts */
  orbitWrote?: string | null;
}

export interface WritingRegister {
  /** what it was read from, strongest first */
  basis: 'person' | 'peers' | 'channel' | 'preset';
  /** messages to this person on this channel */
  n: number;
  move: Move;
  /** words in the student's messages of this kind here; none with too few to go on */
  words?: { p25: number; p50: number; p75: number; p90: number };
  casing: 'lower' | 'proper' | 'mixed';
  /** share of messages that open with a greeting, and the form it takes ("hey {first}") */
  greets: number;
  greeting?: string;
  /** how the student's newest messages to them start */
  openings: string[];
  /** share that end with a sign-off or their name */
  signs: number;
  signoff?: string;
  exclaims: number;
  emoji: number;
  endsWithPeriod: number;
  /** short forms the student used on this channel ("lmk") */
  shortForms: string[];
  /** 0 to 1 */
  formality: number;
}

const GREETING =
  /^(hi|hey|hello|dear|good (?:morning|afternoon|evening)|hiya|yo|heyy+|hii+|sup|what'?s up|wassup)\b/i;
const SIGNOFF =
  /^(best|thanks|thank you|thanks so much|thanks again|many thanks|cheers|regards|best regards|kind regards|warmly|sincerely|talk soon|take care|all the best)[,.!]?$/i;
const EMOJI = /\p{Extended_Pictographic}/u;
const SHORT_FORMS =
  /\b(lmk|rn|nw|tbh|idk|ngl|btw|hmu|wbu|hbu|fs|bet|ty|tysm|np|thx|pls|plz|gonna|wanna|gotta|kinda|imo|asap|w\/|u|ur|yea|yeah|yup|nah|tmrw|tmr|lol|haha|bc|cuz|def|prob|convo|deets|dm|omw|ig|fr)\b/gi;
const words = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Orbit's own words sent as they were (under 15% changed) teach nothing about how the student writes. */
export function orbitsOwn(m: Pick<SentMessage, 'text' | 'orbitWrote'>): boolean {
  const from = m.orbitWrote?.trim();
  if (!from) return false;
  return wordEditDistance(from, m.text) < Math.max(1, words(from)) * 0.15;
}

/** The messages a habit may be read from: their own words, and one body sent to many people counted once. */
export function learnable(sent: readonly SentMessage[]): (SentMessage & { raw: string })[] {
  const times = new Map<string, number>();
  const shape = (t: string) =>
    t
      .toLowerCase()
      .replace(/^(hi|hey|hello|dear)\s+\S+/, '$1')
      .replace(/\s+/g, ' ')
      .trim();
  const own = sent
    .filter((m) => !orbitsOwn(m))
    // `raw` keeps the sign-off the signature reader takes away
    .map((m) => ({ ...m, raw: stripQuotedReply(m.text), text: writtenWords(m.text) || m.text.trim() }))
    .filter((m) => m.text);
  for (const m of own) if (words(m.text) >= 12) times.set(shape(m.text), (times.get(shape(m.text)) ?? 0) + 1);
  const kept = new Set<string>();
  return own.filter((m) => {
    const k = shape(m.text);
    if ((times.get(k) ?? 0) < 5) return true;
    if (kept.has(k)) return false;
    kept.add(k);
    return true;
  });
}

interface Habits {
  lower: number;
  greets: number;
  signs: number;
  exclaims: number;
  emoji: number;
  endsWithPeriod: number;
  words: [number, number, number, number];
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const at = (sorted.length - 1) * p;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
}

const firstLine = (t: string) => t.trimStart().split('\n')[0]!.trim();

function signed(text: string, firstName: string): string | undefined {
  const lines = text
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return undefined;
  const last = lines[lines.length - 1]!;
  const above = lines[lines.length - 2]!;
  const isName = !!firstName && new RegExp(`^[-–—]?\\s*${esc(firstName)}\\b[^.?!]{0,20}$`, 'i').test(last);
  if (isName) return SIGNOFF.test(above) ? above.replace(/[,.!]$/, '') : firstName;
  return SIGNOFF.test(last) ? last.replace(/[,.!]$/, '') : undefined;
}

function habitsOf(texts: { text: string; raw: string }[], lengths: string[], firstName: string): Habits {
  const share = (f: (t: { text: string; raw: string }) => boolean) =>
    texts.length ? texts.filter(f).length / texts.length : 0;
  const sorted = lengths.map(words).sort((a, b) => a - b);
  return {
    lower: share(({ text }) => /^[a-z]/.test(text.replace(/^[^A-Za-z]+/, ''))),
    greets: share(({ text }) => GREETING.test(firstLine(text))),
    signs: share(({ raw }) => !!signed(raw, firstName)),
    exclaims: share(({ text }) => text.includes('!')),
    emoji: share(({ text }) => EMOJI.test(text)),
    endsWithPeriod: share(({ text }) => /\.$/.test(text.trim())),
    words: [
      percentile(sorted, 0.25),
      percentile(sorted, 0.5),
      percentile(sorted, 0.75),
      percentile(sorted, 0.9),
    ],
  };
}

/** A few messages of nearly one length would ask for exactly that length; nobody writes to the word. */
function lengthRange(
  p25: number,
  p50: number,
  p75: number,
  p90: number,
): NonNullable<WritingRegister['words']> {
  return {
    p25: Math.round(Math.min(p25, p50 * 0.7)),
    p50: Math.round(p50),
    p75: Math.round(Math.max(p75, p50 * 1.3)),
    p90: Math.round(Math.max(p90, p50 * 1.5)),
  };
}

function common(xs: (string | undefined)[]): string | undefined {
  const n = new Map<string, number>();
  for (const x of xs) if (x) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/** "hey {first}": the greeting without who it was to. */
function greetingForm(text: string): string | undefined {
  const m = firstLine(text).match(GREETING);
  if (!m) return undefined;
  const rest = firstLine(text).slice(m[0].length);
  const word = m[1]!.toLowerCase();
  return /^\s+(?:professor|prof\.?|dr\.?|mr\.?|ms\.?|mrs\.?)\s/i.test(rest)
    ? `${word} {title and last name}`
    : /^\s+[A-Za-z][\w'’-]*\s*[,!.]?/.test(rest)
      ? `${word} {first}`
      : word;
}

/**
 * The register for a message of `move` to one person. `sent` is the student's newest messages on the channel, the ones
 * to this person included. `standing` is the person's own, for someone the student has never written to.
 */
export function buildRegister(
  sent: readonly SentMessage[],
  p: { move: Move; firstName: string; standing?: string },
): WritingRegister {
  const all = learnable(sent).sort((a, b) => b.at.localeCompare(a.at));
  const theirs = all.filter((m) => m.toThem);
  const sameMove = all.filter((m) => m.move === p.move);
  const peers =
    !theirs.length && p.move === 'first' && p.standing
      ? sameMove.filter((m) => m.standing === p.standing)
      : [];
  const onPeers = peers.length >= PEERS_MIN;
  const base = onPeers ? peers : sameMove.length >= REGISTER_MIN ? sameMove : all;
  const enough = onPeers || all.length >= REGISTER_MIN;
  const n = theirs.length;
  // one or two messages to someone say little: the channel still leads until there are a few
  const w = enough ? n / (n + 4) : n ? 1 : 0;
  const channel = habitsOf(
    base,
    base.map((m) => m.text),
    p.firstName,
  );
  const theirMove = theirs.filter((m) => m.move === p.move);
  const theirLengths = (theirMove.length >= 3 ? theirMove : theirs).map((m) => m.text);
  const person = n ? habitsOf(theirs, theirLengths, p.firstName) : channel;
  const mix = (a: number, b: number) => a * w + b * (1 - w);
  // the length is the kind of message first: this person's own lengths count only over the same kind
  const wl = theirMove.length ? theirMove.length / (theirMove.length + 4) : 0;
  const len = (i: number) => person.words[i]! * wl + channel.words[i]! * (1 - wl);
  const lower = mix(person.lower, channel.lower);
  const casing = lower > 0.7 ? 'lower' : lower < 0.3 ? 'proper' : 'mixed';
  const greets = mix(person.greets, channel.greets);
  const signs = mix(person.signs, channel.signs);
  const endsWithPeriod = mix(person.endsWithPeriod, channel.endsWithPeriod);
  const voices = [...theirs, ...base];
  const basis: WritingRegister['basis'] =
    n >= 3 ? 'person' : onPeers ? 'peers' : enough ? 'channel' : n ? 'person' : 'preset';
  // one or two messages are not a length to hold anyone to
  const lengths = !enough && theirMove.length < 3 ? undefined : lengthRange(len(0), len(1), len(2), len(3));
  const forms = new Map<string, number>();
  for (const m of all)
    for (const f of new Set([...m.text.matchAll(SHORT_FORMS)].map((x) => x[0].toLowerCase())))
      forms.set(f, (forms.get(f) ?? 0) + 1);
  return {
    basis,
    n,
    move: p.move,
    ...(lengths ? { words: lengths } : {}),
    casing: all.length || n ? casing : 'proper',
    greets,
    ...withKey(
      'greeting',
      common((n ? theirs : base).map((m) => greetingForm(m.text))) ??
        common(voices.map((m) => greetingForm(m.text))),
    ),
    openings: theirs
      .slice(0, 5)
      .map((m) => firstLine(m.text).split(/\s+/).slice(0, 3).join(' '))
      .filter((o, i, a) => a.findIndex((x) => x.toLowerCase() === o.toLowerCase()) === i)
      .slice(0, 4),
    signs,
    ...withKey('signoff', common(voices.map((m) => signed(m.raw, p.firstName)))),
    exclaims: mix(person.exclaims, channel.exclaims),
    emoji: mix(person.emoji, channel.emoji),
    endsWithPeriod,
    shortForms: [...forms]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([f]) => f),
    formality: Math.min(1, (1 - lower) * 0.4 + greets * 0.2 + signs * 0.2 + endsWithPeriod * 0.2),
  };
}

const withKey = <K extends string, V>(k: K, v: V | undefined) =>
  v === undefined ? {} : ({ [k]: v } as Record<K, V>);

/** A habit the student has less often than this to someone is left out of a message to them. */
export const RARE = 0.2;
/** Under this many of their own messages there is no habit to hold a draft to. */
const isRead = (r: WritingRegister) => r.basis !== 'preset';

/** The register for the writer, in plain lines. Empty with nothing to go on: the style card leads then. */
export function registerText(r: WritingRegister, first: string): string {
  if (!isRead(r)) return '';
  const often = (x: number) =>
    x >= 0.8 ? 'almost always' : x >= 0.5 ? 'usually' : x >= RARE ? 'sometimes' : 'almost never';
  const from = {
    person: `read from their own messages to ${first} (${r.n}) and others of this kind here`,
    peers: `read from their first messages here to people of ${first}'s standing`,
    channel: 'read from their messages of this kind here',
    preset: '',
  }[r.basis];
  const move = {
    first: 'the first message to them',
    restart: 'picking a conversation back up',
    reply: 'a reply in a live conversation',
    follow_on: 'adding to a message of their own',
  }[r.move];
  return [
    `this message is: ${move}; ${from}`,
    r.words
      ? `length of their messages like this: usually ${r.words.p25} to ${r.words.p75} words, half under ${r.words.p50}; rarely over ${r.words.p90}`
      : '',
    r.casing === 'mixed'
      ? 'casing: either way'
      : `casing: ${r.casing === 'lower' ? 'all lower-case, names and "i" included' : 'normal capitals'}`,
    `greeting: ${often(r.greets)}${r.greets >= RARE && r.greeting ? ` ("${r.greeting}")` : ''}`,
    r.openings.length
      ? `their newest messages to ${first} start: ${r.openings.map((o) => `"${o}"`).join(', ')}`
      : '',
    `sign-off: ${often(r.signs)}${r.signs >= RARE && r.signoff ? ` ("${r.signoff}")` : ''}`,
    `ends with a period: ${often(r.endsWithPeriod)}; exclamation marks: ${often(r.exclaims)}; emoji: ${often(r.emoji)}`,
    r.shortForms.length ? `short forms they use: ${r.shortForms.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** How the student asked to sound with someone (style/voice.ts wayFor). */
export interface Way {
  tone?: 'casual' | 'neutral' | 'formal';
  length?: 'shorter' | 'longer';
}

/** The register with what the student asked for laid over what was read from their messages. */
export function withWay(r: WritingRegister, way: Way): WritingRegister {
  let out = r;
  if (way.tone === 'casual')
    out = {
      ...out,
      greeting: /^(hey|yo|sup|hiya)\b/.test(out.greeting ?? '') ? out.greeting : 'hey {first}',
      signs: 0,
      endsWithPeriod: Math.min(out.endsWithPeriod, 0.3),
      formality: Math.min(out.formality, 0.3),
    };
  if (way.tone === 'neutral')
    out = { ...out, casing: 'proper', emoji: 0, shortForms: [], openings: [], formality: 0.5 };
  if (way.tone === 'formal')
    out = {
      ...out,
      casing: 'proper',
      greets: 1,
      greeting: /^(hi|hello|dear)\b/.test(out.greeting ?? '') ? out.greeting : 'hi {first}',
      openings: [],
      signs: 1,
      signoff: out.signoff && SIGNOFF.test(out.signoff) ? out.signoff : 'Best',
      exclaims: 0,
      emoji: 0,
      endsWithPeriod: 1,
      shortForms: [],
      formality: 0.9,
    };
  const by = way.length === 'shorter' ? 0.7 : way.length === 'longer' ? 1.4 : 1;
  if (by !== 1 && out.words) {
    const n = (x: number) => Math.max(2, Math.round(x * by));
    const w = out.words;
    out = { ...out, words: { p25: n(w.p25), p50: n(w.p50), p75: n(w.p75), p90: n(w.p90) } };
  }
  return out;
}

/** The same, said to the writer: it comes before every habit read from their messages. */
export function wayText(way: Way, first: string): string {
  const said = [
    way.tone === 'casual' && 'casual, the way they text a friend',
    way.tone === 'neutral' && 'plain: friendly, neither casual nor formal',
    way.tone === 'formal' && 'formal: full sentences, a greeting and a sign-off',
    way.length === 'shorter' && 'shorter than usual',
    way.length === 'longer' && 'a little longer than usual',
  ].filter(Boolean);
  return said.length
    ? `the user asked for this with ${first}, before any habit here: ${said.join('; ')}`
    : '';
}

/**
 * How the student writes to someone, in a few words for the person's page: "short, lower-case, no sign-off". Undefined
 * with fewer than three of their own messages to them.
 */
export function registerWords(r: WritingRegister): string | undefined {
  return r.basis === 'person' && r.n >= 3 ? habitWords(r) : undefined;
}

/** The habits in a register, in a few words. Undefined without enough messages for a length. */
export function habitWords(r: WritingRegister): string | undefined {
  if (!r.words) return undefined;
  const w = r.words.p50;
  return [
    w <= 15 ? 'short' : w <= 60 ? 'a few lines' : 'long',
    r.casing === 'lower' ? 'lower-case' : '',
    r.greets < RARE
      ? 'no greeting'
      : r.greets >= 0.5 && r.greeting
        ? `starts "${r.greeting
            .replace(/\{first\}/, '')
            .replace(/\{.*\}/, '')
            .trim()}"`
        : '',
    r.signs < RARE ? 'no sign-off' : r.signs >= 0.5 && r.signoff ? `signs "${r.signoff}"` : '',
    r.exclaims >= 0.5 ? 'exclamation marks' : '',
    r.emoji >= 0.5 ? 'emoji' : '',
  ]
    .filter(Boolean)
    .slice(0, 4)
    .join(', ');
}

/**
 * The student's own messages to show the writer, picked by who they went to and what kind they are, never by topic: to
 * this person first, then the same kind to people of their standing, then the same kind here. Three to five, no two that
 * start alike, none far outside the length this message wants, one-word messages left out.
 */
export function pickExamples(
  sent: readonly SentMessage[],
  r: WritingRegister,
  o: { standing?: string; max?: number; chars?: number; skip?: ReadonlySet<string> } = {},
): { text: string; toThem: boolean }[] {
  const max = o.max ?? 5;
  const chars = o.chars ?? 1500;
  const fits = (t: string) => {
    const n = words(t);
    if (n < 2) return false;
    return !r.words || n <= Math.max(12, r.words.p90 * 1.5);
  };
  const all = learnable(sent)
    .sort((a, b) => b.at.localeCompare(a.at))
    .filter((m) => fits(m.text) && !o.skip?.has(m.text));
  const levels = [
    all.filter((m) => m.toThem && m.move === r.move),
    all.filter((m) => m.toThem),
    all.filter((m) => !m.toThem && m.move === r.move && !!o.standing && m.standing === o.standing),
    all.filter((m) => !m.toThem && m.move === r.move),
    ...(r.words ? [] : [all]),
  ];
  const out: { text: string; toThem: boolean }[] = [];
  const starts = new Set<string>();
  let left = chars;
  for (const level of levels)
    for (const m of level) {
      if (out.length >= max) return out;
      const start = m.text.toLowerCase().split(/\s+/).slice(0, 3).join(' ');
      if (starts.has(start) || m.text.length > left) continue;
      starts.add(start);
      left -= m.text.length;
      out.push({ text: m.text, toThem: !!m.toThem });
    }
  return out;
}
