/**
 * The browser's storage is where Orbit keeps a student's data (all of it without an account, the working copy with
 * one), and a browser can take it away or refuse a write. Three failsafes:
 *
 * - Ask the browser to keep the data (`navigator.storage.persist()`), once, after setup: storage that is not
 *   "persistent" is the first thing a browser clears when the disk runs low.
 * - A write the browser refuses because it is out of space says so in one plain toast, instead of failing silently
 *   somewhere deep in a page.
 * - A newer version of Orbit opened in another tab upgrades the database: this tab lets go of it at once (so the
 *   upgrade is not blocked and this tab's older code never writes into the newer shape) and asks for a reload.
 *
 * This file holds no UI and does not import the database: db/schema.ts reports to it, components/StorageNotice.tsx
 * shows what it holds.
 */

/** `quota`: a write was refused for lack of space. `updated` / `cleared`: another tab changed the database under this one. */
export type StorageProblem = 'quota' | 'updated' | 'cleared';

export const QUOTA_MESSAGE = 'Your browser is out of space for Orbit. Free some space, then reload.';
export const UPDATED_MESSAGE = 'Orbit was updated in another tab. Reload.';
export const CLEARED_MESSAGE = 'Orbit was reset in another tab. Reload.';

let problem: StorageProblem | undefined;
const listeners = new Set<() => void>();

function set(next: StorageProblem): void {
  // another tab's change ends this tab's use of the database: nothing after it matters more
  if (problem === next || problem === 'updated' || problem === 'cleared') return;
  problem = next;
  for (const l of [...listeners]) l();
}

export function storageProblem(): StorageProblem | undefined {
  return problem;
}

export function subscribeStorageProblem(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Whether an error is the browser saying it is out of space. Dexie wraps the browser's error (an aborted transaction
 * carries the cause in `inner`), and older Firefox names it differently.
 */
export function isQuotaError(e: unknown, depth = 0): boolean {
  if (!e || typeof e !== 'object' || depth > 4) return false;
  const err = e as { name?: unknown; message?: unknown; code?: unknown; inner?: unknown; cause?: unknown };
  const name = typeof err.name === 'string' ? err.name : '';
  if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || err.code === 22) return true;
  if (typeof err.message === 'string' && /QuotaExceeded|quota has been exceeded/i.test(err.message))
    return true;
  return isQuotaError(err.inner, depth + 1) || isQuotaError(err.cause, depth + 1);
}

/** Report a failed write. True when it was the browser running out of space (and the app now says so). */
export function noteStorageError(e: unknown): boolean {
  if (!isQuotaError(e)) return false;
  set('quota');
  return true;
}

/** Another tab upgraded the database (a newer Orbit) or deleted it (a reset, a sign-out). */
export function noteChangedElsewhere(kind: 'updated' | 'cleared'): void {
  set(kind);
}

const PERSIST_KEY = 'orbit:storage-persist';

export type PersistOutcome = 'granted' | 'denied' | 'unsupported' | 'asked-before';

/** Chrome and its kin say no to a site they hardly know yet, without asking anyone: worth another try after this long. */
const ASK_AGAIN_MS = 7 * 86_400_000;
/** Only Chromium has this, and only Chromium decides with no prompt: nobody is asked twice out loud. */
const decidesAlone = () => 'userAgentData' in navigator;

/**
 * Ask the browser to keep Orbit's data even when the disk runs low. Best effort: Chrome decides by itself (no prompt),
 * Firefox asks the student, Safari grants it to sites that are used. Asked once per browser, so a student who said no
 * in Firefox is never asked again; Chrome, which says yes once a site is used enough, is asked again each week until
 * it does. An answer of yes is checked first and costs nothing.
 */
export async function requestPersistentStorage(): Promise<PersistOutcome> {
  try {
    const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
    if (!storage?.persist || !storage.persisted) return 'unsupported';
    if (await storage.persisted()) return 'granted';
    let asked = false;
    try {
      const last = localStorage.getItem(PERSIST_KEY);
      // a time that cannot be read counts as just now: never a reason to ask
      const old = last !== null && Date.now() - Date.parse(last) >= ASK_AGAIN_MS;
      asked = last !== null && !(old && decidesAlone());
      if (!asked) localStorage.setItem(PERSIST_KEY, new Date().toISOString());
    } catch {
      // no localStorage (private mode): ask once per page load instead
      asked = askedThisLoad;
    }
    if (asked) return 'asked-before';
    askedThisLoad = true;
    return (await storage.persist()) ? 'granted' : 'denied';
  } catch {
    return 'unsupported';
  }
}
let askedThisLoad = false;

/** Tests: start clean. */
export function resetStorageHealthForTests(): void {
  problem = undefined;
  askedThisLoad = false;
  listeners.clear();
  try {
    localStorage.removeItem(PERSIST_KEY);
  } catch {
    // nothing to clear
  }
}
