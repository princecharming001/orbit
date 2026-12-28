/**
 * Your progress: connections as a line, the people talked with as a dot each, messages as a bar a week. Three kinds
 * of graph for three kinds of number. Moving along one puts that month's (or week's) number in place of the total.
 */
import { dateText } from '@orbit/core';
import type { Progress } from '@orbit/core/profile';
import { type PointerEvent, type ReactNode, useState } from 'react';
import { useWidth } from './useWidth';

const fmt = new Intl.NumberFormat('en-US');
const INK = '#0f3d2e';
const DIM = '#dcd8d2';
const month = (m: string, style: 'short' | 'long') =>
  dateText(new Date(`${m}-15T12:00:00`), 'en-US', { month: style });

export function Growth({ progress: p }: { progress: Progress }) {
  const last = p.months.length - 1;
  return (
    <div className="grid grid-cols-1 @[36rem]:grid-cols-2 gap-x-10 gap-y-12" data-testid="growth">
      <Graph
        label="Connections"
        testId="growth-people"
        total={p.people[last]!}
        gain={p.people[last]! - p.people[0]!}
        height={92}
        say={(i) => [p.people[i]!, i === last ? 'Today' : `End of ${month(p.months[i]!, 'long')}`]}
        draw={(w, h) => line(p.people, w, h)}
        axis={(w) => <Months months={p.months} width={w} at={(i, W) => 4 + (i / last) * (W - 8)} />}
      />
      <Graph
        label="Talked with"
        testId="growth-talked"
        total={p.talked[last]!}
        gain={p.talked[last]! - p.talked[0]!}
        height={92}
        say={(i) =>
          i
            ? [p.talked[i]! - p.talked[i - 1]!, `New in ${month(p.months[i]!, 'long')}`]
            : [p.talked[0]!, `By the end of ${month(p.months[0]!, 'long')}`]
        }
        draw={(w, h) => dots(p.talked, w, h)}
      />
      <Graph
        label="Messages sent"
        testId="growth-sent"
        total={p.sent}
        height={120}
        className="@[36rem]:col-span-2"
        say={(i) => [
          p.weeks[i]!.count,
          `Week of ${dateText(new Date(`${p.weeks[i]!.start}T12:00:00`), 'en-US', { month: 'long', day: 'numeric' })}`,
        ]}
        draw={(w, h) =>
          bars(
            p.weeks.map((x) => x.count),
            w,
            h,
          )
        }
      />
    </div>
  );
}

interface Drawing {
  /** which point the pointer is on */
  hit: (x: number, y: number) => number;
  svg: (on: number | undefined) => ReactNode;
}

function Graph({
  label,
  total,
  gain,
  height,
  say,
  draw,
  axis,
  className,
  testId,
}: {
  label: string;
  total: number;
  gain?: number;
  height: number;
  say: (i: number) => [number, string];
  draw: (w: number, h: number) => Drawing;
  axis?: (w: number) => ReactNode;
  className?: string;
  testId: string;
}) {
  const [ref, w] = useWidth<HTMLDivElement>(330);
  const [on, setOn] = useState<number>();
  const d = draw(w, height);
  const said = on === undefined ? undefined : say(on);
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setOn(d.hit(Math.max(0, Math.min(r.width - 0.01, e.clientX - r.left)), e.clientY - r.top));
  };
  return (
    <div className={className} data-testid={testId}>
      <BigNumber value={fmt.format(said ? said[0] : total)} gain={said ? undefined : gain} />
      <div className="mt-[5px] text-[16px] text-ink-2">{said ? said[1] : label}</div>
      <div
        ref={ref}
        className="mt-[18px] cursor-crosshair touch-pan-y"
        style={{ height }}
        onPointerMove={move}
        onPointerDown={move}
        onPointerLeave={() => setOn(undefined)}
        role="img"
        aria-label={`${label} over the last year, ${fmt.format(total)} now`}
      >
        <svg viewBox={`0 0 ${w} ${height}`} className="block h-full w-full overflow-visible" aria-hidden>
          {d.svg(on)}
        </svg>
      </div>
      {axis?.(w)}
    </div>
  );
}

export function BigNumber({ value, gain }: { value: string; gain?: number }) {
  return (
    <div className="flex items-baseline gap-2.5 tabular-nums">
      <span className="text-[38px] font-medium leading-[1.05] tracking-[-0.045em] text-ink">{value}</span>
      {!!gain && gain > 0 && <span className="text-[15px] font-medium text-good">+{fmt.format(gain)}</span>}
    </div>
  );
}

