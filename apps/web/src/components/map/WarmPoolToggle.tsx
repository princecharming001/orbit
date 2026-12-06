import type { WarmPool } from '../../engine/graph';
import { cx } from '../../ui';

const OPTIONS: [WarmPool, string, string][] = [
  ['close', 'Close ties', 'Routes start with people you have talked with, met or worked with.'],
  ['all', 'All connections', 'Routes may start with anyone you are connected to on LinkedIn.'],
];

/**
 * The Map's choice of who may introduce the student (state/warmPool.ts): close ties only (the warm-connector pool,
 * the default) or any first-degree connection. Two flat pills, like the map's lenses. `compact` is the small pair
 * beside a heading (a company's "Best ways in"): quieter, with what each does on hover and for screen readers.
 */
export function WarmPoolToggle({
  pool,
  onChange,
  className,
  compact,
}: {
  pool: WarmPool;
  onChange: (pool: WarmPool) => void;
  className?: string;
  compact?: boolean;
}) {
  const said = OPTIONS.find(([k]) => k === pool)?.[2];
  return (
    <div className={className}>
      <div
        role="radiogroup"
        aria-label="Who can introduce you"
        className={cx('flex items-center', compact ? 'gap-0.5' : 'flex-wrap gap-1.5')}
        data-testid="map-pool"
        data-pool={pool}
      >
        {OPTIONS.map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={pool === k}
            onClick={() => pool !== k && onChange(k)}
            title={compact ? OPTIONS.find(([o]) => o === k)?.[2] : undefined}
            className={cx(
              'rounded-full border shrink-0 whitespace-nowrap transition-colors',
              compact
                ? 'h-6 px-2 text-[11.5px] pointer-coarse:h-11 pointer-coarse:px-3 pointer-coarse:text-[12.5px]'
                : 'h-7 px-2.5 text-[12px] pointer-coarse:h-11 pointer-coarse:px-3.5 pointer-coarse:text-[13px]',
              compact
                ? pool === k
                  ? 'border-line bg-canvas-2 text-ink'
                  : 'border-transparent text-ink-3 hover:text-ink'
                : pool === k
                  ? 'bg-ink text-white border-ink'
                  : 'border-line text-ink-2 hover:bg-canvas-2',
            )}
            data-testid={`map-pool-${k}`}
          >
            {label}
          </button>
        ))}
      </div>
      {/* said in words under the pills: a hover title is not there on a phone or for the keyboard */}
      <p
        className={compact ? 'sr-only' : 'mt-1.5 px-0.5 text-[12px] text-ink-3'}
        data-testid="map-pool-note"
        aria-live={compact ? 'polite' : undefined}
      >
        {said}
      </p>
    </div>
  );
}
