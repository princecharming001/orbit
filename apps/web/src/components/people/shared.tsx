import { useEffect, useRef, useState } from 'react';
import { QUIET_DAYS, wentQuiet } from '../../engine/pipeline';
import { cx } from '../../ui';
import { STAGE_COLOR } from './stageColor';

// the rule lives in the engine so the chat, Drafts and People share it; re-exported for the pages that show it
export { QUIET_DAYS, STAGE_COLOR, wentQuiet };

/** A short rule where a title has not been read yet: a row never goes blank or shows the company in the title's place. */
export function NoTitle({ className }: { className?: string }) {
  return (
    <span
      role="img"
      aria-label="No title yet"
      title="No title yet"
      className={cx('inline-block h-px w-3 bg-ink-3 align-middle', className)}
      data-testid="no-title"
    />
  );
}

export function NoCompany({ className }: { className?: string }) {
  return (
    <span
      role="img"
      aria-label="No company yet"
      title="No company yet"
      className={cx('inline-block h-px w-3 bg-ink-3 align-middle', className)}
      data-testid="no-company"
    />
  );
}

/** How many of the four steps of closeness a strength (0 to 1) fills. */
export const strengthSteps = (v: number): number =>
  v >= 0.6 ? 4 : v >= 0.4 ? 3 : v >= 0.2 ? 2 : v > 0.02 ? 1 : 0;

export function StrengthDots({
  v,
  label = 'How well you know them',
  showValue,
}: {
  v: number;
  label?: string;
  /** also print the number (out of 100), so two people with four dots can still be told apart */
  showValue?: boolean;
}) {
  const n = strengthSteps(v);
  const text = `${label} ${Math.round(v * 100)} of 100`;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap" title={text}>
      <span className="inline-flex gap-0.5" role="img" aria-label={text}>
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={cx('w-1.5 h-1.5 rounded-full', i < n ? 'bg-accent' : 'bg-line')} />
        ))}
      </span>
      {showValue && (
        <span className="tabular text-[12px] text-ink-3" aria-hidden>
          {Math.round(v * 100)}
        </span>
      )}
    </span>
  );
}

/** "Under a day", "1 day", "12 days": how long a chat has sat in its stage. */
export function daysLabel(since: string): string {
  const d = Math.max(0, Math.floor((Date.now() - new Date(since).getTime()) / 86_400_000));
  return d === 0 ? 'Under a day' : d === 1 ? '1 day' : `${d} days`;
}

/**
 * True when the page's own box is under the md width (768px), where the board's stages stack instead of scrolling
 * sideways. It follows the box the page sits in, not the window, so the same page stacks inside the chat's side
 * panel. Attach the returned ref to the page's root element.
 */
export function useNarrow(): [boolean, React.RefObject<HTMLDivElement | null>] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [narrow, setNarrow] = useState(
    () => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 767px)').matches,
  );
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setNarrow(el.getBoundingClientRect().width < 768);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [narrow, ref];
}
