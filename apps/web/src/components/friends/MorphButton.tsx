/**
 * A button that turns into the next one in its place: it widens or narrows to the new words while the old ones fade
 * out and the new ones fade in over them. Nothing around it moves. With reduced motion it simply changes.
 */
import { type ButtonHTMLAttributes, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { cx } from '../../ui';

/** How long the old words stay to fade out; the styles are `.morph*` in styles/index.css. */
const LEAVE_MS = 240;

export function MorphButton({
  face,
  children,
  className,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  /** names what the button now is: a change of it is what animates */
  face: string;
  children: ReactNode;
}) {
  const layer = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState<number>();
  const [shown, setShown] = useState({ face, children });
  const [leaving, setLeaving] = useState<{ face: string; children: ReactNode }>();
  if (shown.face !== face) {
    setLeaving(shown);
    setShown({ face, children });
  }
  useLayoutEffect(() => {
    const el = layer.current;
    if (!el) return;
    const measure = () => setWidth(Math.ceil(el.getBoundingClientRect().width));
    measure();
    // the font arriving, or the text size changing
    if (typeof ResizeObserver === 'undefined') return;
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, [face]);
  useLayoutEffect(() => {
    if (!leaving) return;
    const t = window.setTimeout(() => setLeaving(undefined), LEAVE_MS);
    return () => window.clearTimeout(t);
  }, [leaving]);
  return (
    <button
      type="button"
      className={cx(
        'morph relative h-9 max-w-full overflow-hidden rounded-[9px] bg-canvas text-left text-[14px] font-medium tracking-[0.005em] text-ink hover:bg-canvas-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-(--field)',
        className,
      )}
      style={{ width: width || undefined }}
      data-face={face}
      {...rest}
    >
      {leaving && (
        <span key={leaving.face} aria-hidden className="morph-out absolute inset-y-0 left-0">
          <span className="inline-flex h-full items-center gap-2 whitespace-nowrap px-4">
            {leaving.children}
          </span>
        </span>
      )}
      <span
        key={face}
        ref={layer}
        className={cx(
          'inline-flex h-full items-center gap-2 whitespace-nowrap px-4 align-top',
          leaving && 'morph-in',
        )}
      >
        {children}
      </span>
    </button>
  );
}
