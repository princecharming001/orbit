import { useEffect, useRef } from 'react';
import { type Box, boxFrom, clip, edgeScroller, edgeSpeed, type PickMode, picksOf, touches } from './marquee';

/** A press becomes a box once the pointer moves this far; less is a click on nothing, which lets go of the picks. */
const START_PX = 4;

/** A press on any of these is theirs: a card, a control, a link, a field, a dialog. Everything else starts a box. */
const NOT_EMPTY =
  '[data-chat-id], a, button, input, select, textarea, label, summary, [role="button"], [role="tab"], [role="menu"], [role="listbox"], [role="dialog"], [contenteditable="true"], [data-no-marquee]';

const isMac = () => /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);

/** Shift adds and Cmd (Ctrl off a Mac) flips, for the box and for a click on a card alike. */
export const pickModeOf = (e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }): PickMode =>
  e.metaKey || (e.ctrlKey && !isMac()) ? 'toggle' : e.shiftKey ? 'add' : 'replace';

/** The press was on a scrollbar, which sits inside its element but past its content. */
const onScrollbar = (e: PointerEvent): boolean => {
  const el = e.target as HTMLElement;
  const r = el.getBoundingClientRect();
  return (
    (el.offsetWidth > el.clientWidth && el.clientWidth > 0 && e.clientX >= r.left + el.clientWidth) ||
    (el.offsetHeight > el.clientHeight && el.clientHeight > 0 && e.clientY >= r.top + el.clientHeight)
  );
};

/**
 * Selecting cards the way a desktop does: press anywhere that is not a card or a control, drag, and every card the
 * box touches is picked, live, and let go again as the box shrinks. Shift keeps what was picked, Cmd flips it, Escape
 * puts everything back, and near an edge the page (and the board, sideways) scrolls under the box.
 *
 * The corner where the drag began is kept in the board's own coordinates, so it stays on the same cards while either
 * of them scrolls. While dragging, the box and the picked look are written straight to the page: the student's whole
 * list would otherwise be drawn again at every card the box passes. The picks reach React once, at the end.
 *
 * Mouse and pen only: a finger scrolls.
 */
