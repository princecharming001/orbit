/**
 * What is typed in the chat composer and not sent yet, kept per chat for the life of the tab (sessionStorage): a
 * reload, a crash page or a new version loading gives it back. It never leaves the browser and is gone when the tab
 * closes. Storage can be blocked or full; then the words simply live in the page as before.
 */
const PREFIX = 'orbit:composer:';
const MAX_CHARS = 20_000;

export function readComposerDraft(key: string | undefined): string {
  if (!key) return '';
  try {
    return sessionStorage.getItem(PREFIX + key) ?? '';
  } catch {
    return '';
  }
}

export function writeComposerDraft(key: string | undefined, text: string): void {
  if (!key) return;
  try {
    if (text) sessionStorage.setItem(PREFIX + key, text.slice(0, MAX_CHARS));
    else sessionStorage.removeItem(PREFIX + key);
  } catch {
    // blocked or full: nothing is kept across a reload, and typing is not interrupted
  }
}
