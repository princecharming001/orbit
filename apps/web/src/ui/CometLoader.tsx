/**
 * Orbit's own "working on it": the logo, flying. The moon goes once round its planet with a green comet tail behind
 * it, larger as it passes in front and smaller behind; the planet gives a small beat as it passes and sends out one
 * ring; then the tail is gone and, for a moment, it is the logo again. Drawn in the page (no library, no video), so
 * it is sharp at any size and has no box around it. It takes a fixed square, so nothing moves when it appears. With
 * reduced motion it is the logo with its tail out, still (styles: `.lap-*`).
 *
 * `CometLoader` is the small mark that sits beside a line of words ("Searching…"). `CometEdge` is the same comet
 * crossing the top edge of a box that is being filled again (a table whose rows stay, dimmed, while a new search
 * runs): put it inside a `relative` box.
 */
import type { CSSProperties } from 'react';
import { cx } from './index';

/**
 * The logo's orbit (components/Logo.tsx), drawn clockwise. It starts across from where the logo's moon sits, so the
 * line's own join is never under the moon at rest; the moon's place is half way along.
 */
const ORBIT = 'M5.9015 19.9044 A13 6.2 0 0 1 26.0985 12.0956 A13 6.2 0 0 1 5.9015 19.9044';
const TILT = 'rotate(-25 16 16)';
/** One lap, in the units the dashes are cut in: each dash and its gap make a lap, so the way round has no seam. */
const LAP = 100;
const MOON_AT = LAP / 2;

/**
 * The tail, longest and thinnest first: ten faint strokes, each ending where the moon is, so where they lie over each
 * other near it the tail is solid and wide, and it tapers to nothing behind.
 */
const TAIL = Array.from({ length: 10 }, (_, i) => ({ length: 42 - i * 4, width: 1.2 + i * 0.28 }));
const TAIL_OPACITY = 0.3;

export function CometLoader({
  size = 24,
  label,
  className,
  testId,
}: {
  /** how wide and tall the mark is */
  size?: number;
  /** said to a screen reader; without it the mark is decoration beside words that already say it */
  label?: string;
  className?: string;
  testId?: string;
}) {
  return (
    <svg
      viewBox="0 0 32 32"
      width={size}
      height={size}
      fill="none"
      className={cx('comet-loader inline-block shrink-0 align-middle', className)}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-testid={testId}
    >
      <circle className="lap-ring" cx="16" cy="16" r="15" stroke="var(--color-good)" strokeWidth="1.4" />
      <g transform={TILT}>
        <path className="lap-line" d={ORBIT} stroke="var(--color-ink)" strokeWidth="1.8" />
      </g>
      <circle className="lap-planet" cx="16" cy="16" r="3.6" fill="var(--color-ink)" />
      <g transform={TILT} strokeLinecap="round">
        <g className="lap-tail">
          {TAIL.map((t) => (
            <path
              key={t.length}
              d={ORBIT}
              pathLength={LAP}
              className="lap-fly"
              stroke="var(--color-good)"
              strokeWidth={t.width}
              strokeOpacity={TAIL_OPACITY}
              strokeDasharray={`${t.length} ${LAP - t.length}`}
              style={{ '--lap-from': `${t.length - MOON_AT}px` } as CSSProperties}
            />
          ))}
        </g>
        {/* the moon: a dash of no length with a round cap is a dot, and it flies the same way round */}
        <path
          d={ORBIT}
          pathLength={LAP}
          className="lap-fly lap-moon"
          stroke="var(--color-ink)"
          strokeWidth="5"
          strokeDasharray={`0.01 ${LAP - 0.01}`}
          style={{ '--lap-from': `${-MOON_AT}px` } as CSSProperties}
        />
      </g>
    </svg>
  );
}

/**
 * The comet crossing the top edge of a box, left to right, again and again while the box is being filled. It lies
 * over the edge and takes no room. Decoration: the words beside the box say what is happening.
 */
export function CometEdge({ className, testId }: { className?: string; testId?: string }) {
  return (
    <span
      className={cx('comet-edge pointer-events-none absolute inset-x-2.5 -top-px block h-[3px]', className)}
      aria-hidden
      data-testid={testId}
    >
      <span className="comet-edge-run">
        <span className="comet-edge-tail" />
        <span className="comet-edge-head" />
      </span>
    </span>
  );
}
