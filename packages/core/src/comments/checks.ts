/**
 * Plan 46: what a drafted comment must be before the student is shown it or Orbit posts it. A comment under a hiring post
 * is short, about that post, in plain words, and claims nothing the student did not say about themselves.
 */
import { placeholderIn } from '../drafts/validate';
import type { CommentAsk } from './types';

export const COMMENT_MIN_WORDS = 8;
export const COMMENT_MAX_WORDS = 70;
/** what the writer is asked for (a short comment reads as a person's); the student may write more up to the limit */
export const COMMENT_TARGET_WORDS = 20;
/** a draft longer than this goes back to the writer once: long comments read as written by a machine */
export const COMMENT_DRAFT_MAX_WORDS = 35;
/** LinkedIn's limit for a comment */
export const COMMENT_MAX_CHARS = 1250;
/**
 * A private message to the post's author. To someone the student is not connected with it goes as the note on a
 * connection request, which LinkedIn caps at 300 characters, so every one is kept within that.
 */
export const COMMENT_DM_MAX_CHARS = 300;

const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F000}-\u{1F2FF}]/u;
const PRAISE =
  /\b(great post|love this|inspiring|insightful|thanks for sharing|thank you for sharing|amazing opportunity|incredible opportunity|fantastic opportunity|exciting opportunity|dream (?:job|company|role)|passionate about|perfect fit|would love the opportunity|i(?:'|’)?d love the opportunity|excited to apply|very interested|highly interested|great initiative|congrats)\b/i;
const FALSE_CLAIM =
  /\b(i (?:have |already |just )?(?:applied|sent (?:you )?(?:my|a)|messaged|dm(?:'|’)?d|dmed|emailed|submitted|reached out)|i was referred|my application|i(?:'|’)?ve applied|i(?:'|’)?ve sent)\b/i;
const PROMISE = /\b(i(?:'|’)?ll|i will|let me)\s+(?:send|dm|message|drop|share|email)\b/i;

/**
 * The phrases and shapes that give a comment away as written by a model (Orbit's own drafts used them over and over).
 * Checked on drafts only, never on what the student types.
 */
const AI_TELLS: [RegExp, string][] = [
  [/\b(?:is|was) the (?:part|bit|piece|detail|one) (?:i(?:'|’)?d|i would|i)\b/i, 'is the part I would'],
  [/\bthe (?:part|bit|detail) that (?:stands out|caught|grabbed|got)\b/i, 'the part that stands out'],
  [/\b(?:caught|grabbed) my (?:eye|attention)\b/i, 'caught my eye'],
  [/\bstands? out\b/i, 'stands out'],
  [/\bpoke at\b/i, 'poke at'],
  [/\bi keep (?:thinking|coming back)\b/i, 'I keep thinking about'],
  [/\b(?:i(?:'|’)?m |i am |so )?curious\b/i, 'curious'],
  [
    /\b(?:fascinating|resonates?|game[- ]?changer|delve|dive into|deep dive|navigat(?:e|ing)|landscape|seamless(?:ly)?|robust|leverag(?:e|ing)|testament|underscores?|nuanced?|intriguing|compelling|pivotal|realm)\b/i,
    'a word models overuse',
  ],
  [/\bthe real (?:question|challenge|test)\b/i, 'the real question'],
  [/\bnot just\b[^.?]*\bbut\b/i, 'not just X but Y'],
  [/\b(?:love|loved|like) how\b/i, 'love how'],
  [/[;:]/, 'a colon or semicolon'],
];

/** The tells of a machine-written comment found in a draft; empty when it reads like a person. */
export function aiTells(text: string): string[] {
  return AI_TELLS.filter(([re]) => re.test(text)).map(([, name]) => name);
}

/** Tidy a draft: one paragraph, plain quotes and dashes, no exclamation marks. */
export function tidyComment(text: string): string {
  return text
    .replace(/^["“”'`]+|["“”'`]+$/g, '')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/!+/g, '.')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
}

export const commentWords = (s: string): number => s.split(/\s+/).filter(Boolean).length;

/**
 * What is wrong with a comment, in plain words, empty when it is fine. `ask` is what the post asks of a reader: a promise
 * to send a DM is only allowed where the post asks for one.
 */
export function commentProblems(text: string, o: { ask?: CommentAsk; maxWords?: number } = {}): string[] {
  const out: string[] = [];
  const t = text.trim();
  const words = commentWords(t);
  if (words < COMMENT_MIN_WORDS) out.push('too short to say anything specific');
  if (words > (o.maxWords ?? COMMENT_MAX_WORDS)) out.push('too long for a comment');
  if (t.length > COMMENT_MAX_CHARS) out.push("over LinkedIn's length limit");
  if (/[—–]/.test(t)) out.push('has a dash');
  if (t.includes('!')) out.push('has an exclamation mark');
  if (EMOJI.test(t)) out.push('has an emoji');
  if (/#\w/.test(t)) out.push('has a hashtag');
  if (/https?:\/\/|www\.|\b\w+\.(?:com|io|co|org|net|ai|edu)\b/i.test(t)) out.push('has a link');
  if (/@\w/.test(t) || /\{\{\d+\}\}/.test(t)) out.push('has a mention');
  if (PRAISE.test(t)) out.push('uses a stock phrase');
  if (/^\s*(interested|i(?:'|’)?m interested|interested\.?)\s*[.!]?\s*$/i.test(t))
    out.push('says nothing but interested');
  if (FALSE_CLAIM.test(t)) out.push('says the student did something they have not done');
  if (PROMISE.test(t) && o.ask !== 'dm' && o.ask !== 'refer')
    out.push('promises a message the post did not ask for');
  return out;
}

/**
 * Years, percentages and GPAs in the comment that neither the post nor the student's own lines contain: a number the
 * writer made up. Empty when every one is accounted for.
 */
export function invented(comment: string, known: string): string[] {
  const k = known.toLowerCase();
  const found =
    comment.match(
      /\b(?:19|20)\d{2}\b|\b\d+(?:\.\d+)?\s?%|\bgpa\s*(?:of\s*)?\d(?:\.\d+)?\b|\b\d+(?:\.\d+)?\s?(?:k|m|years?|months?|projects?|interns?hips?|users|stars)\b/gi,
    ) ?? [];
  return found.filter((f) => !k.includes(f.toLowerCase()));
}

/** Tidy a drafted message: plain quotes and dashes, no exclamation marks, line breaks kept as single ones. */
export function tidyDm(text: string): string {
  return text
    .replace(/^["“”'`]+|["“”'`]+$/g, '')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/!+/g, '.')
    .replace(/\.{2,}/g, '.')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

/** What is wrong with a message to the author, in plain words, empty when it is fine. */
export function dmProblems(text: string): string[] {
  const out: string[] = [];
  const t = text.trim();
  if (commentWords(t) < 6) out.push('too short to say anything');
  if (t.length > COMMENT_DM_MAX_CHARS) out.push('over the 300 characters a connection note allows');
  if (/[—–]/.test(t)) out.push('has a dash');
  if (t.includes('!')) out.push('has an exclamation mark');
  if (EMOJI.test(t)) out.push('has an emoji');
  if (/https?:\/\/|www\./i.test(t)) out.push('has a link');
  if (/\{\{/.test(t) || placeholderIn(t)) out.push('has a blank to fill in');
  if (PRAISE.test(t)) out.push('uses a stock phrase');
  if (FALSE_CLAIM.test(t)) out.push('says the student did something they have not done');
  return out;
}
