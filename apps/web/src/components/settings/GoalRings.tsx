/**
 * The Goals page's pictures and controls: one ring of strands per number to hit, filled as far as today has come,
 * with the round day buttons and the pills under them. Drawn in Orbit's own string look (the onboarding star's
 * strands), one colour per number with slight shades.
 */
import { Minus, Plus, X } from 'lucide-react';
import { type ReactNode, useMemo } from 'react';
import { cx } from '../../ui';

const SHADES = {
  green: ['#0f3d2e', '#1a5a43', '#2f7d5b', '#4f9a77', '#86bfa3'],
  blue: ['#173a7a', '#2553a8', '#3f73cf', '#6b97e2', '#a3c0f0'],
  gold: ['#8a5a07', '#b57a10', '#d69a2a', '#e6b95c', '#f0d494'],
  plum: ['#47246f', '#643699', '#8354bd', '#a57fd4', '#cbb3e8'],
} as const;
export type RingColour = keyof typeof SHADES;
/** The colour of each number, in the order they are listed. */
export const RING_ORDER: readonly RingColour[] = ['green', 'blue', 'gold', 'plum'];

/** The strands of one ring, as SVG paths: a grey track, and strands weaving round it as far as `frac` goes. */
export function ringPaths(
  cx: number,
  cy: number,
  r: number,
  frac: number,
  colour: RingColour,
  width: number,
  strands: number,
): { d: string; stroke: string }[] {
  const f = Math.max(0, Math.min(1, frac));
  if (f <= 0) return [];
  const out: { d: string; stroke: string }[] = [];
  const steps = Math.max(8, Math.floor(150 * f));
  for (let i = 0; i < strands; i++) {
    const ph = i * 2.399;
    const k = 5 + (i % 4);
    const amp = (width / 2) * (0.35 + (0.65 * ((i * 7) % strands)) / strands);
    const pts: string[] = [];
    for (let j = 0; j <= steps; j++) {
      const t = j / steps;
      const th = ((-90 + 360 * f * t) * Math.PI) / 180;
      // an unfinished ring draws its strands together at both ends, so it reads as a band, not loose threads
      const pin = f < 1 ? Math.min(1, Math.min(t, 1 - t) * 9 + 0.12) : 1;
      const rr = r + amp * pin * Math.sin(k * th + ph);
      pts.push(`${(cx + rr * Math.cos(th)).toFixed(1)} ${(cy + rr * Math.sin(th)).toFixed(1)}`);
    }
    out.push({ d: `M${pts.join('L')}`, stroke: SHADES[colour][i % 5]! });
  }
  return out;
}

function Ring({
  cx,
  cy,
  r,
  frac,
  colour,
  width,
  strands,
}: {
  cx: number;
  cy: number;
  r: number;
  frac: number;
  colour: RingColour;
  width: number;
  strands: number;
}) {
  const paths = useMemo(
    () => ringPaths(cx, cy, r, frac, colour, width, strands),
    [cx, cy, r, frac, colour, width, strands],
  );
  return (
    <g>
      <circle cx={cx} cy={cy} r={r} fill="none" stroke="#efece8" strokeWidth={width + 3} />
      {paths.map((p, i) => (
        <path
          key={i}
          d={p.d}
          fill="none"
          stroke={p.stroke}
          strokeWidth={width > 8 ? 1.15 : 1}
          strokeLinecap="round"
        />
      ))}
    </g>
  );
}

/** The big rings, one inside the other, with what they are about in the middle. */
export function GoalRingsPicture({ rings, label }: { rings: { frac: number }[]; label: string }) {
  const radii = [142, 117, 92, 67];
  return (
    <div className="relative size-[300px] shrink-0" data-testid="goal-rings">
      <svg aria-hidden="true" viewBox="0 0 320 320" className="size-full">
        {rings.slice(0, 4).map((g, i) => (
          <Ring
            key={i}
            cx={160}
            cy={160}
            r={radii[i]!}
            frac={g.frac}
            colour={RING_ORDER[i]!}
            width={14}
            strands={18}
          />
        ))}
      </svg>
      <div className="absolute inset-0 flex items-center justify-center text-[18px] font-semibold tracking-[-0.02em] text-ink">
        {label}
      </div>
    </div>
  );
}

const roundButton =
  'size-8 shrink-0 inline-flex items-center justify-center rounded-full bg-white text-ink-3 shadow-[0_0_0_1px_#dedad5] transition-colors hover:text-ink disabled:opacity-40 disabled:hover:text-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30';

