import { useLayoutEffect } from 'react';

/**
 * Sizes a textarea to its text (and its 2px border), so the whole message reads without scrolling inside it: the
 * sign-off is never the line that is cut off.
 */
export function fitHeight(el: HTMLTextAreaElement): void {
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight + 2}px`;
  el.style.overflowY = 'hidden';
}

/**
 * Keeps the textarea with this id as tall as its text. It fits again when the box changes width (the side panel opens,
 * a phone turns, the page's font arrives), because the lines wrap differently then and the last one would be clipped.
 * `watch` is what changes the text.
 */
export function useFitHeight(id: string, watch: readonly unknown[]): void {
  useLayoutEffect(() => {
    const el = document.getElementById(id) as HTMLTextAreaElement | null;
    if (!el) return;
    fitHeight(el);
    let live = true;
    void document.fonts?.ready?.then(() => live && fitHeight(el));
    if (typeof ResizeObserver === 'undefined') return () => void (live = false);
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => {
      // a change of height is this fit's own doing; only a new width needs another
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fitHeight(el);
    });
    ro.observe(el);
    return () => {
      live = false;
      ro.disconnect();
    };
  }, [id, ...watch]);
}
