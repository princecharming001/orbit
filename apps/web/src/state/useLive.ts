import { useSyncExternalStore } from 'react';
import { instantKeys, type LiveValue } from '../engine/instant';

/** A value kept outside the pages (engine/instant.ts), as this component sees it now. */
export function useLive<T>(v: LiveValue<T>): T {
  return useSyncExternalStore(v.subscribe, v.get, v.get);
}

/** The instant actions still on their way: `has(key)` for a button that must not be pressed twice. */
export function useInstantKeys(): ReadonlySet<string> {
  return useLive(instantKeys);
}
