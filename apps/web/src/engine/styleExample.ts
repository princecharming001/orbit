/**
 * The Writing style page's example messages, and every change made there, one step each. A change is one thing: the
 * message on the screen written again, the settings and the note every later draft follows, and the step Undo takes
 * back. They are saved together once the whole answer is in, so a change that is stopped leaves nothing behind.
 */
import type { CoachSample, CoachType, StyleCard, StyleChange, User } from '@orbit/core';
import { COACH_SAMPLE_RECIPIENT, coachTypeInfo, fitConnectionNote } from '@orbit/core';
import { fitSample } from '../components/settings/exampleFit';
import { db } from '../db/schema';
import { claudeReachable, LlmError, llmStyleRewrite, toLlmError } from '../integrations/anthropic';
import { asNote, changesFromLlm, interpretFeedback } from './coachTuning';
import { currentStyleCard, tuneStyle, undoStyleTunings } from './style';
import { isFreeStudent } from './tier';

export interface ExampleText {
  subject?: string;
  body: string;
}
/** An example Orbit wrote, and the style it was written in: it is shown only while the style is still that. */
interface Example extends ExampleText {
  style: string;
}
type Examples = Partial<Record<CoachType, Example>>;

export interface StyleStep {
  said: string;
  type: CoachType;
  changes: StyleChange[];
  /** the logged changes this step made (new ones each time it is done again) */
  ids: string[];
  before: Examples;
  after: Examples;
  /** the style on each side of it, so an example written in one is still known after Undo and Redo */
  styles: [before: string, after: string];
}
export interface StyleBook {
  examples: Examples;
  steps: StyleStep[];
  /** how many of the steps are in force: the ones after it can be done again */
  at: number;
  /** goes up with every save, so the page knows when it is looking at the newest */
  rev: number;
}

const STEPS_MAX = 30;
/** longer than this and the answer is not coming */
const WAIT_MS = 45_000;
export const ASK_MAX = 500;
export const styleBookKey = (userId: string) => `styleExamples:${userId}`;

export async function styleBook(userId: string): Promise<StyleBook> {
  const v = (await db.kv.get(styleBookKey(userId)))?.value as StyleBook | undefined;
  return v && Array.isArray(v.steps) ? v : { examples: {}, steps: [], at: 0, rev: 0 };
}

/** What of a card an example shows: two cards alike here are the same style. */
export const styleKey = (c: StyleCard): string =>
  JSON.stringify([
    c.greetingPatterns[0],
    c.signoffs[0],
    c.formality,
    c.avgMessageWords,
    c.contractions,
    c.exclamationsPerMessage,
    c.emoji,
    c.avoid,
    (c.notes ?? '').trim(),
  ]);

/** The student gave notes of their own: the line a fresh card starts with ("Warm preset.") is not one. */
export const hasNotes = (c: StyleCard): boolean =>
  (c.notes ?? '').split('\n').some((l) => l.trim() && !/^\w+ preset\.$/.test(l.trim()));

/** The example Orbit wrote for this kind in the style as it is now. */
export function exampleOf(book: StyleBook, type: CoachType, card: StyleCard): ExampleText | undefined {
  const e = book.examples[type];
  return e && e.style === styleKey(card) ? { subject: e.subject, body: e.body } : undefined;
}

/** Claude can write the example here, without sending a student on the free tier to the pay page. */
export const canWriteExample = () => !isFreeStudent() && claudeReachable('drafts', 'style');

/** What Claude wrote, kept to the channel it is for. */
function tidy(type: CoachType, subject: string | null, body: string): ExampleText {
  const plain = (s: string) => s.replace(/\s*[—–]\s*/g, ', ').trim();
  const text = plain(body).replace(/\n{3,}/g, '\n\n');
  const fitted =
    type === 'linkedin_note'
      ? fitConnectionNote(text)
      : fitSample(
          { type, body: text, words: 0, chars: text.length } satisfies CoachSample,
          coachTypeInfo(type),
        ).body;
  return {
    subject: type === 'cold_email' && subject?.trim() ? plain(subject) : undefined,
    body: fitted.trim(),
  };
}

const about = `${COACH_SAMPLE_RECIPIENT.name}, ${COACH_SAMPLE_RECIPIENT.title} at ${COACH_SAMPLE_RECIPIENT.org}. She wrote a post about how Notion rebuilt onboarding for new teams.`;