export function useMarquee({
  root,
  on,
  selected,
  onChange,
}: {
  /** the page: its scroller (`main`) takes the press, so the margins beside the board work too */
  root: React.RefObject<HTMLElement | null>;
  on: boolean;
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
}): void {
  const now = useRef({ selected, onChange });
  now.current = { selected, onChange };
  useEffect(() => {
    const page = root.current;
    const main = page?.closest<HTMLElement>('main') ?? page;
    if (!on || !page || !main) return;
    const boardOf = () => page.querySelector<HTMLElement>('[data-testid="pipeline-board"]');
    const cards = () => page.querySelectorAll<HTMLElement>('[data-chat-id]');

    let drag:
      | {
          pointer: number;
          /** where it began: on the screen, and in the board's own coordinates */
          from: { x: number; y: number };
          anchor: { x: number; y: number };
          x: number;
          y: number;
          base: ReadonlySet<string>;
          mode: PickMode;
          picks: Set<string>;
          live: boolean;
          frame: number;
          last: number;
          scroll: ReturnType<typeof edgeScroller>;
          box?: HTMLElement;
        }
      | undefined;

    const show = (picks: ReadonlySet<string>) => {
      for (const el of cards()) {
        const is = picks.has(el.dataset.chatId!);
        if (is !== el.hasAttribute('data-picked')) el.toggleAttribute('data-picked', is);
      }
    };

    const frame = (t: number) => {
      const d = drag;
      if (!d?.live) return;
      const board = boardOf();
      const view = main.getBoundingClientRect();
      const ms = d.last ? t - d.last : 0;
      d.last = t;
      d.scroll(main, 'y', edgeSpeed(d.y, d.from.y, view.top, view.bottom), ms);
      if (board) {
        const b = board.getBoundingClientRect();
        d.scroll(board, 'x', edgeSpeed(d.x, d.from.x, b.left, b.right), ms);
      }
      // measured after the scroll, so the box and the cards under it are of the same moment
      const o = board?.getBoundingClientRect() ?? view;
      const area = boxFrom(d.anchor.x - (board?.scrollLeft ?? 0) + o.left, d.anchor.y + o.top, d.x, d.y);
      const hit: string[] = [];
      for (const el of cards()) if (touches(area, el.getBoundingClientRect())) hit.push(el.dataset.chatId!);
      d.picks = picksOf(d.base, hit, d.mode);
      show(d.picks);
      draw(d, clip(area, view));
      d.frame = requestAnimationFrame(frame);
    };

    const draw = (d: NonNullable<typeof drag>, b: Box) => {
      if (!d.box) {
        d.box = document.createElement('div');
        d.box.className =
          'pointer-events-none fixed left-0 top-0 z-[60] border border-accent/45 bg-accent/10 transition-opacity duration-150 motion-reduce:transition-none';
        d.box.dataset.testid = 'board-marquee';
        d.box.setAttribute('aria-hidden', 'true');
        document.body.appendChild(d.box);
      }
      const x = Math.round(b.left);
      const y = Math.round(b.top);
      d.box.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      d.box.style.width = `${Math.round(b.right) - x}px`;
      d.box.style.height = `${Math.round(b.bottom) - y}px`;
    };

    const stop = (how: 'keep' | 'cancel') => {
      const d = drag;
      if (!d) return;
      // a quick flick can end before its first frame was drawn: what it covered counts all the same
      if (d.live && how === 'keep') {
        cancelAnimationFrame(d.frame);
        frame(d.last);
      }
      cancelAnimationFrame(d.frame);
      drag = undefined;
      delete page.dataset.marquee;
      const box = d.box;
      if (box) {
        delete box.dataset.testid;
        box.style.opacity = '0';
        setTimeout(() => box.remove(), 170);
      }
      if (how === 'cancel') return show(d.base);
      if (d.live) now.current.onChange(d.picks);
      // a click on nothing lets go of everything, unless a key says to keep adding
      else if (d.mode === 'replace' && d.base.size) now.current.onChange(new Set());
    };

    const onDown = (e: PointerEvent) => {
      if (drag || e.pointerType === 'touch' || e.button !== 0 || !e.isPrimary) return;
      // Ctrl and a click on a Mac is the right button
      if (e.ctrlKey && isMac()) return;
      if ((e.target as HTMLElement).closest(NOT_EMPTY) || onScrollbar(e)) return;
      const board = boardOf();
      const o = (board ?? main).getBoundingClientRect();
      drag = {
        pointer: e.pointerId,
        from: { x: e.clientX, y: e.clientY },
        anchor: { x: e.clientX - o.left + (board?.scrollLeft ?? 0), y: e.clientY - o.top },
        x: e.clientX,
        y: e.clientY,
        base: now.current.selected,
        mode: pickModeOf(e),
        picks: new Set(now.current.selected),
        live: false,
        frame: 0,
        last: 0,
        scroll: edgeScroller(),
      };
    };
    // no text is picked along the way; the field that had the focus still loses it, as with any click elsewhere
    const onMouseDown = (e: MouseEvent) => {
      if (!drag) return;
      e.preventDefault();
      (document.activeElement as HTMLElement | null)?.blur?.();
    };
    const onMove = (e: PointerEvent) => {
      const d = drag;
      if (!d || e.pointerId !== d.pointer) return;
      // the button was let go where the page could not hear it
      if (!e.buttons) return stop('keep');
      d.x = e.clientX;
      d.y = e.clientY;
      if (d.live || Math.hypot(d.x - d.from.x, d.y - d.from.y) < START_PX) return;
      d.live = true;
      page.dataset.marquee = '';
      d.frame = requestAnimationFrame(frame);
    };
    const onUp = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.pointer) return;
      drag.x = e.clientX;
      drag.y = e.clientY;
      stop('keep');
    };
    const onCancel = (e: PointerEvent) => {
      if (e.pointerId === drag?.pointer) stop('cancel');
    };
    const onBlur = () => stop('keep');
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !drag) return;
      e.preventDefault();
      e.stopPropagation();
      stop('cancel');
    };
    // Escape with nothing being dragged lets go of the picks, when nothing else wanted it
    const onKeyAfter = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || drag || !now.current.selected.size) return;
      if (
        (e.target as HTMLElement | null)?.closest?.(
          'input, textarea, select, [role="dialog"], [role="listbox"]',
        )
      )
        return;
      if (document.querySelector('[role="dialog"]')) return;
      now.current.onChange(new Set());
    };

    main.addEventListener('pointerdown', onDown);
    main.addEventListener('mousedown', onMouseDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keydown', onKeyAfter);
    return () => {
      stop('cancel');
      main.removeEventListener('pointerdown', onDown);
      main.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keydown', onKeyAfter);
    };
  }, [on, root]);
}
