/**
 * The parts every Settings page is built from, so the pages read as one: a title, then groups, each a plain title
 * (and at most one short muted line) over its rows split by hairlines, with wide space between groups. A row is the
 * label (and a short note only where the label needs one) on the left, its control on the right; a form goes in a
 * grid. No boxes, no line under a title: the space says where a group ends.
 */
import type { ReactNode } from 'react';
import { cx, Working } from '../../ui';

/** A page's title, and (on the right) how its saving stands. */
export function SettingsHeader({
  title,
  description,
  aside,
}: {
  title: string;
  description?: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
      <div className="min-w-0">
        <h2 className="text-[20px] font-semibold tracking-[-0.02em] text-ink">{title}</h2>
        {description && <p className="mt-1 max-w-[60ch] text-[13.5px] text-ink-3">{description}</p>}
      </div>
      {aside && <div className="max-w-full shrink-0">{aside}</div>}
    </header>
  );
}

/**
 * A group of settings: an optional title and line, then its rows split by hairlines, flush with the page (no box
 * around them). A form goes in `<CardFields>`. `tone="danger"` is for what cannot be undone.
 */
export function SettingsCard({
  title,
  description,
  aside,
  children,
  footer,
  tone,
  className,
  'data-testid': testId,
  id,
}: {
  title?: ReactNode;
  description?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  tone?: 'danger';
  className?: string;
  'data-testid'?: string;
  id?: string;
}) {
  return (
    <section className={cx('scroll-mt-20', className)} data-testid={testId} id={id}>
      <SectionHead title={title} description={description} aside={aside} tone={tone} />
      <div className={cx(FLAT_ROWS, !!(title || aside) && 'mt-1')}>{children}</div>
      {footer && <div className="flex flex-wrap items-center justify-end gap-2 pt-3">{footer}</div>}
    </section>
  );
}

/**
 * A part of a page that must read as its own thing (Writing style's example, its controls, and what Orbit learns): a
 * bordered panel with its title and one short line on top, then its rows on hairlines inside.
 */
export function SettingsPanel({
  title,
  description,
  aside,
  children,
  footer,
  className,
  'data-testid': testId,
  id,
}: {
  title: ReactNode;
  description?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  'data-testid'?: string;
  id?: string;
}) {
  return (
    <section
      className={cx(
        'scroll-mt-20 rounded-2xl border border-line bg-canvas px-4 py-4 @md:px-6 @md:py-5',
        className,
      )}
      data-testid={testId}
      id={id}
    >
      <SectionHead title={title} description={description} aside={aside} />
      <div className={cx(FLAT_ROWS, 'mt-3')}>{children}</div>
      {footer && (
        <div className="-mx-4 mt-3 flex flex-wrap items-center gap-2 border-t border-line-2 px-4 pt-3 @md:-mx-6 @md:px-6">
          {footer}
        </div>
      )}
    </section>
  );
}

/** Rows flush with the page: split by hairlines, the rows' own side padding dropped (they were drawn for a box). */
export const FLAT_ROWS = 'divide-y divide-line-2 [&_.px-5]:px-0! [&_.p-5]:px-0!';

/** A group's title, an optional short line under it, and anything on the right. */
export function SectionHead({
  title,
  description,
  aside,
  tone,
}: {
  title?: ReactNode;
  description?: ReactNode;
  aside?: ReactNode;
  tone?: 'danger';
}) {
  if (!title && !aside) return null;
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
      <div className="min-w-0">
        {title && (
          <h3
            className={cx(
              'text-[14.5px] font-semibold tracking-[-0.005em]',
              tone === 'danger' ? 'text-bad' : 'text-ink',
            )}
          >
            {title}
          </h3>
        )}
        {description && <p className="mt-0.5 max-w-[64ch] text-[13px] text-ink-3">{description}</p>}
      </div>
      {aside && <div className="shrink-0">{aside}</div>}
    </div>
  );
}

/**
 * One setting: what it is (and a short note) on the left, its control on the right, on a phone too (the words wrap,
 * the control keeps its place). `stack` puts the control under the words, full width (a text box, a slider).
 */
