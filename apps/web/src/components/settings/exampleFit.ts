/**
 * Writing style, the example message: kept inside its own channel's limit. The draft engine can write a LinkedIn
 * message a little past the 300 characters the page says it must stay under ("317 / 300 characters"), so the example
 * drops its middle sentences until it fits. The greeting, the sign-off, the first sentence and the ask at the end stay.
 */
import { type CoachSample, type CoachTypeInfo, messageContent } from '@orbit/core';

const SENTENCE_END = /(?<=[.!?])\s+(?=["'“(]?[A-Z0-9])/;

/** Words between the greeting and the sign-off, the way the page counts them. */
export const wordsOf = (body: string) => messageContent(body).split(/\s+/).filter(Boolean).length;

interface Unit {
  text: string;
  /** a greeting, a sign-off, the opening sentence or the closing ask: never dropped */
  keep: boolean;
}

/** The message as blocks of sentences, with what must stay marked. */
function blocksOf(body: string): Unit[][] {
  const blocks = body
    .replace(/\r/g, '')
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);
  const greeting = (b: string) =>
    /^(hi|hey|hello|dear|good (morning|afternoon|evening))\b/i.test(b) && b.split(/\s+/).length <= 5;
  const signoff = (b: string) => b.includes('\n') && b.split('\n').length <= 3 && b.split(/\s+/).length <= 8;
  const units: Unit[][] = blocks.map((b, i) => {
    const fixed = (i === 0 && greeting(b)) || (i === blocks.length - 1 && signoff(b));
    return fixed
      ? [{ text: b, keep: true }]
      : b
          .split(SENTENCE_END)
          .map((s) => s.trim())
          .filter(Boolean)
          .map((text) => ({ text, keep: false }));
  });
  // the first and the last sentence of what is written between the greeting and the sign-off carry the point
  const sentences = units.flat().filter((u) => !u.keep);
  if (sentences.length) {
    sentences[0]!.keep = true;
    sentences[sentences.length - 1]!.keep = true;
  }
  return units;
}

const join = (units: Unit[][]) =>
  units
    .filter((b) => b.length)
    .map((b) =>
      b.length === 1 && b[0]!.keep && b[0]!.text.includes('\n') ? b[0]!.text : b.map((u) => u.text).join(' '),
    )
    .join('\n\n');

/** The message with its longest droppable sentences removed until `fits` says it is short enough (or none are left). */
export function trimToFit(body: string, fits: (text: string) => boolean): string {
  if (fits(body)) return body;
  const units = blocksOf(body);
  let text = body;
  for (;;) {
    const droppable = units.flat().filter((u) => !u.keep);
    if (!droppable.length) return text;
    const longest = droppable.reduce((a, b) => (b.text.length > a.text.length ? b : a));
    for (const b of units) {
      const i = b.indexOf(longest);
      if (i >= 0) b.splice(i, 1);
    }
    text = join(units);
    if (fits(text)) return text;
  }
}

/** The example inside its channel's limit (characters for LinkedIn, words for email); unchanged when it already is. */
export function fitSample(
  sample: CoachSample,
  info: Pick<CoachTypeInfo, 'maxChars' | 'maxWords'>,
): CoachSample {
  const fits = (b: string) =>
    (info.maxChars ? b.trim().length <= info.maxChars : true) &&
    (info.maxWords ? wordsOf(b) <= info.maxWords : true);
  if (fits(sample.body)) return sample;
  const body = trimToFit(sample.body, fits);
  return { ...sample, body, words: wordsOf(body), chars: body.trim().length };
}
