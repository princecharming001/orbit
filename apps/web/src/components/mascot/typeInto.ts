/** Types into one of the page's own fields as the student would, so the page does what it does for them. */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** however long the words, typing them takes no longer than this */
const TYPE_MS = 420;

const put = (el: HTMLInputElement, value: string) => {
  // past the value React keeps, so that the page hears it as typing
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

/** False when it was stopped, or the field went away, before the last letter. */
export async function fill(
  el: HTMLInputElement,
  words: string,
  live: () => boolean,
  atOnce = false,
): Promise<boolean> {
  if (!atOnce) {
    // by the clock, not by the letter: each is a fresh search on the page, and a slow page skips ahead
    const start = performance.now();
    for (let done = 0; done < 1; done = (performance.now() - start) / TYPE_MS) {
      if (!live() || !el.isConnected) return false;
      put(el, words.slice(0, Math.max(1, Math.floor(words.length * done))));
      await wait(TYPE_MS / 10);
    }
  }
  if (!live() || !el.isConnected) return false;
  put(el, words);
  // the page has the whole of it before Enter
  await wait(40);
  return live() && el.isConnected;
}

/** Enter: the field's own form, or the key itself for a field with none. */
export function send(el: HTMLInputElement): void {
  if (el.form) el.form.requestSubmit();
  else el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
}

/** What `get` finds, as soon as it finds something. */
export async function until<T>(
  get: () => T | undefined,
  ms: number,
  live: () => boolean,
): Promise<T | undefined> {
  const end = performance.now() + ms;
  while (live()) {
    const got = get();
    if (got || performance.now() > end) return got;
    await wait(50);
  }
  return undefined;
}
