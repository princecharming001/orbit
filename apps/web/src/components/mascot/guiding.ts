import { useSyncExternalStore } from 'react';

/** Whether the mascot is out showing someone round: there is one of it, so the one in the corner is not drawn then. */
let on = false;
const listeners = new Set<() => void>();
export function setGuiding(next: boolean): void {
  if (on === next) return;
  on = next;
  for (const l of [...listeners]) l();
}
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
export const isGuiding = () => on;
export const useGuiding = () => useSyncExternalStore(subscribe, isGuiding, () => false);
