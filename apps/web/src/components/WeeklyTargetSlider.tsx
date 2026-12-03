import { weeklyCapacity } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Gauge, Users } from 'lucide-react';
import { db } from '../db/schema';
import { cx } from '../ui';

/** The most first messages a week the slider offers: a first-year writing to 20 new people a week is a lot already. */
export const WEEKLY_TARGET_MAX = 20;

/** What a new student starts at, until they move the slider. */
export const WEEKLY_TARGET_DEFAULT = 4;

/** Past the slider's own top, the stops an older, longer slider had (a target set before is still shown as it is). */
const BEYOND = (() => {
  const out: number[] = [];
  for (let v = 22; v <= 30; v += 2) out.push(v);
  for (let v = 35; v <= 100; v += 5) out.push(v);
  for (let v = 110; v <= 350; v += 10) out.push(v);
  return out;
})();

/**
 * The values the slider stops at: every whole number from 1 to 20. A target above 20 that was set earlier (in a
 * longer slider, or by Orbit) stretches the slider to hold it, so it is never shown as a smaller number.
 */
export function weeklyTargetSteps(upTo = WEEKLY_TARGET_MAX): number[] {
  const out: number[] = [];
  for (let v = 1; v <= WEEKLY_TARGET_MAX; v++) out.push(v);
  for (const v of BEYOND) if (v <= upTo || out[out.length - 1]! < upTo) out.push(v);
  return upTo > WEEKLY_TARGET_MAX ? out : out.slice(0, WEEKLY_TARGET_MAX);
}

export const WEEKLY_TARGET_STEPS: number[] = weeklyTargetSteps();

/** The slider position for a stored target: the nearest stop. */
export function stepIndexFor(value: number, steps: number[] = WEEKLY_TARGET_STEPS): number {
  let best = 0;
  for (let i = 0; i < steps.length; i++)
    if (Math.abs(steps[i]! - value) < Math.abs(steps[best]! - value)) best = i;
  return best;
}

/** A word for the pace, so the number reads as a choice and not a quota. */
export function paceLabel(value: number): string {
  if (value <= 3) return 'Steady';
  if (value <= 7) return 'Focused';
  if (value <= 30) return 'All in';
  return 'Full season push';
}

/**
 * What a weekly target means per working day, said plainly: first messages go out Monday to Friday. Past what the
 * daily sending limits allow it says what they allow, so it never promises 70 a weekday where 25 is the most.
 */
export function perDay(value: number, limits?: WeeklyLimits): string {
  if (limits && limits.perWeek > 0 && limits.perDay && value > limits.perWeek)
    return `at most ${limits.perDay} a weekday`;
  if (value <= 5) return value === 1 ? 'one over the week' : `${value} spread over the week`;
  return `about ${Math.round(value / 5)} a weekday`;
}

/** What the target runs into: the sending limits (a week's worth) and the good matches lined up right now. */
export interface WeeklyLimits {
  perWeek: number;
  /** the most that can go on one working day: the email and the LinkedIn limits together */
  perDay?: number;
  pool?: number;
}

/** The student's limits, live: their sending limits and the matches Discover holds that they have not acted on. */
export function useWeeklyLimits(userId: string): WeeklyLimits | undefined {
  return useLiveQuery(async () => {
    const [settings, pool] = await Promise.all([
      db.settings.get(userId),
      db.recommendations
        .where('userId')
        .equals(userId)
        .filter((r) => r.status === 'new' || r.status === 'saved')
        .count(),
    ]);
    if (!settings) return undefined;
    return {
      perWeek: weeklyCapacity(settings),
      perDay: settings.dailySendCapGmail + settings.dailySendCapLinkedin,
      pool,
    };
  }, [userId]);
}

/** A plain note on a target out of reach: past the sending limits, or past the matches lined up. */
export function limitNotes(value: number, limits?: WeeklyLimits): { kind: 'cap' | 'pool'; text: string }[] {
  if (!limits) return [];
  const out: { kind: 'cap' | 'pool'; text: string }[] = [];
  if (limits.perWeek > 0 && value > limits.perWeek)
    out.push({
      kind: 'cap',
      text: `Your daily sending limits cover about ${limits.perWeek} a week. Orbit plans each day up to the limit, and the rest waits.`,
    });
  const pool = limits.pool ?? 0;
  if (pool > 0 && value > 0 && pool < value * 3) {
    const weeks = Math.floor(pool / value);
    const enough =
      weeks < 1 ? 'less than a week at this pace' : `about ${weeks} week${weeks > 1 ? 's' : ''} at this pace`;
    out.push({
      kind: 'pool',
      text: `${pool} strong match${pool > 1 ? 'es are' : ' is'} lined up now, ${enough}.`,
    });
  }
  return out;
}

