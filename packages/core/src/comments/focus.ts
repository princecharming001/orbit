/**
 * Comments: the student's focus, a short list of what to look for first (a field, a role, an industry, a company, a
 * city). Kept as one line in comment_settings.focus, the entries joined with ", ", at most FOCUS_MAX_CHARS in all.
 *
 * Anything typed counts, a word outside the suggestions or one spelled wrong included, as long as it reads like words:
 * keyboard mash, random characters, profanity, an entry with no letters or a sentence-long one is turned away with one
 * gentle line. The browser checks as the student types; orbit-api checks again before it keeps anything.
 */

/** The column's limit. */
export const FOCUS_MAX_CHARS = 200;
/** One entry: a few words, never a sentence. */
export const FOCUS_ITEM_MAX_CHARS = 60;
/** How many entries fit, whatever their length. */
export const FOCUS_MAX_ITEMS = 8;
export const FOCUS_SEPARATOR = ', ';

/** What is said when an entry is turned away. Short and kind: most of the time it was a slip. */
export const FOCUS_WORDS = {
  garbage: 'That does not look like a field, role, company or place. Try a few plain words.',
  long: 'Keep each one to a few words.',
  full: 'That is plenty for now. Remove one to add another.',
  short: 'Use at least two letters.',
} as const;
export type FocusProblem = keyof typeof FOCUS_WORDS;

const ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
/** Four keys side by side on a keyboard that no word uses. */
const MASH_FOUR = ['asdf', 'sdfg', 'dfgh', 'fghj', 'ghjk', 'hjkl', 'zxcv', 'xcvb', 'cvbn', 'vbnm', 'qwer'];
/** Words nobody means as a focus. Matched as the start of a word, so "fucking" counts and "Scunthorpe" does not. */
const PROFANE = [
  'fuck',
  'shit',
  'bitch',
  'cunt',
  'asshole',
  'dickhead',
  'bastard',
  'bollocks',
  'wanker',
  'motherf',
  'slut',
  'whore',
  'porn',
  'nigg',
  'faggot',
];

/** Short names that are mostly signs, and fine: languages and stacks. */
const SIGNS_OK = new Set(['c++', 'c#', 'f#', '.net', 'r', 'go', 'ui', 'ux', 'ai', 'ml']);

/** Runs of five keys in a row on a keyboard, either way: "qwert", "lkjhg". */
function keyboardRun(word: string): boolean {
  for (const row of ROWS) {
    const back = [...row].reverse().join('');
    for (let i = 0; i + 5 <= row.length; i++)
      if (word.includes(row.slice(i, i + 5)) || word.includes(back.slice(i, i + 5))) return true;
  }
  return MASH_FOUR.some((m) => word.includes(m));
}

/** What is wrong with one entry, or undefined when it reads like words. `chosen`: the entries already kept. */
export function focusProblem(raw: string, chosen: readonly string[] = []): FocusProblem | undefined {
  const t = raw.replace(/\s+/g, ' ').trim();
  if (SIGNS_OK.has(t.toLowerCase())) return chosen.length >= FOCUS_MAX_ITEMS ? 'full' : undefined;
  const letters = t.match(/\p{L}/gu) ?? [];
  if (!letters.length) return 'garbage';
  if (letters.length < 2) return 'short';
  if (t.length > FOCUS_ITEM_MAX_CHARS) return 'long';
  if (chosen.length >= FOCUS_MAX_ITEMS) return 'full';
  if (joinFocus([...chosen, t]).length > FOCUS_MAX_CHARS) return 'full';
  const visible = t.replace(/\s/g, '');
  // a few digits and signs are fine (C++, Web3, Series A-B), a line of them is not
  const odd = visible.length - letters.length;
  if (odd / visible.length > 0.4) return 'garbage';
  // the same character four times running: "aaaa", "!!!!"
  if (/(.)\1{3,}/u.test(t)) return 'garbage';
  const lower = t.toLowerCase();
  for (const w of lower.split(/[^\p{L}]+/u).filter(Boolean)) {
    if (PROFANE.some((p) => w.startsWith(p))) return 'garbage';
    if (keyboardRun(w)) return 'garbage';
    // only Latin letters are judged by their vowels; another script is taken as it is
    if (/^[a-z]+$/.test(w)) {
      if (w.length >= 5 && !/[aeiouy]/.test(w)) return 'garbage';
      // six consonants running is not a word in any language Orbit serves: "xkcdqzt"
      if (/[^aeiouy]{6,}/.test(w)) return 'garbage';
      // a long run of letters with almost no vowels: "hjgkfdsa"
      const vowels = (w.match(/[aeiouy]/g) ?? []).length;
      if (w.length >= 8 && vowels / w.length < 0.2) return 'garbage';
    }
  }
  return undefined;
}

/** The plain words for a problem. */
export const focusProblemWords = (p: FocusProblem): string => FOCUS_WORDS[p];

/** The entries in a stored focus line, in order, each tidied. */
export function splitFocus(line: string | undefined | null): string[] {
  return (line ?? '')
    .split(',')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

export function joinFocus(items: readonly string[]): string {
  return items.join(FOCUS_SEPARATOR);
}

/**
 * The focus line to keep from what was sent: each entry tidied, the same entry once (whatever its case), within the
 * limits. `bad` lists the entries turned away and why, so the server can refuse with the first one's words.
 */
export function cleanFocus(line: string): {
  focus: string;
  items: string[];
  bad: { item: string; problem: FocusProblem }[];
} {
  const items: string[] = [];
  const bad: { item: string; problem: FocusProblem }[] = [];
  for (const item of splitFocus(line)) {
    if (items.some((x) => x.toLowerCase() === item.toLowerCase())) continue;
    const p = focusProblem(item, items);
    if (p === 'full') continue;
    if (p) bad.push({ item, problem: p });
    else items.push(item);
  }
  return { focus: joinFocus(items), items, bad };
}

/**
 * The first focus Orbit offers a student who never set one: what they told Orbit in setup, most telling first (the
 * kind of work, then roles, then places, then companies and the school), within the limits. Nothing that fails the
 * checks above, nothing twice.
 */
export function focusFromProfile(p: {
  roles?: readonly string[];
  functions?: readonly string[];
  industries?: readonly string[];
  locations?: readonly string[];
  companies?: readonly string[];
  city?: string;
  school?: string;
  majors?: readonly string[];
}): string[] {
  const out: string[] = [];
  const add = (v: string | undefined) => {
    const t = (v ?? '').replace(/\s+/g, ' ').trim();
    // a comma inside one entry would split it in two when it is read back: "New York, NY" is kept as "New York"
    const one = t.split(',')[0]!.trim();
    if (!one || out.some((x) => x.toLowerCase() === one.toLowerCase())) return;
    if (!focusProblem(one, out)) out.push(one);
  };
  // the most telling few of each kind, so one long list does not crowd the others out
  for (const r of (p.roles ?? []).slice(0, 2)) add(r);
  for (const f of (p.functions ?? []).slice(0, 1)) add(f);
  for (const i of (p.industries ?? []).slice(0, 1)) add(i);
  if (!(p.roles?.length || p.functions?.length || p.industries?.length))
    for (const m of (p.majors ?? []).slice(0, 1)) add(m);
  for (const l of (p.locations ?? []).slice(0, 1)) add(l);
  if (!p.locations?.length) add(p.city);
  for (const c of (p.companies ?? []).slice(0, 2)) add(c);
  // the school last, when there is room: alumni posts are often the warmest
  add(p.school);
  return out.slice(0, 5);
}
