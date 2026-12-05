/**
 * Orbit's own "working on it": a comet going round a thin orbit, the logo's tilted ring, with a soft tail behind it.
 * Flat, in ink and green, drawn in the page (no library, no image). It takes a fixed box, so nothing moves when it
 * appears. With reduced motion the comet rests on its orbit and nothing moves (styles: `.comet-*`).
 *
 * `CometLoader` is the small mark that sits beside a line of words ("Searching your network…"). `CometEdge` is the
 * same comet crossing the top edge of a box that is being filled again (a table whose rows stay, dimmed, while a new
 * search runs): put it inside a `relative` box.
 */
import type { CSSProperties } from 'react';
import { cx } from './index';

/** The orbit's length, in the units the dashes are cut in. */
const ORBIT = 100;

/** The tail, longest and faintest first: each ends where the comet's head is, so together they fade out behind it. */
const TAIL: { length: number; width: number; opacity: number }[] = [
  { length: 34, width: 1.4, opacity: 0.22 },
  { length: 20, width: 1.8, opacity: 0.45 },
  { length: 9, width: 2.2, opacity: 0.9 },
];

export function CometLoader({
  size = 20,
  label,
  className,
  testId,
}: {
  size?: number;
  /** said to a screen reader; without it the mark is decoration beside words that already say it */
  label?: string;
  className?: string;
  testId?: string;
}) {
  const ring = { cx: 16, cy: 16, rx: 13, ry: 6.2, transform: 'rotate(-25 16 16)', fill: 'none' };
  return (
    <svg
      viewBox="0 0 32 32"
      width={size}
      height={size}
      className={cx('comet-loader inline-block shrink-0 align-middle', className)}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-testid={testId}
    >
      <ellipse {...ring} stroke="var(--color-line)" strokeWidth={1.4} />
      {TAIL.map((t) => (
        <ellipse
          key={t.length}
          {...ring}
          pathLength={ORBIT}
          className="comet-orbit"
          stroke="var(--color-good)"
          strokeWidth={t.width}
          strokeOpacity={t.opacity}
          strokeLinecap="round"
          strokeDasharray={`${t.length} ${ORBIT - t.length}`}
          style={{ '--comet-from': `${t.length}px` } as CSSProperties}
        />
      ))}
      {/* the head: a dash of no length with a round cap is a dot, and it rides the same orbit */}
      <ellipse
        {...ring}
        pathLength={ORBIT}
        className="comet-orbit"
        stroke="var(--color-ink)"
        strokeWidth={4}
        strokeLinecap="round"
        strokeDasharray={`0.01 ${ORBIT - 0.01}`}
        style={{ '--comet-from': '0px' } as CSSProperties}
      />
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