interface WriteOpts {
  signal?: AbortSignal;
  onText?: (t: Partial<ExampleText>) => void;
  quiet?: boolean;
}

/** The call, given up after a while: a stop is a stop, and a long silence is said as one. */
async function rewrite(
  type: CoachType,
  message: ExampleText,
  card: StyleCard,
  ask: string | undefined,
  opts: WriteOpts,
) {
  const info = coachTypeInfo(type);
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), WAIT_MS);
  const stop = () => late.abort();
  opts.signal?.addEventListener('abort', stop);
  if (opts.signal?.aborted) stop();
  try {
    const r = await llmStyleRewrite(
      {
        ask,
        message,
        kind: info.label,
        maxWords: info.maxWords,
        maxChars: info.maxChars,
        about,
        card: {
          greetingPatterns: card.greetingPatterns,
          signoffs: card.signoffs,
          formality: card.formality,
          avgMessageWords: card.avgMessageWords,
          contractions: card.contractions,
          exclamationsPerMessage: card.exclamationsPerMessage,
          emoji: card.emoji,
          avoid: card.avoid,
          notes: card.notes,
        },
      },
      {
        signal: late.signal,
        quiet: opts.quiet,
        onText: opts.onText
          ? (t) => !late.signal.aborted && opts.onText!({ subject: t.subject, body: t.body })
          : undefined,
      },
    );
    return r?.body.trim() ? r : undefined;
  } catch (e) {
    if (late.signal.aborted && !opts.signal?.aborted)
      throw new LlmError('network', 'That took too long. Try again.');
    throw e;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', stop);
  }
}

export type ChangeResult =
  | { ok: true; rev: number; card: StyleCard; text?: ExampleText }
  /** `stopped`: the student's Stop; `same`: nothing in it to change; `failed`: with words for the student */
  | { ok: false; why: 'stopped' | 'same' }
  | { ok: false; why: 'failed'; message: string };

/**
 * One change: what they typed, or a suggestion they pressed (`fixed`: the settings it stands for). Claude writes the
 * message again and says what to keep; where Claude cannot be reached the rules read what they can and the rest is
 * kept as a note.
 */
export async function changeStyle(
  user: Pick<User, 'id' | 'firstName'>,
  input: { said: string; type: CoachType; message: ExampleText; fixed?: StyleChange[] },
  opts: WriteOpts = {},
): Promise<ChangeResult> {
  const { type, message, fixed } = input;
  const said = input.said.trim().slice(0, ASK_MAX);
  if (!said) return { ok: false, why: 'same' };
  const card = await currentStyleCard(user);
  const byRules = (): StyleChange[] => {
    if (fixed) return fixed;
    const r = interpretFeedback(said, card);
    return [
      ...r.changes,
      ...(r.unmatched.length ? [{ kind: 'note' as const, text: asNote(r.unmatched.join('. ')) }] : []),
    ];
  };
  if (!canWriteExample()) return commit(user, { said, type, changes: byRules(), by: 'you' });
  let r: Awaited<ReturnType<typeof rewrite>>;
  try {
    r = await rewrite(type, message, card, said, opts);
  } catch (e) {
    if (opts.signal?.aborted) return { ok: false, why: 'stopped' };
    return { ok: false, why: 'failed', message: toLlmError(e).message };
  }
  if (opts.signal?.aborted) return { ok: false, why: 'stopped' };
  if (!r) return { ok: false, why: 'failed', message: 'Orbit could not rewrite that. Try again.' };
  const text = tidy(type, r.subject, r.body);
  const read = changesFromLlm(r.reading);
  const changes: StyleChange[] = [
    ...r.dropNotes.map((t) => ({ kind: 'drop_note' as const, text: t })),
    // a suggestion stands for settings of its own; the note is what the real drafts always read
    ...(fixed ? [...fixed, ...read.filter((c) => c.kind === 'note')] : read),
  ];
  const moved = text.body !== message.body.trim() || (text.subject ?? '') !== (message.subject ?? '');
  if (!moved && !read.length) return { ok: false, why: 'same' };
  return commit(user, { said, type, changes, by: 'claude', text });
}

