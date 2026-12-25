/**
 * What an intro ask may say about the note to forward, and which kind of ask fits (docs/research/intro-asks.md).
 *
 * One rule first: a message that says a note is in it ("here's a short note you could forward", "the blurb is below")
 * carries that note, or does not say so. Whoever wrote the words (the template, the model, the server), `settleIntroAsk`
 * is the last touch: the note goes in where the message points to it, and a pointer with no note to follow is taken
 * out. An offer to send one later ("I can send a short note you could forward") is not a pointer and stays.
 *
 * Then the kind of ask. Asking someone to introduce you asks them to put their name behind you, so the ask is sized to
 * the tie: someone who offered gets the note at once; someone the student knows, who knows the target, gets the ask
 * with the note under it; a thin tie on either side is asked first whether they know the person well enough, with the
 * note offered and not sent; and with nobody named the ask is who they would suggest.
 */

// ---------- the note in the message ----------

/** Something to pass on. */
const NOTE =
  /\b(note|blurb|paragraph|write-?up|few lines|couple of lines|intro|introduction|message|email|draft)\b/i;
/** Passing it on. */
const FORWARD =
  /\b(forward(?:able|ed|ing)?|pass(?:ing)? (?:it |this |that )?(?:along|on)|send(?:ing)? (?:it |this |that )?(?:along|on))\b/i;