export function SettingsRow({
  label,
  description,
  htmlFor,
  control,
  children,
  stack,
  'data-testid': testId,
}: {
  label: ReactNode;
  description?: ReactNode;
  htmlFor?: string;
  control?: ReactNode;
  children?: ReactNode;
  stack?: boolean;
  'data-testid'?: string;
}) {
  const Name = htmlFor ? 'label' : 'div';
  return (
    <div className="px-5 py-3.5" data-testid={testId}>
      <div className={cx('flex gap-x-6 gap-y-3', stack ? 'flex-col' : 'items-center justify-between')}>
        <div className={cx('min-w-0', !stack && 'flex-1 @[34rem]:max-w-[60%]')}>
          <Name htmlFor={htmlFor} className="block text-[14px] text-ink">
            {label}
          </Name>
          {description && <div className="mt-0.5 text-[13px] leading-snug text-ink-3">{description}</div>}
        </div>
        {control && <div className="flex shrink-0 flex-wrap items-center gap-2">{control}</div>}
      </div>
      {children && <div className="mt-3">{children}</div>}
    </div>
  );
}

/** A form inside a card: fields in two columns where there is room. */
export function CardFields({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('grid gap-x-4 gap-y-4 py-4 @[40rem]:grid-cols-2', className)}>{children}</div>;
}

/** The groups of one page, spaced the same everywhere. */
export function SettingsStack({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('space-y-12 pb-10', className)}>{children}</div>;
}

/**
 * A choice of two to four short words, side by side in one rounded track; the chosen one sits raised. For a setting
 * that changes at once (a tone, a length), not for switching views.
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  disabled,
  'data-testid': testId,
}: {
  options: { value: T; label: string; testId?: string }[];
  value: T | undefined;
  onChange: (v: T) => void;
  label: string;
  disabled?: boolean;
  'data-testid'?: string;
}) {
  return (
    <div
      className="inline-flex rounded-[9px] bg-canvas-2 p-0.5"
      role="radiogroup"
      aria-label={label}
      data-testid={testId}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled}
            onClick={() => onChange(o.value)}
            className={cx(
              'h-7 rounded-[7px] px-3 text-[13px] whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 disabled:cursor-progress',
              on
                ? 'bg-canvas font-medium text-ink shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                : 'text-ink-2 hover:text-ink',
            )}
            data-testid={o.testId}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * A choice of a few modes as tiles side by side (stacked when narrow): the name and its radio dot on top, one short
 * line under it. The chosen tile is outlined in ink. Longer words about the chosen mode go under the tiles, not in them.
 */
export function ChoiceTiles<T extends string | number>({
  options,
  value,
  onChange,
  label,
  busy,
  disabled,
}: {
  options: { value: T; title: string; line: string; testId: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  /** the option being saved, which shows a spinner in place of its dot */
  busy?: T;
  disabled?: boolean;
}) {
  // a list of choices on hairlines, the chosen one's dot filled: no boxes around each
  return (
    <div className="divide-y divide-line-2 border-y border-line-2" role="radiogroup" aria-label={label}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            disabled={disabled}
            className="group flex w-full items-start gap-3 py-3 text-left disabled:cursor-progress"
            data-testid={o.testId}
          >
            <span className="mt-[3px] inline-flex h-4 w-4 shrink-0 items-center justify-center">
              {busy === o.value ? (
                <Working />
              ) : (
                <span
                  className={cx(
                    'inline-flex h-4 w-4 items-center justify-center rounded-full border-[1.5px] transition-colors',
                    on ? 'border-ink' : 'border-[#cfcbc5] group-hover:border-ink-3',
                  )}
                  aria-hidden
                >
                  {on && <span className="h-2 w-2 rounded-full bg-ink" />}
                </span>
              )}
            </span>
            <span className="min-w-0">
              <span
                className={cx(
                  'block text-[14px]',
                  on ? 'font-medium text-ink' : 'text-ink-2 group-hover:text-ink',
                )}
              >
                {o.title}
              </span>
              <span className="mt-0.5 block text-[12.5px] leading-snug text-ink-3">{o.line}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
