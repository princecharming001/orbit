import type { ReachPath } from '@orbit/core';
import { isColdDirect, type WarmReachPath } from '../../engine/graph';
import { cx } from '../../ui';
import { ROUTE_SCORE_WHY, routeScore } from './RouteBadge';

const DIRECT_WHY =
  'Your own tie to them out of 100: how well you know each other, from how much you have been in touch and how recently.';

/** A route's strength in a word, for the meter: the band, or what kind of route it is. */
export function strengthWord(path: WarmReachPath | ReachPath): string {
  if (isColdDirect(path)) return 'Cold';
  if (path.hops.length === 1) return 'Direct';
  if ((path as WarmReachPath).weak) return 'Weaker';
  return path.band === 'strong' ? 'Strong' : path.band === 'possible' ? 'Possible' : 'Long shot';
}

/**
 * The route's strength out of 100 as a quiet meter (the Map's route cards): a word, a thin bar filled to the score,
 * and the number in mono. One accent, deeper for a stronger route; never a coloured badge. Hover gives the why.
 */
export function StrengthMeter({
  path,
  className,
  testId = 'reach-path-score',
}: {
  path: WarmReachPath | ReachPath;
  className?: string;
  testId?: string;
}) {
  const score = routeScore(path);
  const word = strengthWord(path);
  const direct = path.hops.length === 1 && !isColdDirect(path);
  // one accent, deeper for a stronger route; a cold note or a long shot is grey, whatever its number
  const tone =
    word === 'Cold' || word === 'Long shot'
      ? 'bg-ink-3/45'
      : word === 'Strong' || word === 'Direct'
        ? 'bg-accent'
        : 'bg-accent/60';
  return (
    <span
      className={cx('inline-flex items-center gap-2 shrink-0', className)}
      title={direct ? DIRECT_WHY : ROUTE_SCORE_WHY}
      data-testid={testId}
      data-score={score}
      data-word={word}
    >
      <span className="text-[11.5px] text-ink-3 whitespace-nowrap">{word}</span>
      <span className="relative w-11 h-1 rounded-full bg-line-2 overflow-hidden" aria-hidden>
        <span
          className={cx('absolute inset-y-0 left-0 rounded-full transition-[width] duration-500', tone)}
          style={{ width: `${Math.max(4, score)}%` }}
        />
      </span>
      <span className="font-mono text-[12.5px] tabular-nums text-ink w-5 text-right">{score}</span>
    </span>
  );
}
