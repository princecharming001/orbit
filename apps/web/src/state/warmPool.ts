import { useCallback } from 'react';
import type { WarmPool } from '../engine/graph';
import { readPrefs, updatePrefs } from '../integrations/prefs';
import { useViewState } from './viewState';

/** The Map's pool for one student as remembered in this browser: close ties unless they chose all connections. */
export function mapWarmPool(userId: string | undefined): WarmPool {
  return (userId && readPrefs().mapWarmPool?.[userId]) || 'close';
}

/** Remember the Map's pool for one student, in this browser (a view choice, not data). */
export function setMapWarmPool(userId: string, pool: WarmPool): void {
  updatePrefs((p) => ({ ...p, mapWarmPool: { ...p.mapWarmPool, [userId]: pool } }));
}

/**
 * The Map's "Close ties" / "All connections" choice, per student: which first hops the Map's routes may take
 * (engine/graph.ts WarmPool). It changes at once for this visit and is kept in the browser's prefs for the next one.
 * Every other warm path in the app uses the close-ties pool.
 */
export function useMapWarmPool(userId: string | undefined): [WarmPool, (pool: WarmPool) => void] {
  const [pool, setView] = useViewState<WarmPool>(`map:pool:${userId ?? ''}`, () => mapWarmPool(userId));
  const set = useCallback(
    (next: WarmPool) => {
      setView(next);
      if (userId) setMapWarmPool(userId, next);
    },
    [userId, setView],
  );
  return [pool, set];
}
