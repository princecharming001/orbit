/** The half-typed note of the New note page, kept on this device as it is typed. */
const DRAFT_KEY = 'orbit.capture.draft';

export function readNoteDraft(): string {
  try {
    return localStorage.getItem(DRAFT_KEY) ?? '';
  } catch {
    return '';
  }
}

export function writeNoteDraft(t: string): void {
  try {
    if (t.trim()) localStorage.setItem(DRAFT_KEY, t);
    else localStorage.removeItem(DRAFT_KEY);
  } catch {
    // private window: the note still saves, only the half-typed copy is not kept
  }
}

/** The words of a note that could not be saved go back to the page, after anything typed there since. */
export function giveNoteBack(text: string): void {
  const now = readNoteDraft();
  if (now.includes(text)) return;
  writeNoteDraft(now.trim() ? `${now.trimEnd()}\n\n${text}` : text);
}
