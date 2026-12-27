/**
 * The guided walkthrough runs in a frame of Orbit's own over the page (components/walk/WalkHost.tsx), and this file
 * is what makes that a place of its own. It runs before anything else there: the made-up student gets a database of
 * their own, nothing is read from or written to what the real student keeps in this browser, no other tab is told
 * anything, and nothing is asked of a server. Whoever is signed in stays signed in on the page underneath, untouched.
 */

/** The frame's name says what it is, and stays with it whatever address it is on. */
export const WALK_FRAME = 'orbit-walk';
/** The same, for a student Orbi stays with afterwards. */
export const WALK_FRAME_STAYS = `${WALK_FRAME}:stays`;

function framed(): boolean {
  try {
    return (
      (window.name === WALK_FRAME || window.name === WALK_FRAME_STAYS) &&
      window.parent !== window &&
      window.parent.location.origin === window.location.origin
    );
  } catch {
    return false;
  }
}

/** Whether this page is the walkthrough's own frame. */
export const inWalkFrame: boolean = typeof window !== 'undefined' && framed();
/** Whether Orbi is there on the student's own page once this is over. */
export const orbiStays: boolean = inWalkFrame && window.name === WALK_FRAME_STAYS;

/** What the frame tells the page it lies over. */
export type WalkSays = { orbitWalk: 'ready' | 'done' | 'skipped' };
export function tellPage(what: WalkSays['orbitWalk']): void {
  if (inWalkFrame) window.parent.postMessage({ orbitWalk: what } satisfies WalkSays, window.location.origin);
}

/** Storage that lasts as long as the frame does. */
export function memoryStorage(): Storage {
  const kept = new Map<string, string>();
  return {
    get length() {
      return kept.size;
    },
    clear: () => kept.clear(),
    getItem: (k) => kept.get(String(k)) ?? null,
    key: (i) => [...kept.keys()][i] ?? null,
    removeItem: (k) => void kept.delete(String(k)),
    setItem: (k, v) => void kept.set(String(k), String(v)),
  };
}

/** Only this site's own files are fetched: no server of Orbit's, and nobody else's. */
export function ownFilesOnly(real: typeof fetch, origin: string): typeof fetch {
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    return url.origin === origin || url.protocol === 'blob:' || url.protocol === 'data:'
      ? real(input, init)
      : Promise.reject(new TypeError('Failed to fetch'));
  };
}

if (inWalkFrame) {
  const put = (on: object, name: string, value: unknown) =>
    Object.defineProperty(on, name, { value, configurable: true, writable: true });
  put(window, 'localStorage', memoryStorage());
  put(window, 'sessionStorage', memoryStorage());
  // every tab works for itself without these: this one neither leads the student's other tabs nor speaks to them
  put(window, 'BroadcastChannel', undefined);
  put(navigator, 'locks', undefined);
  put(window, 'fetch', ownFilesOnly(window.fetch.bind(window), window.location.origin));
  // wherever the frame was opened or loaded again, it starts where the walkthrough does
  window.history.replaceState(null, '', `${import.meta.env.BASE_URL}walkthrough`);
}
