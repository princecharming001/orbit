/**
 * A text field with suggestions as you type: a menu of matches under the field, picked by click or keyboard, while
 * anything typed still counts (the field is free text with help, not a list to choose from). Suggestions come from
 * `suggest(query)`, which may be async (the school list loads on first use) and may give each a second line.
 */
import { Check } from 'lucide-react';
import {
  type InputHTMLAttributes,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { cx, Input } from './index';
import { perFrame } from './perFrame';

export interface Suggestion {
  /** what goes into the field when picked */
  value: string;
  /** shown instead of the value when it reads better (the value is shown otherwise) */
  label?: string;
  /** a second line: where a school is, what a cycle means */
  sub?: string;
  /** a small mark on the left: a logo, an initial */
  mark?: ReactNode;
  /** what the caller needs back when it is picked (a LinkedIn company's id) */
  data?: unknown;
}

const MENU_MAX = 320;

export function Suggest({
  value,
  onChange,
  suggest,
  more,
  minChars = 1,
  /** suggestions shown before anything is typed (the common choices for a cycle) */
  initial,
  onPick,
  highlightFirst = true,
  input: InputComponent = Input,
  className,
  menuClassName,
  ...rest
}: {
  value: string;
  onChange: (value: string) => void;
  suggest: (query: string) => Suggestion[] | Promise<Suggestion[]>;
  /**
   * slower suggestions added after the first ones once typing pauses (LinkedIn's own list); `n` is the request's
   * turn, `current(n)` says whether it is still the latest, so a superseded one can skip its lookup
   */
  more?: (query: string, current: () => boolean) => Promise<Suggestion[]>;
  minChars?: number;
  initial?: Suggestion[];
  /** a suggestion was picked (typing alone only calls onChange) */
  onPick?: (s: Suggestion) => void;
  /**
   * the first match starts highlighted, so Enter takes it (the default). A field that also accepts what is typed, as
   * it is, turns this off: Enter then takes a suggestion only after an arrow key or the pointer chose it.
   */
  highlightFirst?: boolean;
  input?: (props: InputHTMLAttributes<HTMLInputElement>) => ReactNode;
  className?: string;
  menuClassName?: string;
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'className'>) {
  const [items, setItems] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [rect, setRect] = useState<{ left: number; top: number; width: number; up: boolean }>();
  const wrap = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const latest = useRef(0);
  const picked = useRef<string | undefined>(undefined);
  const listId = useId();

  // look up matches when the text changes (never after a pick, which already set the text)
  useEffect(() => {
    if (!open) return;
    if (picked.current === value) return;
    const q = value.trim();
    if (q.length < minChars) {
      setItems(initial ?? []);
      setActive(-1);
      return;
    }
    const n = ++latest.current;
    void Promise.resolve(suggest(q)).then(async (r) => {
      if (n !== latest.current) return;
      setItems(r);
      setActive(r.length && highlightFirst ? 0 : -1);
      if (!more) return;
      const extra = await more(q, () => n === latest.current).catch(() => []);
      if (n !== latest.current || !extra.length) return;
      const have = new Set(r.map((x) => x.value.toLowerCase()));
      setItems([...r, ...extra.filter((x) => x.data !== undefined || !have.has(x.value.toLowerCase()))]);
    });
  }, [value, open, minChars, suggest, more, initial, highlightFirst]);

  const place = () => {
    const el = wrap.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    const up = below < 200 && r.top > below;
    setRect({ left: r.left, top: up ? r.top : r.bottom, width: r.width, up });
  };
  useLayoutEffect(() => {
    if (!open) return;
    place();
    // measured once a frame, however many scroll events that frame holds
    const on = perFrame(place);
    window.addEventListener('resize', on);
    window.addEventListener('scroll', on, true);
    return () => {
      window.removeEventListener('resize', on);
      window.removeEventListener('scroll', on, true);
      on.cancel();
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (wrap.current?.contains(t) || menu.current?.contains(t)) return;
      setOpen(false);
    };
    // focus moving on (Tab, a picker, a field filled by a keyboard or a script) closes it too: an open list left over
    // the next field or the Continue button would take the next tap
    const onFocus = (e: FocusEvent) => {
      const t = e.target as Node;
      if (wrap.current?.contains(t) || menu.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('focusin', onFocus);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('focusin', onFocus);
    };
  }, [open]);

  const pick = (s: Suggestion) => {
    picked.current = s.value;
    onChange(s.value);
    onPick?.(s);
    setOpen(false);
  };
  const shown = open && items.length > 0 && rect;
  return (
    <div ref={wrap} className={cx('relative', className)}>
      <InputComponent
        {...rest}
        value={value}
        onChange={(e) => {
          picked.current = undefined;
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={(e) => {
          rest.onFocus?.(e);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          rest.onKeyDown?.(e);
          if (e.defaultPrevented) return;
          if (!shown) {
            if (e.key === 'ArrowDown') setOpen(true);
            // closed before its suggestions arrived: they must not open it again when they do
            else if (e.key === 'Escape' || e.key === 'Tab') setOpen(false);
            return;
          }
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => (a + 1) % items.length);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => (a <= 0 ? items.length - 1 : a - 1));
          } else if (e.key === 'Enter' && active >= 0) {
            e.preventDefault();
            pick(items[active]!);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setOpen(false);
          } else if (e.key === 'Tab') setOpen(false);
        }}
        autoComplete="off"
        role="combobox"
        aria-expanded={!!shown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={shown && active >= 0 ? `${listId}-${active}` : undefined}
      />
      {shown &&
        createPortal(
          <div
            ref={menu}
            id={listId}
            role="listbox"
            className={cx(
              'pop-in fixed z-[110] overflow-y-auto rounded-[var(--radius-card)] border border-line bg-canvas p-1 shadow-[var(--shadow-card)]',
              menuClassName,
            )}
            style={{
              left: Math.max(8, Math.min(rect.left, window.innerWidth - rect.width - 8)),
              width: rect.width,
              maxHeight: MENU_MAX,
              ...(rect.up ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.top + 4 }),
            }}
            data-testid="suggest-menu"
          >
            {items.map((s, i) => (
              <button
                type="button"
                key={`${s.value}:${i}`}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(s)}
                className={cx(
                  'flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-[13.5px]',
                  i === active ? 'bg-canvas-2' : 'hover:bg-canvas-2',
                )}
                data-testid="suggest-option"
              >
                {s.mark}
                <span className="min-w-0 flex-1">
                  <span className={cx('block truncate', s.value === value && 'font-medium')}>
                    {s.label ?? s.value}
                  </span>
                  {s.sub && <span className="block truncate text-[12px] text-ink-3">{s.sub}</span>}
                </span>
                {s.value === value && <Check size={14} className="shrink-0 text-accent" aria-hidden />}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}
