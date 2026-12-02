import type { ReachPath } from '@orbit/core';
import { isColdDirect, type WarmReachPath } from '../../engine/graph';
import { cx } from '../../ui';
import { ROUTE_SCORE_WHY, routeScore } from './RouteBadge';

const DIRECT_WHY =
  'Your own tie to them out of 100: how well you know each other, from how much you have been in touch and how recently.';

/** A route's strength in a word: the band, or what kind of route it is. Said on hover and to screen readers. */
export function strengthWord(path: WarmReachPath | ReachPath): string {
  if (isColdDirect(path)) return 'Cold';
  if (path.hops.length === 1) return 'Direct';
  if ((path as WarmReachPath).weak) return 'Weaker';
  return path.band === 'strong' ? 'Strong' : path.band === 'possible' ? 'Possible' : 'Long shot';
}

const R = 15;
const C = 2 * Math.PI * R;

/**
 * The route's strength out of 100 as a small ring with the number inside (the Map's route cards, option B): the ring
 * fills to the score in the one accent, deeper for a stronger route and grey for a cold note or a long shot. The word
 * and the why are on hover.
 */
export function StrengthRing({
  path,
  size = 36,
  className,
  testId = 'reach-path-score',
}: {
  path: WarmReachPath | ReachPath;
  size?: number;
  className?: string;
  testId?: string;
}) {
  const score = routeScore(path);
  const word = strengthWord(path);
  const direct = path.hops.length === 1 && !isColdDirect(path);
  const stroke =
    word === 'Cold' || word === 'Long shot'
      ? 'color-mix(in srgb, var(--color-ink-3) 55%, transparent)'
      : word === 'Strong' || word === 'Direct'
        ? 'var(--color-accent)'
        : 'color-mix(in srgb, var(--color-accent) 60%, transparent)';
  return (
    <span
      className={cx('relative inline-flex shrink-0', className)}
      style={{ width: size, height: size }}
      title={`${word}: ${score} of 100. ${direct ? DIRECT_WHY : ROUTE_SCORE_WHY}`}
      data-testid={testId}
      data-score={score}
      data-word={word}
    >
      <svg width={size} height={size} viewBox="0 0 36 36" className="-rotate-90" aria-hidden>
        <circle cx="18" cy="18" r={R} fill="none" stroke="var(--color-line-2)" strokeWidth="3" />
        <circle
          cx="18"
          cy="18"
          r={R}
          fill="none"
          stroke={stroke}
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={C}
          strokeDashoffset={C * (1 - Math.max(0.03, score / 100))}
          className="transition-[stroke-dashoffset] duration-500"
        />
      </svg>
      <span className="absolute inset-0 inline-flex items-center justify-center font-mono text-[11.5px] tabular-nums text-ink">
        {score}
      </span>
    </span>
  );
}