const INK = '#0a0a0a';
const WARN = 'var(--color-warn, #9a5b00)';
const TRACK = 'var(--color-line, #e7e5e1)';

/**
 * First messages a week, from 1 to 20, on one slider, with where the student's limits stand on it. `plain` (Settings)
 * shows the number alone, and one short line only when the pace runs past the daily limits.
 */
export function WeeklyTargetSlider({
  value,
  onChange,
  id,
  testId,
  limits,
  plain,
}: {
  value: number;
  onChange: (value: number) => void;
  id?: string;
  testId?: string;
  limits?: WeeklyLimits;
  plain?: boolean;
}) {
  // a target above the slider's own top (set earlier) stretches the slider so it is shown as it is
  const steps = value > WEEKLY_TARGET_MAX ? weeklyTargetSteps(value) : WEEKLY_TARGET_STEPS;
  const last = steps.length - 1;
  const top = steps[last]!;
  const index = stepIndexFor(value, steps);
  const pct = (index / last) * 100;
  // the sending limits as a place on the track (when they are within it); past it the fill turns amber
  const capPct =
    limits && limits.perWeek > 0 && limits.perWeek < top
      ? (stepIndexFor(limits.perWeek, steps) / last) * 100
      : undefined;
  const over = capPct !== undefined && value > limits!.perWeek;
  const background = over
    ? `linear-gradient(to right, ${INK} ${capPct}%, ${WARN} ${capPct}%, ${WARN} ${pct}%, ${TRACK} ${pct}%)`
    : `linear-gradient(to right, ${INK} ${pct}%, ${TRACK} ${pct}%)`;
  const notes = limitNotes(value, limits);
  const capNote = over ? `More than your daily limits allow, about ${limits!.perWeek} a week.` : undefined;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 mb-2">
        <span
          className="text-[15px] font-medium tabular-nums"
          data-testid={testId ? `${testId}-value` : undefined}
        >
          {value} a week
        </span>
        {!plain && (
          <span className={cx('text-[12.5px] transition-colors', over ? 'text-warn' : 'text-ink-3')}>
            {paceLabel(value)} · {perDay(value, limits)}
          </span>
        )}
      </div>
      <div className="relative">
        <input
          id={id}
          type="range"
          min={0}
          max={last}
          step={1}
          value={index}
          onChange={(e) => onChange(steps[Number(e.target.value)] ?? value)}
          aria-label="First messages a week"
          aria-valuetext={`${value} a week`}
          className={cx(
            'relative z-[1] w-full h-1.5 rounded-full appearance-none cursor-pointer bg-line accent-ink',
            'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ink/15',
            '[&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-5 [&::-webkit-slider-thumb]:h-5 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-ink [&::-webkit-slider-thumb]:border-[3px] [&::-webkit-slider-thumb]:border-white [&::-webkit-slider-thumb]:shadow-[0_0_0_1px_#0a0a0a]',
            '[&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-ink [&::-moz-range-thumb]:border-[3px] [&::-moz-range-thumb]:border-white',
          )}
          // the filled part of the track, up to the thumb (amber past the sending limits)
          style={{ background }}
          data-testid={testId}
        />
        {capPct !== undefined && (over || value >= limits!.perWeek * 0.6) && (
          <span
            className="absolute top-1/2 h-3.5 w-[2px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-warn/70 pointer-events-none fade-up"
            style={{ left: `${capPct}%` }}
            title={`Your sending limits: about ${limits!.perWeek} a week`}
            aria-hidden
          />
        )}
      </div>
      {!plain && (
        <div className="mt-1.5 flex justify-between text-[11px] text-ink-3 tabular-nums" aria-hidden>
          <span>1</span>
          <span>{top}</span>
        </div>
      )}
      {plain && capNote && (
        <p
          className="mt-2.5 text-[12.5px] text-warn fade-up"
          aria-live="polite"
          data-testid={testId ? `${testId}-notes` : undefined}
        >
          {capNote}
        </p>
      )}
      {!plain && notes.length > 0 && (
        <ul
          className="mt-2.5 space-y-1.5"
          aria-live="polite"
          data-testid={testId ? `${testId}-notes` : undefined}
        >
          {notes.map((n) => (
            <li
              // a new kind of note rises in; one that stays keeps still while the number moves
              key={n.kind}
              className={cx(
                'flex items-start gap-2 py-1 text-[12.5px] leading-[1.45] fade-up',
                n.kind === 'cap' ? 'text-warn' : 'text-ink-3',
              )}
            >
              {n.kind === 'cap' ? (
                <Gauge size={14} className="mt-[2px] shrink-0" aria-hidden />
              ) : (
                <Users size={14} className="mt-[2px] shrink-0 text-ink-3" aria-hidden />
              )}
              <span>{n.text}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
