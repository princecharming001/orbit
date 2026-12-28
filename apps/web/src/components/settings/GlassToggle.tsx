/**
 * One choice out of a few, as a strip of glass: the chosen one is a clear pill that slides to where it is pressed.
 * On a phone the strip scrolls sideways and brings the chosen one into view. Arrow keys move the choice.
 */
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from 'react';
import { cx } from '../../ui';

const TRACK =
  'bg-[linear-gradient(180deg,rgba(236,233,229,.75),rgba(246,244,241,.75))] shadow-[inset_0_0_0_1px_rgba(0,0,0,.045),inset_0_1px_3px_rgba(0,0,0,.05)]';
const PILL =
  'bg-[linear-gradient(180deg,#fff,rgba(255,255,255,.82))] shadow-[inset_0_1px_0_#fff,inset_0_-1px_0_rgba(0,0,0,.04),0_0_0_.5px_rgba(0,0,0,.12),0_6px_16px_-6px_rgba(0,0,0,.2),0_1px_3px_rgba(0,0,0,.07)]';

export function GlassToggle<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ x: number; w: number }>();
  const at = options.findIndex((o) => o.value === value);
  useLayoutEffect(() => {
    const el = strip.current;
    if (!el) return;
    const place = () => {
      const b = el.querySelector<HTMLElement>('[aria-checked="true"]');
      if (!b) return;
      setPill({ x: b.offsetLeft, w: b.offsetWidth });
      const over = el.parentElement;
      if (over && over.scrollWidth > over.clientWidth)
        over.scrollTo?.({ left: b.offsetLeft - (over.clientWidth - b.offsetWidth) / 2, behavior: 'smooth' });
    };
    place();
    // the letters change width when the font lands
    if (typeof ResizeObserver === 'undefined') return;
    const seen = new ResizeObserver(place);
    seen.observe(el);
    return () => seen.disconnect();
  }, [value]);
  const key = (e: KeyboardEvent) => {
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    const next = (at + by + options.length) % options.length;
    onChange(options[next]!.value);
    strip.current?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus({ preventScroll: true });
  };
  return (
    <div className={cx('max-w-full overflow-x-auto rounded-[26px] [scrollbar-width:none] sm:w-fit', TRACK)}>
      <div
        ref={strip}
        role="radiogroup"
        aria-label={label}
        onKeyDown={key}
        className="relative flex w-max gap-1 p-[5px]"
      >
        {pill && (
          <span
            className={cx(
              'absolute top-[5px] left-0 h-10 rounded-[20px] transition-[transform,width] duration-300 ease-[cubic-bezier(.3,1.1,.4,1)] motion-reduce:transition-none',
              PILL,
            )}
            style={{ width: pill.w, transform: `translateX(${pill.x}px)` }}
            aria-hidden
          />
        )}
        {options.map((o) => {
          const on = o.value === value;
          return (
            // biome-ignore lint/a11y/useSemanticElements: a pill that slides cannot be a native radio
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              onClick={() => onChange(o.value)}
              className={cx(
                'relative h-10 whitespace-nowrap rounded-[20px] px-[19px] text-[15px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                on ? 'text-ink' : 'text-ink-2 hover:text-ink',
              )}
            >
              {o.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
