import type { ComposedMessage, GoalKind, MessageKind, PersonFact, StyleCard } from '../types';
import { NICHE_FORM, type Niche, nicheWords } from './niche';
import { LINKEDIN_NOTE_TARGET } from './note';
import { BANNED_SUBJECT_PATTERNS, MAX_WORDS, MIN_WORDS, wordsIn } from './templates';
import { unsupportedDetails, type ValidationIssue, validateDraft } from './validate';

/**
 * Compose v2 checks (plan 16 §7.1, §7.5): the rules every composed message must pass, LLM or template, on top of the
 * v1 validator. Word range by kind and goal, a reading grade of 7 or lower, exactly one ask, a short plain subject,
 * a sourced hook in every first touch, LinkedIn length limits, no names or numbers the inputs do not contain, the
 * banned phrases, and no dashes or exclamation marks unless the student's own voice uses them.
 */

export type ComposeIssueCode =
  | 'words_out_of_range'
  | 'reading_grade'
  | 'no_ask'
  | 'several_asks'
  | 'subject_missing'
  | 'subject_length'
  | 'subject_case'
  | 'subject_banned'
  | 'hook_missing'
  | 'linkedin_too_long'
  | 'connection_note_too_long'
  | 'unknown_detail'
  | 'banned_phrase'
  | 'em_dash'
  | 'exclamation'
  | 'third_person'
  | ValidationIssue['code'];

export interface ComposeIssue {
  code: ComposeIssueCode;
  detail: string;
  blocking: boolean;
}

export interface ComposeContext {
  goal: GoalKind;
  /** the playbook the message follows (plan 30): its word range and reading grade */
  niche?: Niche;
  recipientFirstName: string;
  recipientFullName?: string;
  recipientEmail?: string;
  /** everything the message may draw on (user context, recipient, research, thread, via), as text */
  inputs: string;
  /** links the message may contain (the student's scheduling link) */
  allowedUrls?: string[];
  /** the student's voice: exclamation marks are allowed only when they use them */
  style?: Pick<StyleCard, 'exclamationsPerMessage'>;
  /** a LinkedIn connection request note (≤ 200 characters) rather than a message */
  connectionNote?: boolean;
  facts?: PersonFact[];
  /** the student's own first name, which a forwardable blurb is written about */
  userFirstName?: string;
  /**
   * a message of the same outreach group the student approved (docs/plan/47-outreach-commands.md §0.2): a draft that
   * follows it is never refused for being as long, as dense, or asking as much as it does
   */
  like?: string;
  /**
   * the student asked for changes to this message ("shorter", "add more detail"): the limits on its length, asks and
   * grade widen, so a draft is never refused for doing what they asked
   */
  changed?: boolean;
  /** the student said what the message says: as short and as dense as that is */
  told?: boolean;
  /** false when nothing is known about them to take an opener from; a hook is asked for only when there is one */
  researched?: boolean;
  /**
   * where the two stand (relationship/): a message between people who know each other may be three words, without a name
   * in it, and one that answers what they asked may ask something too
   */
  between?: {
    known: boolean;
    /** things of theirs it has to deal with */
    items: number;
    /** it carries no ask on purpose */
    noAsk?: boolean;
    otherLanguage?: boolean;
    /** the student uses exclamation marks with them */
    exclaims?: boolean;
  };
}

export const READING_GRADE_MAX = 7;
export const LINKEDIN_MESSAGE_MAX = 400;
/** A connection note Orbit writes: the one limit in ./note. */
export const CONNECTION_NOTE_MAX = LINKEDIN_NOTE_TARGET;
export const SUBJECT_MAX_CHARS = 45;

/** Kinds that open a conversation: they need a hook with a source (§7.1). */
export const FIRST_TOUCH_KINDS: ReadonlySet<MessageKind> = new Set([
  'first_touch',
  'warm_first_touch',
  'outreach',
]);
/** Kinds that carry exactly one ask; a re-engage note carries none unless the student asked for one. */
const ONE_ASK_KINDS: ReadonlySet<MessageKind> = new Set([
  'first_touch',
  'warm_first_touch',
  'outreach',
  'intro_request',
  'bump',
  'referral_ask',
  'schedule',
]);

