/**
 * Whether the day's maintenance (strengths, the daily brief: engine/sync.ts dailyMaintenance) is running or about to.
 * The map waits for it before it lays out. On its own, so the shell can say "about to" before that code is downloaded.
 */
let maintaining = 0;
const watchers = new Set<() => void>();
const changed = (by: number) => {
  maintaining += by;
  for (const w of watchers) w();
};

/** Marks it as running (or on its way) until the returned function is called. */
export function holdMaintenance(): () => void {
  changed(1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    changed(-1);
  };
}

export function maintenanceRunning(): boolean {
  return maintaining > 0;
}

export function watchMaintenance(onChange: () => void): () => void {
  watchers.add(onChange);
  return () => {
    watchers.delete(onChange);
  };
}
