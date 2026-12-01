import type { WarmPool } from '../../engine/graph';
import { cx } from '../../ui';

const OPTIONS: [WarmPool, string, string][] = [
  [
    'close',
    'Close ties',
    'Routes start with someone you have talked with, met, worked with or interact with on LinkedIn',
  ],
  ['all', 'All connections', 'Routes may start with anyone you are connected with'],
];

/**
 * The Map's choice of who may introduce the student (state/warmPool.ts): close ties only (the warm-connector pool,
 * the default) or any first-degree connection. Two flat pills, like the map's lenses.
 */
export function WarmPoolToggle({
  pool,
  onChange,
  className,
}: {
  pool: WarmPool;
  onChange: (pool: WarmPool) => void;
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Who can introduce you"
      className={cx('flex flex-wrap items-center gap-1.5', className)}
      data-testid="map-pool"
      data-pool={pool}
    >
      {OPTIONS.map(([k, label, title]) => (
        <button
          key={k}
          type="button"
          role="radio"
          aria-checked={pool === k}
          title={title}
          onClick={() => pool !== k && onChange(k)}
          className={cx(
            'h-7 px-2.5 rounded-full border text-[12px] shrink-0 whitespace-nowrap transition-colors pointer-coarse:h-11 pointer-coarse:px-3.5 pointer-coarse:text-[13px]',
            pool === k ? 'bg-ink text-white border-ink' : 'border-line text-ink-2 hover:bg-canvas-2',
          )}
          data-testid={`map-pool-${k}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
