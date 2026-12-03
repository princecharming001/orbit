/**
 * The Length choice in Settings, Writing style (audit PL-38): Shorter, Standard or Longer changes the drafts Orbit writes,
 * so the example in Settings is a true preview. It only applies once the student has set their style by hand
 * (`card.custom`); a card learned from their mail keeps the drafts as they were.
 *
 * - Shorter drops the soft courtesy lines ("Completely understand if the next few weeks are busy.", "A few lines here would
 *   be just as helpful.") and trims a soft clause off the end of a sentence. The ask and what the message says stay.
 * - Longer adds one warm line before the sign-off, as long as the message stays inside its kind's word limit.
 */
import type { MessageKind, StyleCard } from '../types';

export type StyleLengthChoice = 'shorter' | 'standard' | 'longer';

/** Which of the three lengths a card reads as: under 70 words is Shorter, over 115 is Longer. */
export function lengthOfCard(card: Pick<StyleCard, 'avgMessageWords'>): StyleLengthChoice {
  if (card.avgMessageWords < 70) return 'shorter';
  if (card.avgMessageWords > 115) return 'longer';
  return 'standard';
}

/** Courtesy sentences that can go without the message losing anything (the template's own closing lines). */
const SOFT_SENTENCE = [
  /^(?:i )?(?:completely|totally|fully) understand\b/i,
  /^no (?:pressure|worries|rush)\b/i,
  /^a few lines here\b/i,
  /^whatever time suits you\b/i,
  /^happy to work around your (?:calendar|schedule)\b/i,
  /^if (?:neither|none of (?:these|those)|that (?:doesn't|does not)|those (?:don't|do not))\b/i,
  /^(?:i know|i realize|i understand) (?:you're|you are) (?:busy|swamped)\b/i,
];
/** ", and completely understand if now isn't a good time" at the end of a sentence. */
const SOFT_CLAUSE = /,? and (?:i )?(?:completely |totally )?understand if [^.!?\n]*(?=[.!?])/i;

const GREETING = /^(?:hi|hey|hello|dear|good (?:morning|afternoon|evening))\b/i;
const SIGNOFF =
  /^(?:best|thanks|thank you|cheers|regards|warmly|all the best|talk soon|sincerely|take care|thanks so much|many thanks|best regards|kind regards|warm regards|thanks again|appreciate it)[,!.]?$/i;

/** The kinds the Settings example shows: a first message, a follow-up, a reply that sets up a time. */
const SHAPED: MessageKind[] = ['outreach', 'first_touch', 'warm_first_touch', 'bump', 'schedule', 'reply'];

/** The line Longer adds, per kind. */
const FIRST = 'I know your time is limited, so a short call or a few lines by email would both mean a lot.';
const THANKS = 'I really appreciate you making the time.';
const EXTRA: Partial<Record<MessageKind, string>> = {
  outreach: FIRST,
  first_touch: FIRST,
  warm_first_touch: FIRST,
  bump: 'I know your inbox is full, so a few lines by email would be just as good.',
  schedule: THANKS,
  reply: THANKS,
};

/** Words in the body without its greeting and sign-off. */
function contentWords(body: string): number {
  const lines = body.split('\n').map((l) => l.trim());
  const end = lines.findIndex((l) => SIGNOFF.test(l));
  const kept = (end > 0 ? lines.slice(0, end) : lines).join(' ');
  const words = kept.split(/\s+/).filter(Boolean);
  return GREETING.test(words[0] ?? '') ? Math.max(0, words.length - 2) : words.length;
}

function shorten(body: string): string {
  return body
    .split('\n')
    .map((line) => {
      if (!line.trim() || (GREETING.test(line.trim()) && line.trim().length < 24)) return line;
      const sentences = line.split(/(?<=[.!?])\s+/);
      const kept = sentences.filter((s) => !SOFT_SENTENCE.some((re) => re.test(s.trim())));
      // a line that is nothing else keeps what it says
      const text = (kept.length ? kept : sentences).join(' ');
      return text.replace(SOFT_CLAUSE, '');
    })
    .join('\n');
}

function lengthen(body: string, kind: MessageKind, maxWords: number, avoid: string[]): string {
  const extra = EXTRA[kind];
  if (!extra || /few lines/i.test(body)) return body;
  if (contentWords(body) + extra.split(/\s+/).length > maxWords) return body;
  if (avoid.some((a) => a.trim().length >= 3 && extra.toLowerCase().includes(a.trim().toLowerCase())))
    return body;
  const lines = body.split('\n');
  const end = lines.findIndex((l) => SIGNOFF.test(l.trim()));
  const last = (end > 0 ? end : lines.length) - 1;
  // the last line with words in it, before the sign-off
  let at = last;
  while (at > 0 && !lines[at]!.trim()) at--;
  if (at < 1) return body;
  lines[at] = `${lines[at]!.trimEnd()} ${extra}`;
  return lines.join('\n');
}

/**
 * The body at the length the student chose. A card the student has not set by hand, a Standard length, a kind the
 * example does not cover and a LinkedIn note (which has its own 300-character limit) come back as they were.
 */
export function shapeLength(
  body: string,
  card: Pick<StyleCard, 'avgMessageWords' | 'custom' | 'avoid'>,
  kind: MessageKind,
  maxWords: number,
): string {
  if (!card.custom || !SHAPED.includes(kind)) return body;
  const choice = lengthOfCard(card);
  if (choice === 'shorter') return shorten(body);
  if (choice === 'longer') return lengthen(body, kind, maxWords, card.avoid ?? []);
  return body;
}
