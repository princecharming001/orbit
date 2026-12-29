/** The personal ELO as a line to move along: the morning brief's two weeks, and the Profile page's four months. */
import { type EloDay, eloItemLabel } from '@orbit/core/profile';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { cx } from '../ui';

export const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0');

/** The shades of green that split a gain by what earned it, biggest first: the same order everywhere in the brief. */
export const ELO_SHADES = ['#2f7d5b', '#6fae8c', '#b4d6c2', '#d3e6da'];

/** "Wed, Sep 23" from a local YYYY-MM-DD. */
export function dayLabel(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) return day;
  return new Date(y, m - 1, d).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

/**
 * The score day by day, as a line that draws itself. Move along it (mouse or finger): a dot follows the line and a small
 * card says the day, the score that night, the change and what earned it.
 */
export function EloChart({
  days: pts,
  over,
  footer,
  className,
  testId,
}: {
  days: EloDay[];
  /** the time it covers, for a screen reader: "the last two weeks" */
  over: string;
  /** what stands under the line; the first day and "Today" without it */
  footer?: ReactNode;
  /** the height of the line */
  className?: string;
  testId: string;
}) {
  const [hover, setHover] = useState<number>();
  const box = useRef<HTMLDivElement>(null);
  // drawn at its real size, so the line keeps one width and draws itself evenly end to end
  const [size, setSize] = useState({ w: 480, h: 200 });
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth || 480, h: el.clientHeight || 200 }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const vals = pts.map((d) => d.elo);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const span = Math.max(8, hi - lo);
  const n = pts.length;
  const pad = 6;
  const px = (i: number) => (n === 1 ? size.w : pad + (i / (n - 1)) * (size.w - pad * 2));
  const py = (v: number) => size.h - 4 - ((v - lo) / span) * (size.h - 16);
  const x = (i: number) => (px(i) / size.w) * 100;
  const y = (v: number) => (py(v) / size.h) * 100;
  const line = pts.map((d, i) => `${i ? 'L' : 'M'}${px(i).toFixed(1)},${py(d.elo).toFixed(1)}`).join(' ');
  const area = `${line} L${px(n - 1).toFixed(1)},${size.h} L${px(0).toFixed(1)},${size.h} Z`;
  const at = (clientX: number) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || n < 2) return;
    setHover(
      Math.max(0, Math.min(n - 1, Math.round(((clientX - r.left - pad) / (r.width - pad * 2)) * (n - 1)))),
    );
  };
  const shown = hover ?? n - 1;
  const day = pts[shown]!;
  const right = x(shown) > 55;
  return (
    <div>
      <div
        ref={box}
        className={cx('relative touch-pan-y cursor-crosshair', className)}
        data-testid={testId}
        onPointerMove={(e) => at(e.clientX)}
        onPointerDown={(e) => at(e.clientX)}
        onPointerLeave={() => setHover(undefined)}
        role="img"
        aria-label={`ELO over ${over}, from ${pts[0]?.elo} to ${day.elo}`}
      >
        <svg
          viewBox={`0 0 ${size.w} ${size.h}`}
          className="absolute inset-0 w-full h-full overflow-visible"
          aria-hidden
        >
          <path d={area} fill="color-mix(in srgb, var(--color-accent) 5%, transparent)" className="mb-fade" />
          <path
            d={line}
            fill="none"
            stroke="var(--color-accent)"
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
            pathLength={1}
            className="mb-draw"
          />
        </svg>
        {hover !== undefined && (
          <span
            className="absolute top-0 bottom-0 border-l border-dashed border-ink/20 pointer-events-none"
            style={{ left: `${x(hover)}%` }}
            aria-hidden
          />
        )}
        {/* the dot is drawn in HTML so it stays round however wide the line is */}
        <span
          className={cx(
            'absolute -translate-x-1/2 -translate-y-1/2 rounded-full pointer-events-none',
            hover === undefined
              ? 'w-[9px] h-[9px] bg-accent'
              : 'w-3 h-3 bg-canvas border-[2.5px] border-accent',
          )}
          style={{ left: `${x(shown)}%`, top: `${y(day.elo)}%` }}
          aria-hidden
        />
        {hover !== undefined && (
          <div
            className="absolute w-[184px] rounded-[12px] border border-line-2 bg-canvas shadow-[0_8px_24px_rgba(0,0,0,0.10)] px-3 py-2.5 text-[12.5px] pointer-events-none"
            style={{
              left: right ? `calc(${x(hover)}% - 198px)` : `calc(${x(hover)}% + 14px)`,
              top: `clamp(0px, calc(${y(day.elo)}% - 44px), calc(100% - 120px))`,
            }}
            data-testid={`${testId}-tip`}
          >
            <div className="text-[11.5px] text-ink-3">{dayLabel(day.day)}</div>
            <div className="flex items-baseline gap-1.5 mt-0.5">
              <span className="text-[17px] font-medium tabular tracking-[-0.01em]">{day.elo}</span>
              <span className="text-[11.5px] text-ink-3">ELO</span>
              <span
                className={cx(
                  'ml-auto font-medium tabular',
                  day.delta > 0 ? 'text-good' : day.delta < 0 ? 'text-bad' : 'text-ink-3',
                )}
              >
                {day.delta === 0 ? 'Even' : signed(day.delta)}
              </span>
            </div>
            {day.items.length > 0 && (
              <ul className="mt-2 pt-2 border-t border-line-2 flex flex-col gap-1">
                {day.items.map((it, k) => (
                  <li key={it.kind} className="flex items-center gap-2">
                    <span
                      className="w-[7px] h-[7px] rounded-full shrink-0"
                      style={{
                        background:
                          it.points > 0
                            ? ELO_SHADES[Math.min(k, 3)]
                            : it.points < 0
                              ? 'var(--color-bad)'
                              : 'var(--color-ink-3)',
                      }}
                    />
                    <span className="text-ink-2 truncate">{eloItemLabel(it)}</span>
                    <span className="ml-auto font-medium tabular">{signed(it.points)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
      {footer ?? (
        <div className="flex justify-between mt-1.5 text-[11.5px] text-ink-3">
          <span>{pts[0] ? dayLabel(pts[0].day) : ''}</span>
          <span>Today</span>
        </div>
      )}
    </div>
  );
}
