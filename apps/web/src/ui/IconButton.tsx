/**
 * A clean symbol with nothing around it: no words, no fill, no border. The name is for screen readers and the hover.
 * Used for refresh and check-now controls across the app, so they all look and feel the same. `spinning` turns the
 * icon while the work runs.
 */
import type { LucideIcon } from 'lucide-react';
import type { ButtonHTMLAttributes } from 'react';
import { cx } from './index';

export function IconButton({
  icon: Icon,
  label,
  spinning,
  size = 16,
  className,
  ...rest
}: {
  icon: LucideIcon;
  /** what it does, read aloud and shown on hover */
  label: string;
  spinning?: boolean;
  size?: number;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={cx(
        'inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-3 transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20 disabled:cursor-default disabled:hover:text-ink-3',
        className,
      )}
    >
      <Icon
        size={size}
        strokeWidth={2}
        aria-hidden
        className={cx(spinning && 'animate-spin motion-reduce:animate-none')}
      />
    </button>
  );
}
