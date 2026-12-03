/**
 * The start of a message for a preview: cut at a word, with the ellipsis only when something is cut and never after
 * a full stop. A box that clamps its lines puts its own ellipsis after whatever the last visible character is, so a
 * sentence that ended right there read "got buried...."; the text is cut here first so the box has nothing to clamp.
 */
export function previewText(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  // a whole word: the cut already lands between two words, or back to the last space (unless that would lose most
  // of what fits)
  const lastSpace = cut.search(/\s\S*$/);
  const head = /\s/.test(t[max]!) || lastSpace <= max * 0.6 ? cut : cut.slice(0, lastSpace);
  return `${head.replace(/[\s.,;:!?…-]+$/u, '')}…`;
}
