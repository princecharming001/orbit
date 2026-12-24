/**
 * What is typed in the chat composer and not sent yet, kept per chat for the life of the tab (sessionStorage): a
 * reload, a crash page or a new version loading gives it back. It never leaves the browser and is gone when the tab
 * closes. Storage can be blocked or full; then the words simply live in the page as before.
 */
const PREFIX = 'orbit:composer:';
const MAX_CHARS = 20_000;

/** Words typed a moment ago and not in storage yet: storage is written on a short pause, not on every key. */
const unsaved = new Map<string, string>();
const PAUSE_MS = 300;
let timer: ReturnType<typeof setTimeout> | undefined;

function store(key: string, text: string): void {
  try {
    if (text) sessionStorage.setItem(PREFIX + key, text.slice(0, MAX_CHARS));
    else sessionStorage.removeItem(PREFIX + key);
  } catch {
    // blocked or full: nothing is kept across a reload, and typing is not interrupted
  }
}

/** Write down what was typed since the last pause (a pause, the page closing, the tab hidden). */
export function saveComposerDrafts(): void {
  if (timer) clearTimeout(timer);
  timer = undefined;
  for (const [key, text] of unsaved) store(key, text);
  unsaved.clear();
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', saveComposerDrafts);
  window.addEventListener('beforeunload', saveComposerDrafts);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveComposerDrafts();
  });
}

export function readComposerDraft(key: string | undefined): string {
  if (!key) return '';
  const typed = unsaved.get(key);
  if (typed !== undefined) return typed;
  try {
    return sessionStorage.getItem(PREFIX + key) ?? '';
  } catch {
    return '';
  }
}

export function writeComposerDraft(key: string | undefined, text: string): void {
  if (!key) return;
  // sent or cleared: gone at once, so a message that went never comes back into the box
  if (!text) {
    unsaved.delete(key);
    store(key, '');
    return;
  }
  unsaved.set(key, text);
  if (timer) clearTimeout(timer);
  timer = setTimeout(saveComposerDrafts, PAUSE_MS);
}