/** The settings, the note, the example and the step, all or none of them. */
async function commit(
  user: Pick<User, 'id' | 'firstName'>,
  c: { said: string; type: CoachType; changes: StyleChange[]; by: 'you' | 'claude'; text?: ExampleText },
): Promise<ChangeResult> {
  return db.transaction('rw', db.styles, db.settings, db.kv, async () => {
    const book = await styleBook(user.id);
    const was = styleKey(await currentStyleCard(user));
    const { card, entries } = await tuneStyle(user, c.changes, { by: c.by, said: c.said, type: c.type });
    if (!entries.length && !c.text) return { ok: false as const, why: 'same' as const };
    const after: Examples = c.text
      ? { ...book.examples, [c.type]: { ...c.text, style: styleKey(card) } }
      : book.examples;
    const steps = [
      ...book.steps.slice(0, book.at),
      {
        said: c.said,
        type: c.type,
        changes: entries.map((e) => e.change),
        ids: entries.map((e) => e.id),
        before: book.examples,
        after,
        styles: [was, styleKey(card)] as [string, string],
      },
    ].slice(-STEPS_MAX);
    const rev = book.rev + 1;
    await db.kv.put({ key: styleBookKey(user.id), value: { examples: after, steps, at: steps.length, rev } });
    return { ok: true as const, rev, card, text: c.text };
  });
}

/** Examples written in one style, kept for it as it is now: a note put back may sit on another line than before. */
function inStyle(examples: Examples, from: string, card: StyleCard): Examples {
  const to = styleKey(card);
  return Object.fromEntries(
    Object.entries(examples).map(([t, e]) => [t, e.style === from ? { ...e, style: to } : e]),
  );
}

/** The last step taken back: the style and the message as they were before it. */
export async function undoStep(user: Pick<User, 'id' | 'firstName'>): Promise<StyleStep | undefined> {
  return db.transaction('rw', db.styles, db.settings, db.kv, async () => {
    const book = await styleBook(user.id);
    const step = book.steps[book.at - 1];
    if (!step) return undefined;
    await undoStyleTunings(user, step.ids);
    await db.kv.put({
      key: styleBookKey(user.id),
      value: {
        ...book,
        examples: inStyle(step.before, step.styles[0], await currentStyleCard(user)),
        at: book.at - 1,
        rev: book.rev + 1,
      },
    });
    return step;
  });
}

/** The step Undo took back, done again. */
export async function redoStep(user: Pick<User, 'id' | 'firstName'>): Promise<StyleStep | undefined> {
  return db.transaction('rw', db.styles, db.settings, db.kv, async () => {
    const book = await styleBook(user.id);
    const step = book.steps[book.at];
    if (!step) return undefined;
    const { card, entries } = await tuneStyle(user, step.changes, {
      by: 'you',
      said: step.said,
      type: step.type,
    });
    const steps = book.steps.map((s, i) => (i === book.at ? { ...s, ids: entries.map((e) => e.id) } : s));
    await db.kv.put({
      key: styleBookKey(user.id),
      value: {
        examples: inStyle(step.after, step.styles[1], card),
        steps,
        at: book.at + 1,
        rev: book.rev + 1,
      },
    });
    return step;
  });
}

/**
 * The example of a kind written in the style as it is now: a tab opened after a change on another one, or the page
 * opened with notes the plain example cannot show. Nothing but the example is saved, and only if the style is still
 * the one it was written in.
 */
export async function writeExample(
  user: Pick<User, 'id' | 'firstName'>,
  type: CoachType,
  message: ExampleText,
  opts: WriteOpts = {},
): Promise<{ rev: number; text: ExampleText } | undefined> {
  const card = await currentStyleCard(user);
  const r = await rewrite(type, message, card, undefined, { ...opts, quiet: true }).catch(() => undefined);
  if (!r || opts.signal?.aborted) return undefined;
  const text = tidy(type, r.subject, r.body);
  const style = styleKey(card);
  return db.transaction('rw', db.styles, db.settings, db.kv, async () => {
    if (styleKey(await currentStyleCard(user)) !== style) return undefined;
    const book = await styleBook(user.id);
    const rev = book.rev + 1;
    await db.kv.put({
      key: styleBookKey(user.id),
      value: { ...book, examples: { ...book.examples, [type]: { ...text, style } }, rev },
    });
    return { rev, text };
  });
}
