import { type RefObject, useEffect } from 'react';

/**
 * The phone sheet keeps focus inside it (CH-34): it is a modal dialog over the chat, and the chat behind it is not
 * reachable. Tab wraps at the ends of the sheet (PanelHost does that), but the page in the sheet fills in after it
 * opens, and a list that re-renders under the control focus is on removes that control: focus falls to the page, and
 * the next Tab starts from the top of the chat behind the sheet. The e2e caught it as "Tab left the sheet" one run in
 * a few. When focus was in the sheet and has fallen out, it comes back to the sheet itself, before the next Tab.
 *
 * `fallen` is the rule on its own: nothing has focus (the page body does), and the last place focus was is the sheet.
 */
export function focusFell(active: Element | null, lastInsideSheet: boolean): boolean {
  return lastInsideSheet && (!active || active === active.ownerDocument.body);
}

export function useSheetFocus(on: boolean, rootRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = rootRef.current;
    if (!on || !root) return;
    // where focus last was: moving it anywhere sets this; a control being removed moves nothing, so it stays true
    let inside = !!root.contains(document.activeElement);
    const onFocusIn = (e: FocusEvent) => {
      inside = e.target instanceof Node && root.contains(e.target);
    };
    const bringBack = () => {
      // another dialog over the sheet (a confirm, a menu) has focus of its own to keep
      if (document.querySelector('[role="dialog"]:not([data-panel-sheet])')) return;
      if (root.isConnected && focusFell(document.activeElement, inside)) root.focus({ preventScroll: true });
    };
    // after the page in the sheet re-renders, and right before a Tab moves focus from wherever it is
    const watch = new MutationObserver(bringBack);
    watch.observe(root, { childList: true, subtree: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') bringBack();
    };
    document.addEventListener('focusin', onFocusIn);
    window.addEventListener('keydown', onKey, true);
    return () => {
      watch.disconnect();
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [on, rootRef]);
}
