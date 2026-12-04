/**
 * Text cut to a length without cutting a character in half. `slice` counts UTF-16 units, so an emoji (two units, or
 * ten for a family) could end the text as a broken glyph; this counts what a reader sees as one character where the
 * browser can tell (Intl.Segmenter), and code points where it cannot.
 */
export function characters(text: string): string[] {
  const Segmenter = (
    Intl as unknown as {
      Segmenter?: new (
        locale?: string,
        opts?: { granularity: 'grapheme' },
      ) => { segment: (s: string) => Iterable<{ segment: string }> };
    }
  ).Segmenter;
  if (Segmenter) {
    const out: string[] = [];
    for (const s of new Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) out.push(s.segment);
    return out;
  }
  return [...text];
}

/** `text` cut to at most `max` characters, with an ellipsis when something was left off (the dots count). */
export function clip(text: string, max: number): string {
  const chars = characters(text);
  if (chars.length <= max) return text;
  return `${chars
    .slice(0, Math.max(0, max - 1))
    .join('')
    .trimEnd()}…`;
}

/**
 * `text` cut at the last whole word that fits in `max` characters, with an ellipsis, so a sentence never ends in half a
 * word. Text with no space to cut at (one long word, a link) is cut as `clip` does.
 */
export function clipWords(text: string, max: number): string {
  const chars = characters(text);
  if (chars.length <= max) return text;
  const kept = chars.slice(0, Math.max(0, max - 1));
  // the cut fell between words when a space is on either side of it
  const between = /\s/.test(chars[kept.length] ?? '') || /\s/.test(kept.at(-1) ?? '');
  const head = kept.join('').trimEnd();
  const words = between ? head : head.replace(/\s+\S*$/, '');
  return `${(words || head).replace(/[\s,;:.]+$/, '')}…`;
}
