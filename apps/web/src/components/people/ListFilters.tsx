/**
 * The row above the People list: a pill for each thing to narrow by, and the order at the right. A pill opens a short
 * list of boxes to tick (any number of them), each saying how many people it would show; once set it turns green, says
 * what is picked, and its cross takes it off again.
 */
import { ArrowDownUp, Check, ChevronDown, X } from 'lucide-react';
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  COLUMNS,
  DIM_LABELS,
  type DimOption,
  TABLE_DIMS,
  type TableDim,
  type TableFilters,
  type TableSort,
} from '../../engine/peopleTable';
import { cx } from '../../ui';

/** From this many choices on (the companies), the menu has a box to type in, and draws the first of them. */
const SEARCH_FROM = 9;
const DRAWN = 50;

/** A menu under its button: closes on a press outside or Escape, and never reaches past the window's right edge. */
function Popover({
  open,
  close,
  button,
  children,
  label,
  right,
  testId,
}: {
  open: boolean;
  close: () => void;
  button: ReactNode;
  children: ReactNode;
  label: string;
  right?: boolean;
  testId: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const m = menu.current;
    if (!open || !m) return;
    m.style.transform = '';
    const r = m.getBoundingClientRect();
    const over = r.right - (document.documentElement.clientWidth - 12);
    if (over > 0) m.style.transform = `translateX(${-over}px)`;
    else if (r.left < 12) m.style.transform = `translateX(${12 - r.left}px)`;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [open, close]);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      box.current?.querySelector<HTMLButtonElement>('button')?.focus();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const all = [...(menu.current?.querySelectorAll<HTMLElement>('input,button') ?? [])];
    if (!all.length) return;
    e.preventDefault();
    const at = all.indexOf(document.activeElement as HTMLElement);
    all[e.key === 'ArrowDown' ? (at + 1) % all.length : (at <= 0 ? all.length : at) - 1]?.focus();
  };
  return (
    <div ref={box} className="relative" onKeyDown={onKeyDown}>
      {button}
      {open && (
        <div
          ref={menu}
          role="group"
          aria-label={label}
          className={cx(
            'absolute top-full z-40 mt-1.5 w-max min-w-[236px] max-w-[calc(100vw-24px)] rounded-[16px] bg-canvas p-[7px] text-[15px] text-ink shadow-[0_0_0_1px_rgba(0,0,0,0.07),0_14px_40px_rgba(0,0,0,0.14)]',
            right ? 'right-0' : 'left-0',
          )}
          data-testid={testId}
        >
          {children}
        </div>
      )}
    </div>
  );
}

const ROW =
  'flex w-full items-center gap-[11px] rounded-[9px] px-[9px] text-left min-h-9 pointer-coarse:min-h-11 hover:bg-canvas-2 focus-visible:bg-canvas-2 focus-visible:outline-none';

function Options({
  options,
  picked,
  toggle,
  what,
}: {
  options: DimOption[];
  picked: string[];
  toggle: (value: string) => void;
  what: string;
}) {
  const [find, setFind] = useState('');
  const box = useRef<HTMLInputElement>(null);
  // the menu was just opened to pick a company: typing starts there
  // (not on a touch screen, where the keyboard would cover the menu)
  useEffect(() => {
    if (!window.matchMedia?.('(pointer: coarse)').matches) box.current?.focus();
  }, []);
  const many = options.length >= SEARCH_FROM && what === DIM_LABELS.company;
  const words = find.trim().toLowerCase();
  const fits = words ? options.filter((o) => o.label.toLowerCase().includes(words)) : options;
  return (
    <>
      {many && (
        <input
          type="text"
          ref={box}
          value={find}
          onChange={(e) => setFind(e.target.value)}
          placeholder="Find a company"
          aria-label="Find a company"
          className="mb-1 h-10 w-full rounded-[9px] bg-canvas-2 px-3 outline-none placeholder:text-ink-3 focus-visible:ring-2 focus-visible:ring-accent/40"
          data-testid="list-filter-find"
        />
      )}
      <div className="max-h-[360px] overflow-y-auto scroll-thin">
        {fits.slice(0, DRAWN).map((o) => {
          const on = picked.includes(o.value);
          return (
            <button
              key={o.value}
              type="button"
              role="checkbox"
              aria-checked={on}
              onClick={() => toggle(o.value)}
              className={ROW}
              data-testid="list-filter-option"
              data-value={o.value}
            >
              <span
                className={cx(
                  'inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px]',
                  on ? 'bg-accent text-white' : 'shadow-[inset_0_0_0_1.5px_#b9b4ad]',
                )}
                aria-hidden
              >
                {on && <Check size={13} strokeWidth={2.6} />}
              </span>
              <span className="min-w-0 max-w-[260px] flex-1 truncate" title={o.label}>
                {o.label}
              </span>
              <span className="pl-3 text-ink-3 tabular-nums">{o.count.toLocaleString('en-US')}</span>
            </button>
          );
        })}
        {!fits.length && <p className="px-[9px] py-2 text-ink-3">Nobody matches</p>}
      </div>
    </>
  );
}

