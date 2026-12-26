import { useEffect, useRef } from 'react';
import { cx } from '../../ui';
import { usePlaying } from './motion';

/** the hero's five colors, a dark and a light string of each: one orbit has one color */
const COLORS = [
  ['#d6246e', '#f06aa6'],
  ['#23803a', '#5fb56f'],
  ['#7a35b0', '#a673d6'],
  ['#e0a417', '#f3c84b'],
  ['#2c6bb8', '#6ea3dd'],
] as const;
const STRINGS = 3;
/** an orbit's half width and half height, in a drawing 300 across */
const WIDE = 134;
const TALL = 50;

/** the same numbers every time, so the drawing never changes between visits */
const some = (n: number) => {
  const v = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return v - Math.floor(v);
};

const ORBITS = COLORS.map((pair, k) => ({
  color: pair[0],
  lean: k * 36,
  /** where its electron starts, and how many seconds one trip takes */
  from: (k * 0.38 + 0.1) % 1,
  trip: 17 + k * 2.5,
  strings: Array.from({ length: STRINGS }, (_, i) => {
    const n = k * STRINGS + i;
    return {
      n,
      color: pair[i % 2],
      rx: WIDE + (some(n) - 0.5) * 7,
      ry: TALL + (some(n + 100) - 0.5) * 7,
      lean: (some(n + 200) - 0.5) * 3,
      wide: 0.8 + some(n + 300) * 0.7,
    };
  }),
}));

/** the nucleus: a ring of six round one, packed like marbles, the last drawn on top */
const NUCLEUS = [
  ...Array.from({ length: 6 }, (_, k) => {
    const a = (k / 6) * Math.PI * 2 + 0.3;
    return { x: Math.cos(a) * 13, y: Math.sin(a) * 13, color: COLORS[(k * 2 + 1) % 5]![k % 2] };
  }),
  { x: 0, y: 0, color: COLORS[0][0] },
];

/** Where an electron is after `t` seconds, and how near it is: a little bigger on the near side of its orbit. */
function electron(o: (typeof ORBITS)[number], t: number) {
  const a = (o.from + t / o.trip) * Math.PI * 2;
  return { x: Math.cos(a) * WIDE, y: Math.sin(a) * TALL, r: 5.6 + Math.sin(a) * 1.2 };
}

/** A small atom in the hero's strings and colors, turning slowly. It rests off screen, and for less motion. Decoration only. */
export function Atom({ className }: { className?: string }) {
  const [ref, on] = usePlaying<HTMLDivElement>();
  const dots = useRef<(SVGCircleElement | null)[]>([]);
  // kept between plays, so it goes on from where it stopped
  const played = useRef(0);
  useEffect(() => {
    if (!on) return;
    let last: number | undefined;
    let frame = requestAnimationFrame(function step(now) {
      played.current += last === undefined ? 0 : Math.min(0.1, (now - last) / 1000);
      last = now;
      ORBITS.forEach((o, k) => {
        const e = electron(o, played.current);
        const dot = dots.current[k];
        dot?.setAttribute('cx', e.x.toFixed(2));
        dot?.setAttribute('cy', e.y.toFixed(2));
        dot?.setAttribute('r', e.r.toFixed(2));
      });
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [on]);
  return (
    <div ref={ref} className={cx('pointer-events-none', className)} aria-hidden data-testid="lp-atom">
      <svg
        viewBox="-150 -150 300 300"
        fill="none"
        className="lp-atom-turn h-full w-full"
        style={{ animationPlayState: on ? 'running' : 'paused' }}
        aria-hidden
      >
        {ORBITS.map((o, k) => {
          const e = electron(o, 0);
          return (
            <g key={o.lean} transform={`rotate(${o.lean})`}>
              {o.strings.map((s) => (
                <ellipse
                  key={s.n}
                  rx={s.rx}
                  ry={s.ry}
                  transform={`rotate(${s.lean})`}
                  stroke={s.color}
                  strokeWidth={s.wide}
                  opacity={0.6}
                />
              ))}
              <circle
                ref={(el) => {
                  dots.current[k] = el;
                }}
                cx={e.x}
                cy={e.y}
                r={e.r}
                fill={o.color}
                stroke="#fff"
                strokeWidth={2}
              />
            </g>
          );
        })}
        {NUCLEUS.map((n) => (
          <circle
            key={`${n.x},${n.y}`}
            cx={n.x}
            cy={n.y}
            r={9.5}
            fill={n.color}
            stroke="#fff"
            strokeWidth={1.5}
          />
        ))}
      </svg>
    </div>
  );
}