function Months({
  months,
  width,
  at,
}: {
  months: string[];
  width: number;
  at: (i: number, w: number) => number;
}) {
  return (
    <div className="relative mt-2.5 h-[18px] text-[13px] text-ink-3" aria-hidden>
      {months.map((m, i) =>
        // every third month and the last: room for each to be read
        i % 3 === 0 || i === months.length - 1 ? (
          <span
            key={m}
            className="absolute"
            style={
              i === months.length - 1
                ? { right: 0 }
                : i === 0
                  ? { left: 0 }
                  : { left: at(i, width), transform: 'translateX(-50%)' }
            }
          >
            {month(m, 'short')}
          </span>
        ) : null,
      )}
    </div>
  );
}

function line(a: number[], w: number, h: number): Drawing {
  const n = a.length;
  const lo = Math.min(...a);
  const span = Math.max(1, Math.max(...a) - lo);
  const x = (i: number) => 4 + (i / (n - 1)) * (w - 8);
  const y = (v: number) => h - 3 - ((v - lo) / span) * (h - 10);
  const d = a.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  return {
    hit: (X) => Math.max(0, Math.min(n - 1, Math.round(((X - 4) / (w - 8)) * (n - 1)))),
    svg: (on) => {
      const i = on ?? n - 1;
      return (
        <>
          <path d={`${d} L${x(n - 1)},${h} L${x(0)},${h}Z`} fill={INK} opacity={0.05} />
          {on !== undefined && (
            <path d={`M${x(i)},0V${h}`} stroke="#0a0a0a" strokeOpacity={0.2} strokeDasharray="3 3" />
          )}
          <path
            d={d}
            fill="none"
            stroke={INK}
            strokeWidth={2.2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          <circle cx={x(i)} cy={y(a[i]!)} r={4.5} fill={INK} />
        </>
      );
    },
  };
}

/** One dot a person, in the order they were first talked with; the darker ones are this year's (or that month's). */
function dots(a: number[], w: number, h: number): Drawing {
  const n = a[a.length - 1]!;
  if (!n) return { hit: () => 0, svg: () => <path d={`M0 ${h - 1}H${w}`} stroke={DIM} strokeWidth={1.5} /> };
  let rows = 1;
  while ((w / Math.ceil(n / rows)) * rows < h && rows < 40) rows++;
  rows = Math.max(1, rows - 1);
  // a handful of people is a short row of small dots, not three big ones
  let step = w / Math.ceil(n / rows);
  if (step > 22) {
    step = 22;
    rows = Math.min(4, Math.max(1, Math.ceil(n / Math.floor(w / step))));
  }
  const y0 = (h - step * rows) / 2 + step / 2;
  const some = (from: number, to: number, color: string) => {
    if (to <= from) return null;
    let d = '';
    for (let i = from; i < to; i++)
      d += `M${(Math.floor(i / rows) * step + step / 2).toFixed(1)} ${(y0 + (i % rows) * step).toFixed(1)}h0`;
    return <path d={d} stroke={color} strokeWidth={step * 0.66} strokeLinecap="round" />;
  };
  return {
    hit: (X, Y) => {
      const row = Math.max(0, Math.min(rows - 1, Math.floor((Y - y0) / step + 0.5)));
      const p = Math.min(n - 1, Math.floor(X / step) * rows + row);
      return a.findIndex((v) => p < v);
    },
    svg: (on) => {
      const from = on === undefined ? a[0]! : on ? a[on - 1]! : 0;
      const to = on === undefined ? n : a[on]!;
      return (
        <>
          {some(0, from, DIM)}
          {some(from, to, INK)}
          {some(to, n, DIM)}
        </>
      );
    },
  };
}

function bars(a: number[], w: number, h: number): Drawing {
  const n = a.length;
  const top = Math.max(1, ...a);
  const wide = (w / n) * 0.6;
  const best = a.indexOf(Math.max(...a));
  return {
    hit: (X) => Math.max(0, Math.min(n - 1, Math.floor((X / w) * n))),
    svg: (on) =>
      a.map((v, i) => {
        const tall = Math.max(3, (v / top) * h);
        return (
          <rect
            key={i}
            x={(i * w) / n}
            y={h - tall}
            width={wide}
            height={tall}
            rx={Math.min(wide / 2, 3)}
            fill={(on === undefined ? v > 0 && i === best : i === on) ? INK : DIM}
          />
        );
      }),
  };
}