/**
 * Stock phrases with a plain equivalent that never changes the meaning: swapped before validation, so a good draft is
 * not thrown away over "reach out". Anything else on the banned lists still blocks.
 */
const PLAIN_SWAPS: [RegExp, string][] = [
  [/\breaching out\b/gi, 'writing'],
  [/\breached out\b/gi, 'wrote'],
  [/\breach out\b/gi, 'write'],
];

export function plainPhrases(text: string): string {
  let out = text;
  for (const [re, plain] of PLAIN_SWAPS)
    out = out.replace(re, (m) =>
      m[0] === m[0]!.toUpperCase() ? plain[0]!.toUpperCase() + plain.slice(1) : plain,
    );
  return out;
}

/** What a draft may be when it follows a message the student approved: about its length, its asks, its grade. */
export function sampleLimits(sample: string): {
  words: [number, number];
  chars: number;
  asks: number;
  grade: number;
  exclamations: number;
} {
  const n = wordsIn(sample);
  return {
    words: [Math.floor(n * 0.7), Math.ceil(n * 1.3)],
    chars: Math.ceil(sample.length * 1.2),
    asks: asksIn(sample).length,
    grade: Math.ceil(fleschKincaidGrade(sample)),
    exclamations: (sample.match(/!/g) ?? []).length,
  };
}

/** The outer bounds of a message the student asked to change: whatever they asked for, never under or over these. */
const CHANGED_WORDS: [number, number] = [8, 300];
const CHANGED_CHARS = 1500;

/** The longest a LinkedIn message (not a connection note) may be: the approved sample and asked changes raise it. */
export function linkedinMax(o: Pick<ComposeContext, 'like' | 'changed'>): number {
  const max = Math.max(LINKEDIN_MESSAGE_MAX, o.like?.trim() ? sampleLimits(o.like).chars : 0);
  return o.changed ? Math.max(max, Math.min(CHANGED_CHARS, max * 2)) : max;
}

/** Niches whose subject names an area or a role as well as the student, so it gets eight words and 60 characters. */
const LONG_SUBJECT_NICHES: ReadonlySet<Niche> = new Set([
  'research_position',
  'research_collaboration',
  'startup_job',
  // a subject that names the program or the role in full ("Software engineering internship, summer 2027")
  'recruiter',
  'medicine',
  'law',
]);

/** The most words and characters a subject may have: one that names an area, a role or a program runs longer. */
export function subjectLimits(niche?: Niche): [words: number, chars: number] {
  return niche && LONG_SUBJECT_NICHES.has(niche) ? [8, 60] : [6, SUBJECT_MAX_CHARS];
}

/** Flattery and filler §7.5 adds to the v1 list. */
export const COMPOSE_BANNED_PHRASES = [
  'amazing',
  'incredible',
  'inspiring',
  'i hope this finds you well',
  'hope this finds you well',
  'quick question',
];

/** Body word range by kind and goal (§7.1): first touches 50–110 (sales 40–90), bumps 15–50. */
export function wordRange(kind: MessageKind, goal: GoalKind, niche?: Niche): [number, number] {
  if (FIRST_TOUCH_KINDS.has(kind)) return niche ? nicheWords(niche) : goal === 'sales' ? [40, 90] : [50, 110];
  // a niche follow-up points back to the first note, keeps who the student is and adds one new line
  if (kind === 'bump') return niche ? [20, 75] : [15, 50];
  return [MIN_WORDS[kind], MAX_WORDS[kind]];
}

/**
 * Syllables in an English word, by vowel groups with the usual corrections: a silent final e ("make"), -es/-ed that
 * add no syllable ("likes", "asked"), a final -le that keeps its e ("table"), and y as a vowel inside a word.
 * Good to about one syllable on common words, which is what a grade estimate needs.
 */
