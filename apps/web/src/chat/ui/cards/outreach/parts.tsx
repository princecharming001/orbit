/** What every step of the outreach card is made of (docs/plan/47-outreach-commands.md §0.3): no boxes inside a box. */
import { Check, ChevronRight } from 'lucide-react';
import { type ReactNode, type TextareaHTMLAttributes, useLayoutEffect, useRef } from 'react';
import { Avatar, cx } from '../../../../ui';
import type { Face } from './FaceStage';

export type StepName = 'people' | 'groups' | 'samples' | 'send';
const STEPS: { name: StepName; label: string }[] = [
  { name: 'people', label: 'People' },
  { name: 'groups', label: 'Who gets what' },
  { name: 'samples', label: 'Samples' },
  { name: 'send', label: 'Send' },
];

export function Shell({
  at,
  onStep,
  reach,
  aside,
  children,
}: {
  at: StepName;
  /** open another step by its name; left out while something is on its way */
  onStep?: (s: StepName) => void;
  /** the steps ahead that can be opened now; every step behind always can */
  reach?: ReadonlySet<StepName>;
  aside?: ReactNode;
  children: ReactNode;
}) {
  const here = STEPS.findIndex((s) => s.name === at);
  const opens = (i: number) => !!onStep && i !== here && (i < here || !!reach?.has(STEPS[i]!.name));
  return (
    <div
      className="my-3 rounded-[14px] border border-line bg-canvas @container"
      data-testid="result-outreach"
      data-step={at}
    >
      <div className="flex min-h-[52px] flex-wrap items-center gap-x-1.5 px-4 text-[13px]">
        <ol className="flex items-center gap-1.5">
          {STEPS.map((s, i) => (
            <li
              key={s.name}
              // a phone has room for this step and the ones either side of it that open
              className={cx(
                'items-center gap-1.5',
                i === here || i === here - 1 || (i === here + 1 && opens(i))
                  ? 'flex'
                  : 'hidden @[520px]:flex',
              )}
              aria-current={i === here ? 'step' : undefined}
            >
              {i > 0 && (
                <ChevronRight
                  size={13}
                  className={cx(
                    'text-[#c9c7c2]',
                    i !== here && !(i === here + 1 && opens(i)) && 'hidden @[520px]:block',
                  )}
                  aria-hidden
                />
              )}
              {opens(i) ? (
                <button
                  type="button"
                  onClick={() => onStep?.(s.name)}
                  className="rounded-[4px] text-ink-2 outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ink/25"
                  data-testid={`outreach-step-${s.name}`}
                >
                  {s.label}
                </button>
              ) : (
                <span
                  className={
                    i === here ? 'font-semibold text-ink' : i < here ? 'text-ink-2' : 'text-[#a59f97]'
                  }
                >
                  {s.label}
                </span>
              )}
            </li>
          ))}
        </ol>
        {aside && <span className="ml-auto flex items-center text-ink-3">{aside}</span>}
      </div>
      {children}
    </div>
  );
}

export function Foot({ note, tone, children }: { note?: ReactNode; tone?: 'warn'; children?: ReactNode }) {
  return (
    <div className="flex min-h-[60px] flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
      {note && (
        <span
          className={cx('min-w-0 text-[13px]', tone === 'warn' ? 'text-warn' : 'text-ink-3')}
          role={tone === 'warn' ? 'status' : undefined}
          data-testid="outreach-note"
        >
          {note}
        </span>
      )}
      <span className="ml-auto flex items-center gap-2">{children}</span>
    </div>
  );
}

/** A green word that does one thing. */
export function Act({
  onClick,
  children,
  disabled,
  quiet,
  bad,
  label,
  testId,
}: {
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
  /** grey: a smaller matter than what is beside it */
  quiet?: boolean;
  /** red: what it does cannot be undone */
  bad?: boolean;
  label?: string;
  testId?: string;
}) {
  return (
    <button
      type="button"
      // a field that is being typed in keeps its caret: the press reads what is there
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className={cx(
        'shrink-0 whitespace-nowrap rounded-[4px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ink/25 focus-visible:ring-offset-2 disabled:opacity-40 pointer-coarse:min-h-11',
        quiet
          ? 'text-[12.5px] text-ink-3 hover:text-ink'
          : bad
            ? 'text-[13px] text-bad hover:underline hover:underline-offset-4'
            : 'text-[13px] text-accent hover:text-accent-2',
      )}
      data-testid={testId}
    >
      {children}
    </button>
  );
}

export function Tabs<T extends string>({
  items,
  at,
  onPick,
  aside,
  testId = 'outreach-tab',
  flush,
}: {
  items: { id: T; label: ReactNode; done?: boolean }[];
  at: T;
  onPick: (id: T) => void;
  aside?: ReactNode;
  testId?: string;
  /** on the page itself, not in a card: the first tab starts at the page's edge */
  flush?: boolean;
}) {
  return (
    <div className={cx('flex items-center gap-4 border-b border-line-2', !flush && 'px-4')}>
      <div
        role="tablist"
        className="-mb-px [scrollbar-width:none] flex min-w-0 gap-6 overflow-x-auto text-[13.5px]"
      >
        {items.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={t.id === at}
            onClick={() => onPick(t.id)}
            className={cx(
              'inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 outline-none focus-visible:text-ink',
              t.id === at
                ? 'border-ink font-medium text-ink'
                : 'border-transparent text-ink-3 hover:text-ink-2',
            )}
            data-testid={`${testId}-${t.id}`}
          >
            {t.done && <Check size={13} className="text-good" aria-label="Done" />}
            {t.label}
          </button>
        ))}
      </div>
      {aside && (
        <span className="ml-auto hidden shrink-0 text-[13px] text-ink-3 @[520px]:block">{aside}</span>
      )}
    </div>
  );
}

/** How many of a group's photos show. */
export const FACES = 3;

/** The first photos of a group, each known by who it is, so FaceStage can carry it to another row. */
export function Faces({
  group,
  people,
  ring = 'ring-canvas',
}: {
  group: string;
  people: Face[];
  ring?: string;
}) {
  return (
    <span className="flex h-6 w-[60px] shrink-0 items-center" data-stack={group}>
      {people.slice(0, FACES).map((p, i) => (
        <span
          key={p.id}
          data-face={p.id}
          className={cx('relative flex rounded-full ring-2 transition-shadow', ring, i > 0 && '-ml-1.5')}
        >
          <Avatar name={p.name} src={p.src} id={p.id} size={24} />
        </span>
      ))}
    </span>
  );
}

/** Text that grows with what is in it, with no box around it. */
export function Grow({
  className,
  value,
  inputRef,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & {
  value: string;
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
  'data-testid'?: string;
}) {
  const own = useRef<HTMLTextAreaElement>(null);
  const ref = inputRef ?? own;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    // a narrower card wraps the words sooner
    let width = el.clientWidth;
    const watch =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(() => {
            if (el.clientWidth === width) return;
            width = el.clientWidth;
            fit();
          });
    watch?.observe(el);
    return () => watch?.disconnect();
  }, [value, ref]);
  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      className={cx(
        'block w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-ink outline-none placeholder:text-ink-3',
        className,
      )}
      {...rest}
    />
  );
}

export const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
export const firstName = (name: string) => name.split(/\s+/)[0] || name;
