import { useState } from 'react';
import { type Day, speedNumbers, type Tally, within } from '../../lib/speed';

const GROUPS: { title: string; rows: (name: string) => string | undefined }[] = [
  { title: 'Presses', rows: (n) => (n === 'press' ? 'Any press or key' : undefined) },
  { title: 'Opening Orbit', rows: (n) => after(n, 'open, ') },
  { title: 'Page changes', rows: (n) => after(n, 'page ') },
  { title: 'Freezes, by what ran', rows: (n) => (n === 'freeze' ? 'Not known' : after(n, 'freeze ')) },
  { title: 'Server calls', rows: (n) => after(n, 'call ') },
];
/** the rows a group shows before the rest is only counted */
const MOST_ROWS = 12;

function after(name: string, start: string): string | undefined {
  if (!name.startsWith(start)) return undefined;
  const rest = name.slice(start.length);
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

const time = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

/**
 * How fast Orbit answered in this browser over the last week (lib/speed.ts), for the owner. Read once as it opens:
 * the numbers move while the page is looked at, and a table that moves cannot be read.
 */
export function SpeedRows() {
  const [numbers] = useState<Day>(() => speedNumbers());
  const groups = GROUPS.map((g) => ({
    title: g.title,
    rows: Object.entries(numbers)
      .flatMap(([name, t]) => {
        const label = g.rows(name);
        return label ? [{ label, t }] : [];
      })
      .sort((a, b) => within(b.t, 0.95) - within(a.t, 0.95)),
  })).filter((g) => g.rows.length);
  return (
    <section className="mt-10" data-testid="launch-speed">
      <h3 className="text-[15px] font-medium text-ink">Speed</h3>
      <p className="mt-1 max-w-[60ch] text-[13px] text-ink-3">
        How fast Orbit answered you in this browser over the last 7 days. Times are rounded, and nothing here
        leaves this browser.
      </p>
      {!groups.length && (
        <p className="mt-4 text-[13px] text-ink-3">Nothing yet. Use Orbit for a minute and come back.</p>
      )}
      {groups.map((g) => (
        <table key={g.title} className="mt-5 w-full table-fixed text-[13px] tabular-nums">
          <thead>
            <tr className="text-left text-ink-3">
              <th className="py-2 pr-3 font-medium text-ink">{g.title}</th>
              <th className="w-[15%] py-2 text-right font-normal">Times</th>
              <th className="w-[19%] py-2 text-right font-normal">Under 100 ms</th>
              <th className="w-[15%] py-2 text-right font-normal">Half within</th>
              <th className="w-[15%] py-2 text-right font-normal">95% within</th>
            </tr>
          </thead>
          <tbody>
            {g.rows.slice(0, MOST_ROWS).map(({ label, t }) => (
              <SpeedRow key={label} label={label} t={t} />
            ))}
          </tbody>
        </table>
      ))}
    </section>
  );
}

function SpeedRow({ label, t }: { label: string; t: Tally }) {
  return (
    <tr className="border-t border-line-2 text-ink-2">
      <td className="truncate py-2 pr-3 text-ink" title={label}>
        {label}
      </td>
      <td className="py-2 text-right">{t.n}</td>
      <td className="py-2 text-right">{Math.round((t.quick / t.n) * 100)}%</td>
      <td className="py-2 text-right">{time(within(t, 0.5))}</td>
      <td className="py-2 text-right">{time(within(t, 0.95))}</td>
    </tr>
  );
}
