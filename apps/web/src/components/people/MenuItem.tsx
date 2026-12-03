/** One line in a person's More menu: what it does, and under it in quiet words what that means (audit PL-35). */
import { cx } from '../../ui';

export function MenuItem({
  label,
  hint,
  onClick,
  title,
  testId,
  danger,
}: {
  label: string;
  hint?: string;
  onClick: () => void;
  title?: string;
  testId?: string;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className="block w-full rounded-md px-2.5 py-1.5 text-left hover:bg-canvas-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
      data-testid={testId}
    >
      <span className={cx('block text-[13px] font-medium', danger ? 'text-bad' : 'text-ink')}>{label}</span>
      {hint && <span className="block text-[12px] leading-snug text-ink-3">{hint}</span>}
    </button>
  );
}
