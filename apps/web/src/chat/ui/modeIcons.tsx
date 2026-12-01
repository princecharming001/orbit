/**
 * The marks for the chat's three modes: plain line icons in the text's own colour, drawn like the rest of the app's
 * icons (lucide, ISC). Gravity is a planet on its orbit, Nova a four-point burst, Comet a head with trailing tails
 * (lucide has no comet, so it is drawn here on the same 24 grid, stroke and round ends).
 */
import { Orbit, Sparkle } from 'lucide-react';
import type { ChatMode } from './prefs';

function Comet({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <circle cx="7" cy="17" r="3" />
      <path d="M9.5 14.5 20 4" />
      <path d="M12 18 19 11" />
      <path d="M6 12 13 5" />
    </svg>
  );
}

export function ModeIcon({
  mode,
  size = 16,
  className,
}: {
  mode: ChatMode;
  size?: number;
  className?: string;
}) {
  const props = { size, className, 'aria-hidden': true, 'data-testid': `mode-icon-${mode}` } as const;
  if (mode === 'auto') return <Orbit {...props} />;
  if (mode === 'smart') return <Sparkle {...props} />;
  return <Comet size={size} className={className} />;
}