/** It is here, in this message. */
const HERE =
  /\b(below|attached|enclosed|included|underneath|follows|following|here(?:'|’)?s|here is|here are|there(?:'|’)?s|there is|i(?:'|’)?ve (?:written|drafted|added|included|attached|put|pasted)|i (?:wrote|drafted|added|included|attached|put|pasted))\b/i;
/** A blurb needs no "forward" beside it to be one. */
const BLURB = /\b(blurb|forwardable)\b/i;
/** A line that lets them say no. */
const OUT =
  /\b(no worries|no pressure|totally fine|completely fine|not a good (?:fit|time)|if not|either way)\b/i;

const paragraphsOf = (body: string) => body.trim().split(/\n{2,}/);
const sentencesOf = (para: string) => para.split(/(?<=[.!?:])\s+/);
const wordsIn = (s: string) => s.match(/[A-Za-z0-9][A-Za-z0-9'’-]*/g)?.length ?? 0;

/** One sentence says a note to forward is in this message. */
function pointsToNote(sentence: string): boolean {
  if (!HERE.test(sentence)) return false;
  return (NOTE.test(sentence) && FORWARD.test(sentence)) || BLURB.test(sentence);
}

/** The message says a note to forward is in it. An offer to send one later is not that. */
export function promisesNote(body: string): boolean {
  return paragraphsOf(body).some((p) => sentencesOf(p).some(pointsToNote));
}

/** Which paragraph is the note, when the message carries one. */
function noteAt(parts: string[]): number {
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i]!.trim();
    // the note as Orbit writes it: quoted, or said to the person it is forwarded to
    if (/^["“]/.test(p) && wordsIn(p) >= 6) return i;
    if (/^(hi|hello|hey|dear)\s+[^\s,]+,/i.test(p) && wordsIn(p) >= 8) return i;
    // anything of substance right under a line that ends by pointing at it
    const before = parts[i - 1]!.trim();
    if (
      before.endsWith(':') &&
      pointsToNote(sentencesOf(before).at(-1) ?? '') &&
      wordsIn(p) >= 8 &&
      !OUT.test(p)
    )
      return i;
  }
  return -1;
}

/** The message carries a note someone could forward. */
export function carriesNote(body: string): boolean {
  if (/\n-{4,}\n/.test(body) && wordsIn(body.split(/\n-{4,}\n/).at(-1) ?? '') >= 6) return true;
  return noteAt(paragraphsOf(body)) >= 0;
}

/** The note a message carries, without its quotes. */
export function noteIn(body: string): string | undefined {
  const parts = paragraphsOf(body);
  const i = noteAt(parts);
  return i < 0 ? undefined : parts[i]!.trim().replace(/^["“]|["”]$/g, '');
}

/** The message without any line that points to a note, for when there is none to follow. */
export function withoutNotePromise(body: string): string {
  if (carriesNote(body)) return body;
  return paragraphsOf(body)
    .map((p) =>
      sentencesOf(p)
        .filter((s) => !pointsToNote(s))
        .join(' ')
        .trim(),
    )
    .filter(Boolean)
    .join('\n\n');
}

/**
 * The note inside the ask itself, once. Where the ask points to a note, the note follows that paragraph, quoted; an
 * ask that says nothing of it gets the note with a lead-in, before the line that lets them say no and the sign-off.
 */
export function withNote(body: string, note: string): string {
  if (carriesNote(body)) return body;
  // one quoted paragraph, whatever lines the note was written in: it is forwarded as a block
  const quoted = `"${note
    .trim()
    .replace(/^["“]|["”]$/g, '')
    .replace(/\s*\n+\s*/g, ' ')}"`;
  // Orbit's own pointer reads better as the lead-in
  const pointer = /(t)here's a short note below (?:that )?you could forward\./i;
  const m = body.match(pointer);
  if (m) {
    const lead =
      m[1] === 't' ? "here's a short note you could forward:" : "Here's a short note you could forward:";
    return body.replace(pointer, `${lead}\n\n${quoted}`);
  }
  const parts = paragraphsOf(body);
  const at = parts.findIndex((p) => sentencesOf(p).some(pointsToNote));
  if (at >= 0) return [...parts.slice(0, at + 1), quoted, ...parts.slice(at + 1)].join('\n\n');
  const lead = `Here's a short note you could forward:\n\n${quoted}`;
  if (parts.length < 3) return `${body.trimEnd()}\n\n${lead}`;
  const sign = parts.pop()!;
  const out = parts.length >= 2 && OUT.test(parts.at(-1)!) ? parts.pop() : undefined;
  return [...parts, lead, ...(out ? [out] : []), sign].join('\n\n');
}

/**
 * The last touch on an intro ask's words, whoever wrote them. With a note: it is in the message, once. Without one:
 * the message does not say there is one.
 */
export function settleIntroAsk(body: string, note?: string): string {
  if (carriesNote(body)) return body;
  if (note?.trim()) return withNote(body, note);
  return promisesNote(body) ? withoutNotePromise(body) : body;
}

// ---------- which kind of ask ----------

/**
 * - `note`: ask, with the note to forward under it. Someone the student knows, who knows the target.
 * - `check`: ask whether they know the person well enough to introduce the two; the note is offered, not sent. A thin
 *   tie to the person asked, or theirs to the target.
 * - `offered`: they offered the intro: thank them and give the note at once.
 * - `suggest`: nobody is named: ask who they would suggest.
 */
export type IntroAskShape = 'note' | 'check' | 'offered' | 'suggest';

/** Below this tie (0 to 1) the student barely knows the person they are asking. */
export const THIN_TIE = 0.4;

export function introAskShape(i: {
  hasTarget: boolean;
  /** they offered this intro earlier */
  offered?: boolean;
  /** how well the student knows the person asked, 0 to 1 */
  tie?: number;
  /** the two have talked: a call, or messages both ways */
  talked?: boolean;
  /** how well the person asked knows the target, when the route says */
  knows?: 'close' | 'know' | 'connected' | 'unclear';
}): IntroAskShape {
  if (!i.hasTarget) return 'suggest';
  if (i.offered) return 'offered';
  if (i.knows === 'connected' || i.knows === 'unclear') return 'check';
  if (!i.talked && typeof i.tie === 'number' && i.tie < THIN_TIE) return 'check';
  return 'note';
}

/** One line for the model: what this kind of ask is and what it may say about a note. */
export function introAskRule(shape: IntroAskShape): string {
  const kept =
    'If the template quotes a note to forward, keep that note whole, word for word, as its own paragraph (it does not count toward the word limit). If the template only points to a note below, keep that one sentence: the note is added right under it.';
  const never =
    'Never say that a note, blurb or anything else is attached, included or below unless the template does.';
  switch (shape) {
    case 'note':
      return `An intro request with a note to forward: one named introduction, the one reason for this person in particular, an easy way to say no. ${kept} ${never}`;
    case 'offered':
      return `They offered this introduction: thank them for the offer and make forwarding take no time. ${kept} ${never}`;
    case 'check':
      return `An intro request to someone who may not know the person well: ask whether they know them well enough to introduce the two, give the one reason for this person, and offer to send a short note they could forward if so. Do not write that note. ${never}`;
    case 'suggest':
      return `Nobody is named: ask who they would suggest talking to, and offer to send a short note they could forward. Do not write that note. ${never}`;
  }
}
