/**
 * The page's side of the service worker (public/sw.js), which keeps the app's files on this device so opening Orbit
 * again does not download them again.
 *
 * It is off in development and under automation, where a file kept from an earlier build would be a wrong answer; a
 * browser test that is about it sets `window.__ORBIT_KEEP_FILES__` before the app loads.
 */
const FILES = 'orbit-files-1';

function wanted(): boolean {
  if (!import.meta.env.PROD || typeof navigator === 'undefined' || !navigator.serviceWorker) return false;
  return !navigator.webdriver || (window as { __ORBIT_KEEP_FILES__?: unknown }).__ORBIT_KEEP_FILES__ === true;
}

/** Register the worker, and tell it what this page downloaded before it was there. Quiet: without it nothing breaks. */
export async function keepFiles(): Promise<void> {
  if (!wanted()) return;
  const base = import.meta.env.BASE_URL;
  try {
    await navigator.serviceWorker.register(`${base}sw.js`, { scope: base });
    const { active } = await navigator.serviceWorker.ready;
    const files = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .filter((name) => name.startsWith(`${location.origin}${base}assets/`));
    active?.postMessage({ type: 'keep', files });
  } catch {
    // a private window, a full disk, a browser that refuses: the app runs from the network as before
  }
}

/**
 * Whether a part of the app (by the name its file is built under) is kept on this device, so it opens with no
 * connection too. A file that is not kept must not be asked for offline: the browser remembers the failure.
 */
export async function isKept(part: string): Promise<boolean> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.serviceWorker?.controller ||
    typeof caches === 'undefined'
  )
    return false;
  try {
    const kept = await (await caches.open(FILES)).keys();
    return kept.some((r) => r.url.includes(`/assets/${part}-`) && r.url.endsWith('.js'));
  } catch {
    return false;
  }
}
