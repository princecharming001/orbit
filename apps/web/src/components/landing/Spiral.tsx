import { useEffect, useRef } from 'react';
import { cx } from '../../ui';
import { usePlaying } from './motion';

/** the hero's five colors from the middle out, a dark and a light string of each */
const COLORS = [
  ['#d6246e', '#f06aa6'],
  ['#23803a', '#5fb56f'],
  ['#7a35b0', '#a673d6'],
  ['#e0a417', '#f3c84b'],
  ['#2c6bb8', '#6ea3dd'],
] as const;
const RINGS = 40;
/** the widest ring's half width, in a drawing 300 across, and how small the smallest is beside it */
const WIDE = 146;
const SMALLEST = 0.36;
/** seconds for one trip round, and for the rings to wind up and let go again */
const TRIP = 150;
const WIND = 48;

const RINGS_DRAWN = Array.from({ length: RINGS }, (_, i) => {
  const out = i / (RINGS - 1);
  const rx = WIDE * (SMALLEST + (1 - SMALLEST) * out);
  return {
    i,
    rx,
    // rounder toward the middle, where the words are
    ry: rx * (0.86 - 0.1 * out),
    color: COLORS[Math.min(4, Math.floor(out * 5))]![i % 2],
    wide: i % 3 ? 0.6 : 0.95,
  };
});

/** How far ring `i` is turned after `t` seconds: each a little more than the one inside it, which draws the spiral. */
const turned = (i: number, t: number) =>
  (t / TRIP) * 360 + i * (5.2 + 1.8 * Math.sin((t / WIND) * Math.PI * 2));

/**
 * Thin rings of the hero's strings, one inside the other and each turned a little further, so together they spiral.
 * They turn slowly and wind and unwind as they go. It lies faintly under words; it rests off screen and for less
 * motion. Decoration only.
 */
export function Spiral({ className }: { className?: string }) {
  const [ref, on] = usePlaying<HTMLDivElement>();
  const rings = useRef<(SVGEllipseElement | null)[]>([]);
  // kept between plays, so it goes on from where it stopped
  const played = useRef(0);
  useEffect(() => {
    if (!on) return;
    let last: number | undefined;
    let frame = requestAnimationFrame(function step(now) {
      played.current += last === undefined ? 0 : Math.min(0.1, (now - last) / 1000);
      last = now;
      for (const { i } of RINGS_DRAWN)
        rings.current[i]?.setAttribute('transform', `rotate(${turned(i, played.current).toFixed(2)})`);
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [on]);
  return (
    <div ref={ref} className={cx('pointer-events-none', className)} aria-hidden data-testid="lp-spiral">
      <svg viewBox="-150 -150 300 300" fill="none" className="h-full w-full" aria-hidden>
        {RINGS_DRAWN.map((r) => (
          <ellipse
            key={r.i}
            ref={(el) => {
              rings.current[r.i] = el;
            }}
            rx={r.rx}
            ry={r.ry}
            transform={`rotate(${turned(r.i, 0)})`}
            stroke={r.color}
            strokeWidth={r.wide}
          />
        ))}
      </svg>
    </div>
  );
}
