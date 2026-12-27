/**
 * Does a draft fit the two people it is between (plan 53 §4.7)? No model. Three failures send it back to be written
 * once more: a stranger's line to someone the student knows, a familiar line to a stranger, and something waiting that
 * was skipped. A greeting, a sign-off or a claim that something is attached is put right in code. Everything else is
 * one quiet line under the draft. Nothing here ever keeps the student from sending.
 */
import type { RelationshipBrief } from './brief';
import type { OpenItem } from './open';
import type { DraftPlan } from './plan';
import { RARE, type WritingRegister } from './register';

export interface FitResult {
  /** written again once for these, as text for the writer */
  rewrite: string[];
  /** at most one of these is shown */
  notes: string[];
}

const STRANGER =
  /\b(my name is|i came across your|nice to (?:e-?)?meet you|i(?:'|’)?m reaching out because|we haven(?:'|’)?t (?:met|talked)|you don(?:'|’)?t know me|i(?:'|’)?d love to (?:connect|introduce myself)|let me introduce myself|i(?:'|’)?m [A-Z][a-z]+, (?:an?|the) )/i;
const INTRODUCES =
  /\bi(?:'|’)?m (?:an? )?(?:[a-z]+ ){0,3}?(?:freshman|sophomore|junior|senior|student|undergrad(?:uate)?|first[- ]year|second[- ]year|third[- ]year|fourth[- ]year)\b(?: (?:at|from|studying)\b)?/i;
const FAMILIAR =
  /\b(great (?:catching up|talking|speaking|chatting)|(?:good|great|nice) to (?:hear from you|see you|catch up)|as we (?:discussed|talked about)|since we last (?:spoke|talked)|last time we (?:spoke|talked)|following up on our (?:call|chat|conversation)|good seeing you)\b/i;

const STOP = new Set(
  'about after again also been before being both could does doing down each even ever from have here into just know like make more most much need only other over really same should some still such take than that their them then there these they thing this those through time very want were what when where which while will with would your youre yours please thanks thank send share able'.split(
    ' ',
  ),
);
const contentWords = (t: string) =>
  [...new Set(t.toLowerCase().match(/[a-z][a-z'’]{3,}/g) ?? [])]
    .map((w) => w.replace(/['’].*$/, ''))
    .filter((w) => w.length > 3 && !STOP.has(w));
const stem = (w: string) => w.replace(/(?:ing|ed|es|s|ly)$/, '');
const words = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);

/** A word of the item, or a plain answer to its kind, is in the draft. */
export function dealsWith(body: string, item: OpenItem): boolean {
  const said = new Set(contentWords(body).map(stem));
  if (contentWords(item.text).some((w) => said.has(stem(w)))) return true;
  // a figure they named ("$65") is about what they asked, whatever is said about it
  const figures = item.text.match(/\$?\d[\d,.]*\d|\$\d/g) ?? [];
  if (figures.some((f) => f.length < 8 && body.includes(f))) return true;
  switch (item.kind) {
    case 'time':
      return /\b(\d{1,2}(?::\d\d)? ?(?:am|pm)?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|tonight|today|works|free|calendar|week)\b/i.test(
        body,
      );
    case 'offer':
      return /\b(thank|appreciate|would love|that would|yes|please|amazing|great)\b/i.test(body);
    case 'request':
      return /\b(here(?:'|’)?s|here is|attached|sending|send|sent|sorry|link|below|will|yes|yep|yeah|sure|ok(?:ay)?|of course|no problem|np|on it|got (?:you|u)|paid|paying|venmo|zelle|can(?:'|’)?t|won(?:'|’)?t)\b/i.test(
        body,
      );
    case 'promise':
      return /\b(sorry|finally|as promised|here(?:'|’)?s|here is|still|been meaning|haven(?:'|’)?t forgotten|owe)\b/i.test(
        body,
      );
    default:
      return /\b(yes|yeah|yep|no|not yet|nope|sorry|to answer|haven(?:'|’)?t|it(?:'|’)?s|i(?:'|’)?m)\b/i.test(
        body,
      );
  }
}

/**
 * The writer's own account of an item stands in for a matching word, when the message bears it out. Its line in
 * `addresses` ("What to say: the Coursewise line") counts when a telling word of how it was dealt with is in the
 * message; its line in `unanswered` counts when it names the item, since what the inputs do not hold is said under
 * the draft and asking the writer again cannot find it.
 */
function vouchedFor(
  body: string,
  item: OpenItem,
  d: { addressed?: readonly string[]; unanswered?: readonly string[] },
): boolean {
  const asked = new Set(contentWords(item.text).map(stem));
  const names = (line: string) => contentWords(line).some((w) => asked.has(stem(w)));
  if ((d.unanswered ?? []).some(names)) return true;
  const said = new Set(contentWords(body).map(stem));
  return (d.addressed ?? []).some((line) => {
    // "label: how": the label says which item, the rest how it was dealt with
    const cut = line.indexOf(':');
    const how = contentWords(cut >= 0 ? line.slice(cut + 1) : line).map(stem);
    const hits = how.filter((w) => said.has(w));
    return hits.length >= 2 || hits.some((w) => w.length >= 6);
  });
}

const sentences = (t: string) =>
  t
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const short = (s: string) => (s.length > 80 ? `${s.slice(0, 79).trimEnd()}…` : s);

export function fitCheck(
  d: { body: string; addressed?: readonly string[]; unanswered?: readonly string[] },
  c: {
    brief: RelationshipBrief;
    plan: DraftPlan;
    register?: WritingRegister;
    first: string;
    /** the student said what the message says: something left out is theirs to leave out, and is only pointed at */
    told?: boolean;
  },
): FitResult {
  const { brief: b, plan } = c;
  const rewrite: string[] = [];
  const notes: string[] = [];
  const body = d.body;
  const third = plan.kind === 'forwardable_blurb' || plan.kind === 'forward_intro';
  if (!third && b.known) {
    const hit = body.match(STRANGER)?.[0] ?? body.match(INTRODUCES)?.[0];
    if (hit)
      rewrite.push(
        `stranger_line: "${hit}" introduces the user to ${c.first}, who already knows them; take it out and continue the conversation`,
      );
  }
  if (!third && !b.known && b.stage === 'never') {
    const hit = body.match(FAMILIAR)?.[0];
    if (hit) rewrite.push(`familiar_line: "${hit}" says they have talked, and they have not`);
  }
  if (!third)
    for (const item of plan.addresses.slice(0, 3))
      if (dealsWith(body, item) || vouchedFor(body, item, d)) continue;
      else if (c.told)
        notes.push(
          item.kind === 'promise'
            ? `Leaves out what you said you'd do: "${short(item.text)}"`
            : `Does not answer ${c.first}: "${short(item.text)}"`,
        );
      else
        rewrite.push(
          item.kind === 'promise'
            ? `skipped: the user said "${item.text}" and never did; keep it, or say it is still coming`
            : `skipped: ${c.first} is waiting on "${item.text}"; deal with it before anything else`,
        );

  // the quiet notes
  const r = c.register;
  if (r?.words && r.basis !== 'preset') {
    // an answer and an ask in one message may run as long as two messages
    const jobs = plan.addresses.length + (plan.kind === 'reply' || plan.noAsk ? 0 : 1);
    const most = Math.max(12, r.words.p90) * Math.max(1, Math.min(3, jobs));
    if (words(body) > most)
      notes.push(`Longer than you usually write${r.basis === 'person' ? ` to ${c.first}` : ''}`);
  }
  const before = b.conversation
    .filter((m) => m.from === 'student')
    .flatMap((m) => sentences(m.text).map(plain));
  if (sentences(body).some((s) => words(s) >= 6 && before.includes(plain(s))))
    notes.push(`Repeats something you already sent ${c.first}`);
  if (r && r.basis !== 'preset') {
    if (r.emoji === 0 && /\p{Extended_Pictographic}/u.test(body))
      notes.push('It has an emoji, and you do not use them here');
  }
  return { rewrite, notes };
}

const GREETING_LINE =
  /^(?:hi|hey|hello|dear|good (?:morning|afternoon|evening))\b[^.!?\n]{0,40}[,!]?[ \t]*(?:\n+|$)/i;
const GREETING_LEAD = /^(?:hi|hey|hello)\s+[A-Za-z'’-]+,\s+/i;
const SIGNOFF_LINES =
  /\n+\s*(?:best|thanks|thank you|thanks so much|thanks again|cheers|regards|best regards|warmly|talk soon|all the best|sincerely)[,.!]?\s*(?:\n+\s*[-–—]?\s*[A-Za-z][A-Za-z'’ -]{0,30})?\s*$/i;

/**
 * The greeting line and the sign-off a student never uses with someone are taken off, and never added. Only for a habit
 * read from messages to this person, or a chat channel's own.
 */
export function tidyToRegister(
  body: string,
  r: WritingRegister | undefined,
  o: { channel: string; firstName: string },
): string {
  if (!r || r.basis === 'preset') return body;
  if (r.basis !== 'person' && o.channel === 'gmail') return body;
  if (r.move === 'first' && r.basis !== 'person') return body;
  let out = body;
  if (r.greets < RARE) {
    const without = out.replace(GREETING_LINE, '').replace(GREETING_LEAD, '');
    // a message that is only its greeting stays
    if (without.trim()) out = without.trimStart();
  }
  if (r.signs < RARE) {
    let without = out.replace(SIGNOFF_LINES, '');
    const name = o.firstName.trim();
    if (name)
      without = without.replace(
        new RegExp(`\\n+\\s*[-–—]?\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[.!]?\\s*$`, 'i'),
        '',
      );
    if (without.trim()) out = without.trimEnd();
  }
  // a line that began after "Hey Sam," starts with a capital, as a message does
  return out === body ? body : out.replace(/^[a-z]/, (ch) => (r.casing === 'proper' ? ch.toUpperCase() : ch));
}

const word5 = (t: string) => {
  const w = plain(t).split(' ').filter(Boolean);
  return w.slice(0, Math.max(0, w.length - 4)).map((_, i) => w.slice(i, i + 5).join(' '));
};

/** A run of five words or more the note shares with what the person it goes through said: their words are not the student's to pass on. */
export function quotesThem(note: string, theirs: readonly string[]): string | undefined {
  const said = new Set(theirs.flatMap(word5));
  return word5(note).find((run) => said.has(run));
}
