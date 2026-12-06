/**
 * A quiet three-dot button that opens a short menu of actions beside it: the way to put something away (Not now,
 * Hide) without a row of buttons on every line. Escape, a click outside, or picking an item closes it. With `trigger`
 * the button is a small labeled one instead ("Act on 6"), for a menu that holds the main actions of a bar. The menu
 * opens below, or above when a box it sits in would cut it off (a card's last row).
 */
import { ChevronDown, MoreHorizontal } from 'lucide-react';
import {
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button, cx } from './index';

export interface RowMenuItem {
  label: string;
  onSelect: () => void;
  icon?: ReactNode;
  tone?: 'bad';
  testId?: string;
  /** greyed out and not pickable; `title` says why */
  disabled?: boolean;
  title?: string;
  /** a quiet note at the end of the line, such as "4 of 6" */
  detail?: string;
}

export function RowMenu({
  items,
  label = 'More',
  className,
  align = 'right',
  testId,
  trigger,
  triggerVariant = 'secondary',
  disabled,
}: {
  items: RowMenuItem[];
  /** what the button is called to a screen reader ("More for Maya Lin") */
  label?: string;
  className?: string;
  align?: 'left' | 'right';
  testId?: string;
  /** a labeled button (a word and a chevron) instead of the three dots */
  trigger?: ReactNode;
  triggerVariant?: 'primary' | 'secondary';
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  // below by default; above when the nearest box that clips (or the window) has no room for it below and room above
  useLayoutEffect(() => {
    if (!open) {
      setUp(false);
      return;
    }
    const m = menu.current?.getBoundingClientRect();
    const b = box.current?.getBoundingClientRect();
    if (!m || !b || !m.height) return;
    let top = 0;
    let bottom = window.innerHeight;
    for (let el = box.current?.parentElement; el && el !== document.body; el = el.parentElement) {
      const o = getComputedStyle(el);
      if (/(hidden|auto|scroll|clip)/.test(`${o.overflowY} ${o.overflow}`)) {
        const r = el.getBoundingClientRect();
        top = Math.max(top, r.top);
        bottom = Math.min(bottom, r.bottom);
        break;
      }
    }
    if (m.bottom > bottom && b.top - m.height - 4 >= top) setUp(true);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    box.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not([disabled])')?.focus();
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  // the arrow keys move between the items that can be picked
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    // Escape closes the menu only (not a row or a panel it sits in), and the focus goes back to its button
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const list = [
      ...(box.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? []),
    ];
    if (!list.length) return;
    e.preventDefault();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === 'ArrowDown' ? (at + 1) % list.length : (at - 1 + list.length) % list.length;
    list[next]?.focus();
  };
  const toggle = (e: ReactMouseEvent) => {
    e.stopPropagation();
    setOpen((v) => !v);
  };
  return (
    <div ref={box} className={cx('relative', className)}>
      {trigger ? (
        <Button
          ref={button}
          type="button"
          size="sm"
          variant={triggerVariant}
          // a thumb's worth of height on a phone
          className="pointer-coarse:min-h-11"
          onClick={toggle}
          disabled={disabled}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={label}
          data-testid={testId}
        >
          {trigger}
          <ChevronDown
            size={14}
            aria-hidden
            className={cx('-mr-0.5 transition-transform duration-150', open && 'rotate-180')}
          />
        </Button>
      ) : (
        <button
          ref={button}
          type="button"
          onClick={toggle}
          disabled={disabled}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={label}
          title={label}
          className={cx(
            'inline-flex h-8 w-8 items-center justify-center rounded-[8px] text-ink-3 transition-colors hover:bg-canvas-2 hover:text-ink disabled:opacity-40',
            open && 'bg-canvas-2 text-ink',
          )}
          data-testid={testId}
        >
          <MoreHorizontal size={16} aria-hidden />
        </button>
      )}
      {open && (
        <div
          ref={menu}
          role="menu"
          onKeyDown={move}
          className={cx(
            'pop-in absolute z-40 min-w-[180px] rounded-[10px] border border-line bg-canvas p-1 shadow-[0_8px_28px_rgba(0,0,0,0.10)]',
            up ? 'bottom-full mb-1' : 'top-full mt-1',
            align === 'right' ? 'right-0' : 'left-0',
          )}
        >
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              title={it.title}
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                it.onSelect();
              }}
              className={cx(
                'flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[13px] outline-none hover:bg-canvas-2 focus-visible:bg-canvas-2 whitespace-nowrap pointer-coarse:min-h-11',
                it.tone === 'bad' ? 'text-bad' : 'text-ink',
                it.disabled && 'cursor-not-allowed opacity-45 hover:bg-transparent',
              )}
              data-testid={it.testId}
            >
              {it.icon}
              <span className="min-w-0 flex-1">{it.label}</span>
              {it.detail && (
                <span className="shrink-0 pl-3 text-[12px] text-ink-3 tabular-nums">{it.detail}</span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
