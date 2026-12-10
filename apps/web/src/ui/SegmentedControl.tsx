/**
 * Two to four short choices in one rounded track; the chosen one sits filled and raised. Buttons with aria-pressed, so
 * each one is a plain tab stop and a screen reader hears which is on. A choice can spin while its click is worked on
 * (`busy`), and a word on hover (`title`) carries anything longer than its label.
 */
import { cx, Working } from './index';

export type SegmentOption<T extends string> = {
  value: T;
  label: string;
  title?: string;
  disabled?: boolean;
  busy?: boolean;
  testId?: string;
};

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  label,
  title,
  className,
  'data-testid': testId,
}: {
  options: SegmentOption<T>[];
  value: T | undefined;
  onChange: (v: T) => void;
  /** what the choice is about, for a screen reader */
  label: string;
  title?: string;
  className?: string;
  'data-testid'?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      title={title}
      className={cx(
        'inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-full bg-canvas-2 p-[3px] ring-1 ring-inset ring-line-2',
        className,
      )}
      data-testid={testId}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            aria-busy={o.busy || undefined}
            disabled={o.disabled}
            title={o.title}
            onClick={() => {
              if (!on) onChange(o.value);
            }}
            className={cx(
              'inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12.5px] transition-[background-color,color,box-shadow] duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 disabled:cursor-not-allowed pointer-coarse:h-9',
              on
                ? 'bg-canvas font-medium text-ink shadow-[0_0_0_1px_rgba(0,0,0,0.05),0_1px_2px_rgba(0,0,0,0.08)]'
                : 'text-ink-3 hover:text-ink disabled:opacity-55 disabled:hover:text-ink-3',
            )}
            data-testid={o.testId}
          >
            {o.busy && <Working className="!h-3 !w-3" />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
