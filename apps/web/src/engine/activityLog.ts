/**
 * The list of what Orbit is doing right now, on its own: the readers report to it (start, progress, end) and the
 * activity line reads it (engine/activity.ts, which also works out today's counts and problems and so needs most of
 * the engine). A reader that only reports, like the account sync at start-up, loads this and nothing else.
 */
export interface ActivityItem {
  id: string;
  /** "Reading LinkedIn profiles", "Checking for replies" */
  text: string;
  done?: number;
  total?: number;
  /** ms */
  startedAt: number;
  /** ms: the last start or progress; an item quiet for 10 minutes is taken as stuck and dropped */
  touchedAt: number;
  /** where clicking the line goes */
  link?: string;
  /**
   * slow, steady background work (a photo or a logo every few seconds, all afternoon): listed in the popover, never
   * on the line, so the line still reads "Up to date" while it trickles on
   */
  quiet?: boolean;
}

/** An item with no progress for this long is dropped (and logged): a reader that died never leaves the line stuck. */
export const STALE_MS = 10 * 60_000;

const live = new Map<string, ActivityItem>();
const listeners = new Set<() => void>();
let version = 0;

function emit() {
  version++;
  for (const fn of listeners) fn();
}

export function subscribeActivity(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Changes whenever an item starts, moves or ends, for useSyncExternalStore. */
export function activityVersion(): number {
  return version;
}

export function startActivity(
  id: string,
  text: string,
  opts: { total?: number; link?: string; now?: number; quiet?: boolean } = {},
): void {
  const now = opts.now ?? Date.now();
  const cur = live.get(id);
  live.set(id, {
    id,
    text,
    total: opts.total,
    done: opts.total !== undefined ? 0 : undefined,
    link: opts.link,
    ...(opts.quiet ? { quiet: true } : {}),
    startedAt: cur?.startedAt ?? now,
    touchedAt: now,
  });
  emit();
}

export function progressActivity(
  id: string,
  done: number,
  opts: { total?: number; text?: string; now?: number } = {},
): void {
  const cur = live.get(id);
  if (!cur) return;
  live.set(id, {
    ...cur,
    done,
    total: opts.total ?? cur.total,
    text: opts.text ?? cur.text,
    touchedAt: opts.now ?? Date.now(),
  });
  emit();
}

export function endActivity(id: string): void {
  if (live.delete(id)) emit();
}

/** Run `work` as one activity: started now, ended however it finishes. */
export async function asActivity<T>(
  id: string,
  text: string,
  work: () => Promise<T>,
  opts: { total?: number; link?: string } = {},
): Promise<T> {
  startActivity(id, text, opts);
  try {
    return await work();
  } finally {
    endActivity(id);
  }
}

/** What runs now, newest first, without the stuck ones (each dropped one is logged once). */
export function liveActivities(now = Date.now()): ActivityItem[] {
  for (const [id, a] of live)
    if (now - a.touchedAt > STALE_MS) {
      live.delete(id);
      console.warn(
        `activity: dropped "${a.text}", no progress for ${Math.round((now - a.touchedAt) / 60_000)} min`,
      );
    }
  return [...live.values()].sort((a, b) => b.startedAt - a.startedAt || a.id.localeCompare(b.id));
}

/** tests only */
export function resetActivityForTests(): void {
  live.clear();
  version = 0;
}
