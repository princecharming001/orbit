/**
 * The words of an intro ask that carry a note the introducer can forward, kept apart from the browser's database so
 * both the app and the store's own upgrade can use them. The note is about the student and spoken to the person it
 * is forwarded to ("Hi Sree, Anish is a junior at Berkeley ... would love 15 minutes to hear about your path"), and
 * it sits inside the ask itself, so the one message the student reads and edits is exactly what goes out.
 */

/**
 * The note inside the ask itself. The ask's pointer to a note "below" becomes the lead-in, with the note quoted under
 * it; an ask without that line gets the note as its own paragraph before the sign-off.
 */
export function withNoteInline(body: string, note: string): string {
  const quoted = `"${note.trim().replace(/^"|"$/g, '')}"`;
  const pointer = /(t)here's a short note below (?:that )?you could forward\./i;
  const m = body.match(pointer);
  if (m) {
    const lead =
      m[1] === 't' ? "here's a short note you could forward:" : "Here's a short note you could forward:";
    return body.replace(pointer, `${lead}\n\n${quoted}`);
  }
  const parts = body.trimEnd().split(/\n{2,}/);
  if (parts.length >= 3) {
    const sign = parts.pop()!;
    return [...parts, `Here's a short note you could forward:\n\n${quoted}`, sign].join('\n\n');
  }
  return `${body.trimEnd()}\n\nHere's a short note you could forward:\n\n${quoted}`;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * An older note that talks about its reader in the third person ("Anish would love 15 minutes with Sree to hear about
 * Sree's work"), said to the reader instead ("Hi Sree, Anish would love 15 minutes to hear about your work"). A note
 * already said to its reader, or one that never names them, comes back as it was.
 */
export function noteToReader(note: string): string {
  const text = note.trim();
  if (/^(hi|hello|hey)\b/i.test(text)) return text;
  const m = text.match(/\b(?:with|from) ([A-Z][\w'’-]*) to (?:hear|learn|talk)/);
  const name = m?.[1];
  if (!name) return text;
  const n = escapeRe(name);
  const said = text
    .replace(new RegExp(`\\s+(?:with|from) ${n}(?= to (?:hear|learn|talk))`, 'g'), '')
    .replace(new RegExp(`${n}['’]s`, 'g'), 'your')
    .replace(new RegExp(`\\b${n}\\b`, 'g'), 'you');
  return `Hi ${name}, ${said}`;
}
