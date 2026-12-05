/**
 * Orbit's own "working on it": a comet flying along a thin arc, a soft green tail behind an ink head, again and
 * again. Flat, drawn in the page (no library, no image). It takes a fixed box, so nothing moves when it appears. With
 * reduced motion the comet rests part of the way along its arc and nothing moves (styles: `.comet-*`).
 *
 * `CometLoader` is the small mark that sits beside a line of words ("Searching…"). `CometEdge` is the same comet
 * crossing the top edge of a box that is being filled again (a table whose rows stay, dimmed, while a new search
 * runs): put it inside a `relative` box.
 */
import type { CSSProperties } from 'react';
import { cx } from './index';

/** The arc the comet flies: low at both ends, in a box twice as wide as it is tall. */
const ARC = 'M2 13.5 C9 2.5, 23 2.5, 30 13.5';
/** The arc's length, in the units the dashes are cut in. */
const LENGTH = 100;
/** A gap longer than the flight, so no dash comes round again while the comet is in view. */
const GAP = 300;

/** The tail, longest and faintest first: each ends where the comet's head is, so together they fade out behind it. */
const TAIL: { length: number; opacity: number }[] = [
  { length: 40, opacity: 0.16 },
  { length: 28, opacity: 0.3 },
  { length: 17, opacity: 0.5 },
  { length: 8, opacity: 0.9 },
];

export function CometLoader({
  size = 28,
  label,
  className,
  testId,
}: {
  /** how wide the mark is; it is half as tall */
  size?: number;
  /** said to a screen reader; without it the mark is decoration beside words that already say it */
  label?: string;
  className?: string;
  testId?: string;
}) {
  const line = { d: ARC, fill: 'none', strokeLinecap: 'round' as const };
  return (
    <svg
      viewBox="0 0 32 16"
      width={size}
      height={size / 2}
      className={cx('comet-loader inline-block shrink-0 align-middle', className)}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-testid={testId}
    >
      <path {...line} stroke="var(--color-line)" strokeWidth={1.2} />
      {TAIL.map((t) => (
        <path
          key={t.length}
          {...line}
          pathLength={LENGTH}
          className="comet-arc"
          stroke="var(--color-good)"
          strokeWidth={2}
          strokeOpacity={t.opacity}
          strokeDasharray={`${t.length} ${GAP}`}
          style={{ '--comet-from': `${t.length}px` } as CSSProperties}
        />
      ))}
      {/* the head: a dash of no length with a round cap is a dot, and it flies the same arc */}
      <path
        {...line}
        pathLength={LENGTH}
        className="comet-arc"
        stroke="var(--color-ink)"
        strokeWidth={4}
        strokeDasharray={`0.01 ${GAP}`}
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
