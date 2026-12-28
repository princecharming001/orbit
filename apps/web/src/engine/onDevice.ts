/**
 * What Orbi keeps in this browser, by key. Where the browser keeps nothing (storage blocked or full) it is held for as
 * long as the page is open, so a thing said once is still said once and an answer is still there for the next one.
 */
const held = new Map<string, string>();

export function readHere(key: string): string | null {
  const h = held.get(key);
  if (h !== undefined) return h;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function keepHere(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
    held.delete(key);
  } catch {
    held.set(key, value);
  }
}