/** One number to hit: its small ring, its name and how often, and minus and plus. */
export function GoalNumberRow({
  name,
  per,
  n,
  most,
  frac,
  index,
  did,
  of,
  onChange,
  last,
}: {
  name: string;
  per: 'day' | 'week';
  n: number;
  most: number;
  frac: number;
  index: number;
  did?: number;
  of?: number;
  onChange: (n: number) => void;
  last: boolean;
}) {
  return (
    <div
      className={cx('flex min-h-[64px] items-center', !last && 'border-b border-line-2')}
      data-testid="goal-number"
    >
      <svg aria-hidden="true" viewBox="0 0 34 34" className="mr-3.5 size-[30px] shrink-0">
        <Ring cx={17} cy={17} r={12} frac={frac} colour={RING_ORDER[index % 4]!} width={5} strands={9} />
      </svg>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium tracking-[-0.01em] text-ink">{name}</span>
        <span
          className="block text-[14px] text-ink-3"
          title={of !== undefined ? `${did ?? 0} of ${of} so far` : undefined}
        >
          {per === 'day' ? 'a day' : 'a week'}
        </span>
      </span>
      <span className="flex shrink-0 items-center">
        <button
          type="button"
          className={roundButton}
          aria-label={`Fewer ${name.toLowerCase()}`}
          disabled={n <= 1}
          onClick={() => onChange(n - 1)}
          data-testid="goal-number-less"
        >
          <Minus size={15} strokeWidth={1.8} />
        </button>
        <b
          className="w-11 text-center text-[18px] font-medium tracking-[-0.03em] tabular-nums text-ink"
          data-testid="goal-number-value"
        >
          {n}
        </b>
        <button
          type="button"
          className={roundButton}
          aria-label={`More ${name.toLowerCase()}`}
          disabled={n >= most}
          onClick={() => onChange(n + 1)}
          data-testid="goal-number-more"
        >
          <Plus size={15} strokeWidth={1.8} />
        </button>
      </span>
    </div>
  );
}

/** A section of the page: its name, then what is in it. */
export function GoalSection({
  title,
  children,
  id,
  testId,
}: {
  title: string;
  children: ReactNode;
  id?: string;
  testId?: string;
}) {
  return (
    <section id={id} className="mt-9" data-testid={testId}>
      <h2 className="mb-3.5 text-[15px] font-semibold leading-6 text-ink">{title}</h2>
      {children}
    </section>
  );
}

const DAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** The seven days, round buttons, the picked ones filled. */
export function DayDots({ days, onToggle }: { days: number[]; onToggle: (day: number) => void }) {
  return (
    <div role="group" aria-label="Days" className="flex gap-2.5">
      {DAY_LETTERS.map((d, i) => {
        const on = days.includes(i);
        return (
          <button
            key={i}
            type="button"
            aria-pressed={on}
            aria-label={DAY_NAMES[i]}
            onClick={() => onToggle(i)}
            className={cx(
              'size-10 rounded-full text-[14px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30',
              on ? 'bg-accent text-white' : 'bg-white text-ink-3 shadow-[0_0_0_1px_#dedad5] hover:text-ink',
            )}
            data-testid={`goal-day-${i}`}
          >
            {d}
          </button>
        );
      })}
    </div>
  );
}

/** A round pill to switch on and off. */
export function GoalPill({
  on,
  children,
  onClick,
  onRemove,
  testId,
  title,
}: {
  on: boolean;
  children: ReactNode;
  onClick: () => void;
  /** a pill that is the student's own (a place they typed) can go altogether */
  onRemove?: () => void;
  testId?: string;
  title?: string;
}) {
  return (
    <span className="group relative inline-flex">
      <button
        type="button"
        aria-pressed={on}
        onClick={onClick}
        title={title}
        className={cx(
          'h-10 rounded-full px-4 text-[14px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30',
          on ? 'bg-accent text-white' : 'bg-white text-ink-2 shadow-[0_0_0_1px_#dedad5] hover:text-ink',
        )}
        data-testid={testId}
      >
        {children}
      </button>
      {onRemove ? (
        <button
          type="button"
          aria-label={`Remove ${typeof children === 'string' ? children : ''}`.trim()}
          onClick={onRemove}
          className="absolute -right-1.5 -top-1.5 hidden size-5 items-center justify-center rounded-full bg-white text-ink-3 shadow-[0_0_0_1px_#dedad5] hover:text-bad group-hover:inline-flex focus-visible:inline-flex"
        >
          <X size={11} />
        </button>
      ) : null}
    </span>
  );
}

export function GoalPills({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2.5">
      {children}
    </div>
  );
}
