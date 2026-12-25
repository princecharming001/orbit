import { useLayoutEffect, useRef } from 'react';

/**
 * Keeps the cursor in a text box that is swapped for another one under the same id. A draft opens with the plain
 * message box and, once Orbit has read whether it is a connection note, the note's box takes its place: someone who
 * had already clicked into it (or pressed a key there) was left with the cursor nowhere, and what they typed next
 * went to the page. Now the new box takes the cursor, where it was.
 */
export function useKeepFocus(id: string, swapped: unknown): void {
  const held = useRef<{ start: number; end: number } | null>(null);
  // read while drawing: the box about to be replaced is still the one on the page
  const now = typeof document === 'undefined' ? null : document.activeElement;
  held.current =
    now instanceof HTMLTextAreaElement && now.id === id
      ? { start: now.selectionStart, end: now.selectionEnd }
      : null;
  useLayoutEffect(() => {
    const at = held.current;
    const box = document.getElementById(id);
    if (!at || !(box instanceof HTMLTextAreaElement) || document.activeElement === box) return;
    box.focus({ preventScroll: true });
    box.setSelectionRange(Math.min(at.start, box.value.length), Math.min(at.end, box.value.length));
  }, [id, swapped]);
}
