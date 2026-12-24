/**
 * Tells whoever asked that the student moved to another page of the app (RouteTitle.tsx says so on every move). A file
 * of its own because the ones who ask (the new-version check, the speed numbers) are not part of the page.
 */
const listeners = new Set<(path: string) => void>();

export function onPageChange(fn: (path: string) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

let last: string | undefined;

/** The page on screen now. The first one of a visit is where they opened Orbit, not a move. */
export function pageChanged(path: string): void {
  if (path === last) return;
  const opened = last === undefined;
  last = path;
  if (!opened) for (const l of [...listeners]) l(path);
}
