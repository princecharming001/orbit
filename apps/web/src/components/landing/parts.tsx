import { Minus, Plus } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { cx } from '../../ui';

/** The round button of the bar, the hero and the footer: black, or grey for the second choice. */
export function PillButton({
  big,
  wide,
  grey,
  onClick,
  onWarm,
  disabled,
  children,
}: {
  big?: boolean;
  wide?: boolean;
  grey?: boolean;
  onClick: () => void;
  onWarm?: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      onPointerEnter={onWarm}
      onFocus={onWarm}
      disabled={disabled}
      className={cx(
        'inline-flex items-center justify-center rounded-full whitespace-nowrap transition-[background-color,transform] active:scale-[0.98] disabled:opacity-60',
        grey ? 'bg-[#e6e5e3] text-ink hover:bg-[#dcdbd8]' : 'bg-ink text-white hover:bg-[#2a2a2a]',
        big
          ? 'h-14 px-7 text-[16px] font-semibold tracking-[-0.02em]'
          : 'h-10 px-4 text-[14px] font-medium lg:h-12 lg:px-6 lg:text-[15px]',
        wide && 'min-w-[140px]',
      )}
    >
      {children}
    </button>
  );
}

/** The plain-word button beside it. */
export function QuietButton({
  onClick,
  disabled,
  testId,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
      className="inline-flex h-11 items-center justify-center rounded-full px-4 text-[15px] font-medium whitespace-nowrap text-ink-3 transition-colors hover:text-ink disabled:opacity-60 lg:h-12 lg:px-5"
    >
      {children}
    </button>
  );
}

/** Fades content up the first time it scrolls into view; reduced motion and old browsers show it at once. */
export function Reveal({
  children,
  delay = 0,
  className,
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return setShown(true);
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setShown(true);
          io.disconnect();
        }
      },
      { rootMargin: '0px 0px -8% 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className={cx('reveal', shown && 'is-in', className)}
      style={{ transitionDelay: shown ? `${delay}ms` : undefined }}
    >
      {children}
    </div>
  );
}

/** Questions one under another, the first one open. */
export function Faq({ items }: { items: [string, string][] }) {
  const [open, setOpen] = useState(0);
  return (
    <div className="border-t border-line">
      {items.map(([q, a], i) => {
        const on = open === i;
        return (
          <div key={q} className="border-b border-line">
            <button
              type="button"
              onClick={() => setOpen(on ? -1 : i)}
              aria-expanded={on}
              className="w-full py-5 flex items-center justify-between gap-4 text-left text-[16px] md:text-[17px] tracking-[-0.01em] focus-visible:outline-none focus-visible:underline"
            >
              {q}
              <span className="w-6 h-6 rounded-full border border-line inline-flex items-center justify-center shrink-0 text-ink-2">
                {on ? <Minus size={12} /> : <Plus size={12} />}
              </span>
            </button>
            <div
              className={cx(
                'grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]',
                on ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
              )}
            >
              <p className="overflow-hidden text-[14.5px] leading-relaxed text-ink-3 pr-10">
                <span className="block pb-5">{a}</span>
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
}
