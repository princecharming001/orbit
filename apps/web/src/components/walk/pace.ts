/**
 * How fast the notes come. Each is read before the next one is written, a little quicker than most people read, since
 * a note stays up once it is there: short ones take about a second, the longest under two and a half.
 */
const words = (text: string) => text.split(/\s+/).length;
/** from the start of a note to the start of the next */
export const readFor = (text: string) => Math.max(1000, Math.min(2400, 350 + 165 * words(text)));
/** one word after another, as it is written */
export const WORD_MS = 55;
/** the arrow sets off before the last words, so it gets there as they are read */
export const arrowAfter = (text: string) => Math.round(words(text) * WORD_MS * 0.6);