export function ListFilters({
  filters,
  options,
  onFilters,
  sort,
  onSort,
  onClear,
}: {
  filters: TableFilters;
  options: Record<TableDim, DimOption[]>;
  onFilters: (next: TableFilters) => void;
  sort: TableSort;
  onSort: (next: TableSort) => void;
  /** take every filter and the search off; left out when there is nothing to clear */
  onClear?: () => void;
}) {
  const [open, setOpen] = useState<TableDim | 'sort'>();
  const close = useCallback(() => setOpen(undefined), []);
  const column = COLUMNS.find((c) => c.key === sort.key)!;
  return (
    <div
      className="mb-3.5 flex flex-wrap items-center gap-2 text-[15px] max-sm:gap-1.5"
      data-testid="list-filters"
    >
      {TABLE_DIMS.map((d) => {
        const picked = filters[d] ?? [];
        const on = picked.length > 0;
        const words = !on
          ? DIM_LABELS[d]
          : picked.length > 1
            ? `${DIM_LABELS[d]}: ${picked.length}`
            : (options[d].find((o) => o.value === picked[0])?.label ?? DIM_LABELS[d]);
        return (
          <Popover
            key={d}
            open={open === d}
            close={close}
            label={`Filter by ${DIM_LABELS[d].toLowerCase()}`}
            testId={`list-filter-${d}-menu`}
            button={
              <span
                className={cx(
                  'inline-flex h-9 items-center whitespace-nowrap rounded-full pointer-coarse:h-11',
                  on ? 'bg-accent text-white' : 'bg-canvas shadow-[0_0_0_1px_var(--color-line)]',
                )}
              >
                <button
                  type="button"
                  aria-haspopup="true"
                  aria-expanded={open === d}
                  aria-label={on ? `${DIM_LABELS[d]}: ${words}` : undefined}
                  onClick={() => setOpen(open === d ? undefined : d)}
                  className={cx(
                    'flex h-full items-center gap-[7px] rounded-full pl-[15px] max-sm:pl-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                    on ? 'pr-1' : 'pr-3 max-sm:pr-2.5 hover:bg-canvas-2',
                  )}
                  data-testid={`list-filter-${d}`}
                  data-on={on || undefined}
                >
                  <span className="max-w-[200px] truncate">{words}</span>
                  {!on && <ChevronDown size={15} aria-hidden />}
                </button>
                {on && (
                  <button
                    type="button"
                    aria-label={`Remove the ${DIM_LABELS[d].toLowerCase()} filter`}
                    onClick={() => {
                      close();
                      onFilters({ ...filters, [d]: [] });
                    }}
                    className="flex h-full w-8 items-center justify-center rounded-full pointer-coarse:w-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                    data-testid={`list-filter-${d}-clear`}
                  >
                    <X size={14} aria-hidden />
                  </button>
                )}
              </span>
            }
          >
            <Options
              options={options[d]}
              picked={picked}
              what={DIM_LABELS[d]}
              toggle={(v) =>
                onFilters({
                  ...filters,
                  [d]: picked.includes(v) ? picked.filter((x) => x !== v) : [...picked, v],
                })
              }
            />
          </Popover>
        );
      })}
      {onClear && (
        <button
          type="button"
          onClick={() => {
            close();
            onClear();
          }}
          className="h-9 rounded-full px-2 text-ink-2 hover:text-ink pointer-coarse:h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          data-testid="list-clear-all"
        >
          Clear all
        </button>
      )}
      <div className="ml-auto">
        <Popover
          open={open === 'sort'}
          close={close}
          label="Sort people"
          right
          testId="people-sort-menu"
          button={
            <button
              type="button"
              aria-haspopup="true"
              aria-expanded={open === 'sort'}
              aria-label={`Sort: ${column.words[sort.flip ? 1 : 0]}`}
              onClick={() => setOpen(open === 'sort' ? undefined : 'sort')}
              className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 max-sm:px-0 text-ink-2 hover:text-ink pointer-coarse:h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              data-testid="people-sort"
              data-sort={sort.key}
            >
              <ArrowDownUp size={16} aria-hidden />
              {column.words[sort.flip ? 1 : 0]}
            </button>
          }
        >
          {COLUMNS.map((c) => {
            const on = c.key === sort.key && !sort.flip;
            return (
              <button
                key={c.key}
                type="button"
                aria-pressed={on}
                onClick={() => {
                  close();
                  onSort({ key: c.key, flip: false });
                }}
                className={ROW}
                data-testid={`people-sort-${c.key}`}
              >
                <span className="flex-1 whitespace-nowrap">{c.words[0]}</span>
                {on && <Check size={15} aria-hidden />}
              </button>
            );
          })}
        </Popover>
      </div>
    </div>
  );
}
