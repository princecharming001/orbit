/**
 * How close, from 0 to 100, as one bar with a handle at each end: drag either one, or move it with the arrow keys. Two
 * native range inputs lie on one track, so each handle is a slider of its own to a keyboard and a screen reader.
 */
import { cx } from '../../ui';

/** The lowest and the highest closeness shown, both ends included. */
export type Closeness = [number, number];
export const ANY_CLOSENESS: Closeness = [0, 100];

export const isNarrowed = ([lo, hi]: Closeness) => lo > 0 || hi < 100;

/** The range as it reads in a line: "40 to 100", or "70" when both handles meet. */
export const rangeText = ([lo, hi]: Closeness) => (lo === hi ? `${lo}` : `${lo} to ${hi}`);

const HANDLE = cx(
  'absolute inset-x-0 top-1/2 -translate-y-1/2 w-full h-6 m-0 appearance-none bg-transparent pointer-events-none',
  'focus-visible:outline-none',
  '[&::-webkit-slider-runnable-track]:bg-transparent [&::-moz-range-track]:bg-transparent',
  '[&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:cursor-grab [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-[18px] [&::-webkit-slider-thumb]:h-[18px] [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:border-[1.5px] [&::-webkit-slider-thumb]:border-ink [&::-webkit-slider-thumb]:shadow-sm',
  '[&:active::-webkit-slider-thumb]:cursor-grabbing [&:focus-visible::-webkit-slider-thumb]:ring-[3px] [&:focus-visible::-webkit-slider-thumb]:ring-ink/15',
  'pointer-coarse:[&::-webkit-slider-thumb]:w-6 pointer-coarse:[&::-webkit-slider-thumb]:h-6',
  '[&::-moz-range-thumb]:pointer-events-auto [&::-moz-range-thumb]:cursor-grab [&::-moz-range-thumb]:w-[18px] [&::-moz-range-thumb]:h-[18px] [&::-moz-range-thumb]:box-border [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:border-[1.5px] [&::-moz-range-thumb]:border-ink',
);

export function ClosenessRange({ value, onChange }: { value: Closeness; onChange: (v: Closeness) => void }) {
  const [lo, hi] = value;
  return (
    <div className="flex items-center gap-3" data-testid="closeness-range">
      <span className="shrink-0 text-[12.5px] text-ink-3">Closeness</span>
      <div className="relative flex-1 h-6">
        <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-line" />
        <div
          className="absolute top-1/2 h-1 -translate-y-1/2 rounded-full bg-ink"
          style={{ left: `${lo}%`, right: `${100 - hi}%` }}
        />
        <input
          type="range"
          min={0}
          max={100}
          value={lo}
          onChange={(e) => onChange([Math.min(Number(e.target.value), hi), hi])}
          aria-label="Lowest closeness"
          // both handles at the right end: the low one has to be the one that can still be moved
          className={cx(HANDLE, lo > 50 && 'z-[1]')}
          data-testid="closeness-min"
        />
        <input
          type="range"
          min={0}
          max={100}
          value={hi}
          onChange={(e) => onChange([lo, Math.max(Number(e.target.value), lo)])}
          aria-label="Highest closeness"
          className={HANDLE}
          data-testid="closeness-max"
        />
      </div>
      <span
        className="shrink-0 w-[62px] text-right text-[12.5px] tabular-nums text-ink-2"
        data-testid="closeness-value"
      >
        {rangeText(value)}
      </span>
    </div>
  );
}
