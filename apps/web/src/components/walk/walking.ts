import { useSyncExternalStore } from 'react';

/** Whether the walkthrough is up: the page behind it drops its own notes and dark backdrops. */
let on = false;
const listeners = new Set<() => void>();
export function setWalking(next: boolean): void {
  if (on === next) return;
  on = next;
  document.documentElement.toggleAttribute('data-walk', next);
  for (const l of [...listeners]) l();
}
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
export const useWalking = () =>
  useSyncExternalStore(
    subscribe,
    () => on,
    () => false,
  );
/** Set by the walkthrough's own address, read once by the shell. */
export const WALK_KEY = 'orbit:walk';
/** A part played after its messages went out starts over with fresh people: which one, for the address to open on. */
export const AGAIN_KEY = 'orbit:walk:again';
