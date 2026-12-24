/**
 * Orbit's own "working on it": the logo in fine lines and dark green, its moon going round and round. It moves the
 * way a thing on a tilted ring does, quick across the front and the back and slow at the ends, a little larger in
 * front and smaller behind, with one long tail that fades out. Nothing else moves. Drawn in the page (no library, no
 * video), so it is sharp at any size. It takes a fixed square, so nothing shifts when it appears. With reduced motion
 * the moon stands where the logo has it, its tail behind it (styles: `.lap-*`).
 *
 * It sits beside a line of words ("Searching…"), which say what is happening.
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
 * The tail, longest and finest first: many faint strokes, each ending where the moon is, so they build up towards it.
 * No single one can be seen, and the tail fades out smoothly behind.
 */
const STROKES = 20;
const TAIL = Array.from({ length: STROKES }, (_, i) => {
  const near = (i + 1) / STROKES;
  return { length: 46 * (1 - near) + 3, width: 0.7 + 1.5 * near };
});
const TAIL_OPACITY = 0.11;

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
      <g transform={TILT} stroke="var(--color-accent)">
        <path className="lap-line" d={ORBIT} strokeWidth="1" strokeOpacity="0.2" />
        {TAIL.map((t) => (
          <path
            key={t.length}
            d={ORBIT}
            pathLength={LAP}
            className="lap-fly"
            strokeWidth={t.width}
            strokeOpacity={TAIL_OPACITY}
            strokeDasharray={`${t.length} ${LAP - t.length}`}
            style={{ '--lap-from': `${t.length - MOON_AT}px` } as CSSProperties}
          />
        ))}
        {/* the moon: a dash of no length with a round cap is a dot, and it flies the same way round */}
        <path
          d={ORBIT}
          pathLength={LAP}
          className="lap-fly lap-moon"
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={`0.01 ${LAP - 0.01}`}
          style={{ '--lap-from': `${-MOON_AT}px` } as CSSProperties}
        />
      </g>
      <circle className="lap-planet" cx="16" cy="16" r="3.2" fill="var(--color-accent)" />
    </svg>
  );
}
