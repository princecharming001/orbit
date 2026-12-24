import { type ReactNode, startTransition, useEffect, useState } from 'react';

/**
 * A long list drawn a stretch at a time: the first rows with the page, the rest while the browser is idle, so opening
 * a list of hundreds is never one long freeze. Every row is in the page a moment later, so find in page, the
 * keyboard and a scroll position kept from before work as they did. For rows that keep still when nothing about them
 * changed (`memo`), since each stretch draws the list again.
 */
export function Growing<T>({
  items,
  first = 40,
  step = 60,
  children,
}: {
  items: readonly T[];
  first?: number;
  step?: number;
  children: (item: T) => ReactNode;
}) {
  const [shown, setShown] = useState(first);
  const more = shown < items.length;
  useEffect(() => {
    if (!more) return;
    const grow = () => startTransition(() => setShown((n) => n + step));
    if (typeof requestIdleCallback === 'function') {
      const id = requestIdleCallback(grow, { timeout: 200 });
      return () => cancelIdleCallback(id);
    }
    const id = setTimeout(grow, 16);
    return () => clearTimeout(id);
  }, [more, shown, step]);
  return <>{(more ? items.slice(0, shown) : items).map(children)}</>;
}
