/**
 * A row that scrolls sideways says so: its edge fades out where there is more to see (audit F-16). On a phone the Map's
 * filter chips and Discover's suggestions run past the right edge, and a chip or a card cut in half reads as broken
 * rather than as "swipe". The fade shows only on a side that has more, so a row that fits, or one scrolled to its end,
 * has none. Spread `fade.props` on the scrolling element: it carries the ref, the scroll listener and the mask.
 */
import { type CSSProperties, useCallback, useEffect, useState } from 'react';

/** How far the fade reaches in from the edge. */
const FADE = '2rem';
/** Sub-pixel scroll positions are not "more to see". */
const SLACK = 4;

export interface ScrollEdges {
  left: boolean;
  right: boolean;
}

/** The mask for a row with more on these sides; none when the row fits. */
export function fadeMask(edges: ScrollEdges): CSSProperties {
  if (!edges.left && !edges.right) return {};
  const mask = `linear-gradient(to right, ${edges.left ? 'transparent 0' : '#000 0'}, #000 ${
    edges.left ? FADE : '0'
  }, #000 calc(100% - ${edges.right ? FADE : '0px'}), ${edges.right ? 'transparent 100%' : '#000 100%'})`;
  return { maskImage: mask, WebkitMaskImage: mask };
}

/** Which sides of a scrolling box have more than is showing. */
export function scrollEdges(box: {
  scrollLeft: number;
  clientWidth: number;
  scrollWidth: number;
}): ScrollEdges {
  return {
    left: box.scrollLeft > SLACK,
    right: box.scrollLeft + box.clientWidth < box.scrollWidth - SLACK,
  };
}

/**
 * `deps`: what the row is made of (its items), so adding or removing one measures again. The row may come and go (a
 * panel that opens over it), so the element is kept as state: a new one is measured when it arrives.
 */
export function useScrollFade<T extends HTMLElement>(deps: readonly unknown[] = []) {
  const [el, setEl] = useState<T | null>(null);
  const [edges, setEdges] = useState<ScrollEdges>({ left: false, right: false });
  const measure = useCallback(() => {
    if (!el) return;
    const next = scrollEdges(el);
    setEdges((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
  }, [el]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `deps` is the caller's list of what the row holds
  useEffect(() => {
    if (!el) return;
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    for (const child of Array.from(el.children)) ro.observe(child);
    return () => ro.disconnect();
  }, [el, measure, ...deps]);
  return {
    edges,
    props: { ref: setEl, onScroll: measure, style: fadeMask(edges) },
  };
}
