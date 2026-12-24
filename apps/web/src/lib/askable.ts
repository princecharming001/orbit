/**
 * "Open this": a request from a button to a part of the shell that is downloaded after the first page is up. A
 * request made before that part is there is kept and given to it as it arrives, so an early press is never lost.
 */
export function askable(): { ask: () => void; onAsk: (fn: () => void) => () => void } {
  const listeners = new Set<() => void>();
  let waiting = false;
  return {
    ask: () => {
      if (!listeners.size) waiting = true;
      for (const l of [...listeners]) l();
    },
    onAsk: (fn) => {
      listeners.add(fn);
      if (waiting) {
        waiting = false;
        fn();
      }
      return () => {
        listeners.delete(fn);
      };
    },
  };
}
