import { type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * A small tooltip: a dark label above its target, shown on hover and on keyboard focus, gone on leave, blur or
 * Escape. It is drawn in a layer over the page (never clipped by a card or a scrolling column) and kept inside the
 * window. The words are for the eye: the target carries the same words as its own name (aria-label), so a screen
 * reader hears them once.
 */
export function Tooltip({
  text,
  children,
  className,
  off,
  under,
}: {
  text: string;
  children: ReactNode;
  className?: string;
  /** nothing to add to what the target shows: no bubble */
  off?: boolean;
  /** a selector for the card around the target: the bubble goes under that card, so it covers nothing on it */
  under?: string;
}) {
  const id = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<{ left: number; top: number }>();
  const show = useCallback(() => setOpen(true), []);
  const hide = useCallback(() => {
    setOpen(false);
    setAt(undefined);
  }, []);
  // placed once it is drawn (its width is known then): centred above the target, inside the window
  useLayoutEffect(() => {
    if (!open || !anchor.current) return;
    const r = anchor.current.getBoundingClientRect();
    const w = bubble.current?.offsetWidth ?? 0;
    const h = bubble.current?.offsetHeight ?? 0;
    const pad = 8;
    const card = under ? anchor.current.closest(under)?.getBoundingClientRect() : undefined;
    if (card) {
      const below = card.bottom + 6 + h + pad <= window.innerHeight;
      setAt({
        left: Math.min(Math.max(pad, card.left), window.innerWidth - w - pad),
        top: below ? card.bottom + 6 : card.top - h - 6,
      });
      return;
    }
    const left = Math.min(Math.max(pad, r.left + r.width / 2 - w / 2), window.innerWidth - w - pad);
    const top = r.top - h - 6 < pad ? r.bottom + 6 : r.top - h - 6;
    setAt({ left, top });
  }, [open, under]);
  useEffect(() => {
    if (!open) return;
    const off = () => hide();
    window.addEventListener('scroll', off, true);
    window.addEventListener('resize', off);
    return () => {
      window.removeEventListener('scroll', off, true);
      window.removeEventListener('resize', off);
    };
  }, [open, hide]);
  return (
    <span
      ref={anchor}
      className={className ?? 'inline-flex'}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          hide();
        }
      }}
    >
      {children}
      {open &&
        !off &&
        createPortal(
          <span
            ref={bubble}
            id={id}
            role="tooltip"
            className="pointer-events-none fixed z-[70] max-w-[min(340px,calc(100vw-16px))] rounded-md bg-ink px-2 py-1 text-[12px] leading-snug text-canvas shadow-[0_4px_12px_rgba(20,20,15,0.18)]"
            style={at ? { left: at.left, top: at.top } : { left: -9999, top: -9999 }}
            data-testid="tooltip"
          >
            {text}
          </span>,
          document.body,
        )}
    </span>
  );
}
