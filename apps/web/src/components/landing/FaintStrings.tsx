import { cx } from '../../ui';
import { usePlaying } from './motion';

/** the hero's colors from the inside out, a light and a dark string of each */
const COLORS = [
  ['#d6246e', '#f06aa6'],
  ['#23803a', '#5fb56f'],
  ['#7a35b0', '#a673d6'],
  ['#e0a417', '#f3c84b'],
  ['#2c6bb8', '#6ea3dd'],
];
const EACH = 9;

/** the same numbers every time, so the drawing never changes between visits */
const some = (n: number) => {
  const v = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return v - Math.floor(v);
};

/** One string: an arc of a slightly squashed circle, a little off the middle. */
const STRINGS = COLORS.flatMap((pair, ring) =>
  Array.from({ length: EACH }, (_, i) => {
    const n = ring * EACH + i;
    const r = 242 + ring * 46 + (some(n) - 0.5) * 20;
    return {
      n,
      color: pair[i % 2],
      rx: r,
      ry: r * (0.975 + some(n + 100) * 0.05),
      x: 450 + (some(n + 200) - 0.5) * 12,
      y: 450 + (some(n + 300) - 0.5) * 12,
      turn: some(n + 400) * 360,
      part: 45 + some(n + 500) * 50,
      wide: 0.7 + some(n + 600) * 0.7,
    };
  }),
);

/** The hero's circles again, faint, still thin, and turning very slowly behind a heading. Decoration only. */
export function FaintStrings({ className }: { className?: string }) {
  const [ref, on] = usePlaying<HTMLDivElement>();
  return (
    <div
      ref={ref}
      className={cx('pointer-events-none', className)}
      aria-hidden
      data-testid="lp-faint-strings"
    >
      <svg
        viewBox="0 0 900 900"
        fill="none"
        className="lp-faint-turn h-full w-full"
        style={{ animationPlayState: on ? 'running' : 'paused' }}
        aria-hidden
      >
        {STRINGS.map((s) => (
          <ellipse
            key={s.n}
            cx={s.x}
            cy={s.y}
            rx={s.rx}
            ry={s.ry}
            transform={`rotate(${s.turn} 450 450)`}
            stroke={s.color}
            strokeWidth={s.wide}
            strokeLinecap="round"
            pathLength={100}
            strokeDasharray={`${s.part} 100`}
          />
        ))}
      </svg>
    </div>
  );
}
