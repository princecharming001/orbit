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