export function syllables(word: string): number {
  let w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 0;
  if (w.length <= 3) return 1;
  w = w.replace(/(?:[^laeiouy]es|[^laeiouy]ed|[^laeiouy]e)$/, (m) => m[0]!).replace(/^y/, '');
  return Math.max(1, w.match(/[aeiouy]+/g)?.length ?? 0);
}

/** The body without its greeting line and sign-off, as words and sentences. */
function prose(body: string): { words: string[]; sentences: string[] } {
  const lines = body
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .filter(
      (l, i, all) =>
        !(i === 0 && /^(hi|hey|hello|dear)\b[^.!?]{0,40}[,!]?$/i.test(l)) &&
        !(
          i >= all.length - 2 &&
          /^(best|thanks|thank you|cheers|regards|warmly|all the best|talk soon|sincerely|take care|[A-Z][a-z]+)[,!.]?$/.test(
            l,
          )
        ),
    );
  const text = lines.join(' ');
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => /[A-Za-z]/.test(s));
  const words = text.match(/[A-Za-z][A-Za-z'’-]*/g) ?? [];
  return { words, sentences };
}

/** Flesch–Kincaid grade level: 0.39 · words/sentence + 11.8 · syllables/word − 15.59. */
export function fleschKincaidGrade(body: string): number {
  const { words, sentences } = prose(body);
  if (!words.length || !sentences.length) return 0;
  const syl = words.reduce((s, w) => s + syllables(w), 0);
  return 0.39 * (words.length / sentences.length) + 11.8 * (syl / words.length) - 15.59;
}

const ASK_PHRASE =
  /\b(would you|could you|could we|can we|can you|are you open|open to|worth a (quick )?look|happy to (chat|talk|hop)|let me know if|would it be|do you have|are you up for|might you|would love (it )?if you)\b/i;

/** Sentences that ask the reader for something: questions, and requests phrased as statements. */
export function asksIn(body: string): string[] {
  return prose(body).sentences.filter((s) => s.endsWith('?') || ASK_PHRASE.test(s));
}

/** A subject as sent: Gmail threads a follow-up on its own, so a "Re:" or "Fwd:" the model adds is dropped. */
export function cleanSubject(subject: string): string {
  return subject.replace(/^\s*((re|fwd?)\s*:\s*)+/i, '').trim();
}

/** How far over the niche's reading grade a draft may go before it is refused: a little over is a warning. */
const READING_GRADE_SLACK = 1;

function wordHit(lower: string, phrase: string): boolean {
  return new RegExp(`(^|[^a-z])${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`).test(lower);
}

/**
 * Validate a composed message (§7.1, §7.5). Calls the v1 `validateDraft` for what it already covers (placeholders,
 * unknown links and addresses, the recipient's name, the v1 banned phrases, prompt injection) and adds the v2 rules.
 * Word counts exclude the greeting and sign-off.
 */
export function validateComposed(
  msg: Pick<ComposedMessage, 'kind' | 'channel' | 'subject' | 'body' | 'hooks'> &
    Partial<Pick<ComposedMessage, 'ask'>>,
  ctx: ComposeContext,
): { ok: boolean; issues: ComposeIssue[]; words: number; grade: number } {
  const issues: ComposeIssue[] = [];
  const block = (code: ComposeIssueCode, detail: string) => issues.push({ code, detail, blocking: true });
  const body = msg.body;
  const lower = body.toLowerCase();
  const words = wordsIn(body);
  const grade = Math.round(fleschKincaidGrade(body) * 10) / 10;
  // a connection note keeps its own limit, whatever the sample was
  const like = ctx.like?.trim() && !ctx.connectionNote ? sampleLimits(ctx.like) : undefined;
  const changed = !!ctx.changed && !ctx.connectionNote;

  // v1 checks that still apply; length, hooks and the ask's length are judged by the v2 rules below
  const v1 = validateDraft(
    {
      body,
      subject: msg.subject ?? undefined,
      claims: msg.hooks.map((h) => ({ text: h.text, kind: 'about_person' as const })),
    },
    {
      kind: msg.kind,
      facts: ctx.facts ?? [],
      allowedUrls: ctx.allowedUrls ?? [],
      recipientEmail: ctx.recipientEmail,
      recipientFirstName: msg.kind === 'forwardable_blurb' ? '' : ctx.recipientFirstName,
      recipientFullName: ctx.recipientFullName,
      channel: msg.channel,
    },
  );
  const v1Skip = new Set([
    'too_long',
    'too_short',
    'no_specific_line',
    'ask_without_number',
    'exclamations',
    'em_dash',
  ]);
  const between = ctx.between;
  // a message between people who know each other often has no name in it, and one typed in lower-case has it in
  // lower-case
  if (
    between?.known ||
    (ctx.recipientFirstName && lower.includes(ctx.recipientFirstName.trim().toLowerCase())) ||
    // all that is known is an address ("crameshk"): not a name to greet someone by
    (ctx.recipientEmail &&
      ctx.recipientFirstName.trim().toLowerCase() === ctx.recipientEmail.split('@')[0]!.toLowerCase())
  )
    v1Skip.add('missing_name');
  for (const i of v1) if (!v1Skip.has(i.code)) issues.push(i);

  if (msg.channel === 'linkedin') {
    const max = ctx.connectionNote ? CONNECTION_NOTE_MAX : linkedinMax(ctx);
    if (body.length > max)
      block(
        ctx.connectionNote ? 'connection_note_too_long' : 'linkedin_too_long',
        `${body.length} characters, at most ${max}`,
      );
    if (
      FIRST_TOUCH_KINDS.has(msg.kind) &&
      !between?.known &&
      !ctx.told &&
      words < Math.min(changed ? CHANGED_WORDS[0] : 12, like?.words[0] ?? 12)
    )
      block('words_out_of_range', `${words} words`);
  } else {
    const range = wordRange(msg.kind, ctx.goal, ctx.niche);
    let min = Math.min(range[0], like?.words[0] ?? range[0]);
    let max = Math.max(range[1], like?.words[1] ?? range[1]);
    if (changed) {
      min = Math.min(min, CHANGED_WORDS[0]);
      max = Math.max(max, Math.min(CHANGED_WORDS[1], max * 2));
    }
    if (between?.known || ctx.told) min = Math.min(min, 1);
    if (between?.items) max += 40 * Math.min(3, between.items);
    if (words < min || words > max) block('words_out_of_range', `${words} words, want ${min}–${max}`);
  }
  const gradeMax =
    Math.max(ctx.niche ? NICHE_FORM[ctx.niche].gradeMax : READING_GRADE_MAX, like?.grade ?? 0) +
    (changed ? 3 : 0);
  // the grade is an English one, and a two-line message to a friend is too short for it to mean anything
  const graded = !between?.known && !between?.otherLanguage;
  if (graded && !ctx.told && grade > gradeMax + READING_GRADE_SLACK)
    block('reading_grade', `grade ${grade}, want ${gradeMax} or lower`);
  else if (graded && grade > gradeMax)
    issues.push({
      code: 'reading_grade',
      detail: `grade ${grade}, want ${gradeMax} or lower`,
      blocking: false,
    });

  const asks = asksIn(body);
  // answering them can take a question of its own ("does 4 work instead?") beside the one the message is for
  const extra = between ? Math.min(2, between.items) + (between.known ? 1 : 0) : 0;
  const wantsNone = msg.kind === 'reengage' && (msg.ask?.kind ?? 'none') === 'none';
  if (wantsNone) {
    if (asks.length > extra) block('several_asks', `a re-engage note asks nothing: ${asks[0]}`);
  } else if (ONE_ASK_KINDS.has(msg.kind) || msg.kind === 'reengage') {
    // someone known may be asked without a question ("lmk if you'd be down"), and some messages ask for nothing
    if (!asks.length && like?.asks !== 0 && !ctx.changed && !between?.known && !between?.noAsk)
      block('no_ask', 'no ask');
    else if (asks.length > Math.max(1, like?.asks ?? 1) + (changed ? 1 : 0) + extra)
      block('several_asks', `${asks.length} asks: ${asks.join(' | ')}`);
  } else if (asks.length > 1 + extra) block('several_asks', `${asks.length} asks: ${asks.join(' | ')}`);

  if (msg.channel === 'gmail') {
    const subject = cleanSubject(msg.subject ?? '');
    if (!subject) {
      if (FIRST_TOUCH_KINDS.has(msg.kind) || msg.kind === 'intro_request')
        block('subject_missing', 'no subject');
    } else {
      const n = subject.split(/\s+/).length;
      // a lab or a startup subject names the area or the role and the student ("Undergraduate interested in sleep
      // research"), so it may run a little longer than a coffee chat's
      const [maxWords, maxChars] = subjectLimits(ctx.niche);
      if (n < 2 || n > maxWords || subject.length > maxChars)
        block(
          'subject_length',
          `${n} words, ${subject.length} characters (2–${maxWords} words, ≤ ${maxChars})`,
        );
      // lower-case except names: a capitalised word after the first must be a name from the inputs
      const caps = subject
        .split(/\s+/)
        .slice(1)
        .filter((w) => {
          if (!/^[A-Z]/.test(w)) return false;
          // "M&A," is the name "M&A": the punctuation around a word is not part of it, what is inside it is
          const name = w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          return !new RegExp(`(^|[^A-Za-z0-9])${name}([^A-Za-z0-9]|$)`).test(ctx.inputs);
        });
      if (caps.length) block('subject_case', `capitalised: ${caps.join(', ')}`);
      if (
        BANNED_SUBJECT_PATTERNS.some((re) => re.test(subject)) ||
        COMPOSE_BANNED_PHRASES.some((p) => wordHit(subject.toLowerCase(), p)) ||
        /[!?]{2,}|\b(urgent|re:|fwd:)/i.test(subject)
      )
        block('subject_banned', subject);
    }
  }

  if (
    FIRST_TOUCH_KINDS.has(msg.kind) &&
    !between?.known &&
    // nothing to take one from, or the student said what the message is about
    ctx.researched !== false &&
    !ctx.changed &&
    !msg.hooks.some((h) => h.text.trim() && h.sourceId.trim())
  )
    block('hook_missing', 'a first touch needs at least one hook with its source');

  // a language that capitalises its nouns would read as a page of names
  for (const u of between?.otherLanguage
    ? []
    : unsupportedDetails(`${msg.subject ?? ''}\n${body}`, ctx.inputs))
    block('unknown_detail', `${u} is not in the inputs`);

  for (const p of COMPOSE_BANNED_PHRASES) if (wordHit(lower, p)) block('banned_phrase', p);
  if (/[—–]/.test(body)) block('em_dash', 'no dashes; use a comma or a period');
  const bangs = (body.match(/!/g) ?? []).length;
  const allowed = Math.max(
    (ctx.style?.exclamationsPerMessage ?? 0) > 0 || changed || between?.exclaims ? 1 : 0,
    like?.exclamations ?? 0,
  );
  if (bangs > allowed)
    block('exclamation', `${bangs} exclamation marks${allowed ? ', at most one in your voice' : ''}`);

  // a forwardable blurb is about the student, in the third person, so the introducer can pass it on unchanged
  if (msg.kind === 'forwardable_blurb') {
    if (/\b(I|I'm|I've|I'd|my|me)\b/.test(body))
      block('third_person', 'write it about the student, not as them');
    if (ctx.userFirstName && !body.includes(ctx.userFirstName))
      block('third_person', `name ${ctx.userFirstName}`);
  }

  const seen = new Set<string>();
  const deduped = issues.filter((i) => {
    const k = `${i.code}|${i.detail}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { ok: !deduped.some((i) => i.blocking), issues: deduped, words, grade };
}
