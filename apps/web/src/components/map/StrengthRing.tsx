import type { ReachPath } from '@orbit/core';
import { isColdDirect, type WarmReachPath } from '../../engine/routeTie';
import { cx } from '../../ui/basics';
import { directWhy, directWord, ROUTE_SCORE_WHY, routeScore } from './RouteBadge';

/**
 * A route's strength in a word that matches its number: the tie's own word when you write to them ("Warm tie",
 * "Faint tie", the person page's), the band through someone ("Strong route" from 50, "Possible route" from 25, "Long
 * shot" under it). Said on hover and to screen readers.
 */
export function strengthWord(path: WarmReachPath | ReachPath): string {
  if (path.hops.length === 1) return directWord(path);
  if ((path as WarmReachPath).weak) return 'Weaker route';
  return path.band === 'strong' ? 'Strong route' : path.band === 'possible' ? 'Possible route' : 'Long shot';
}

const R = 15;
const C = 2 * Math.PI * R;

/**
 * The route's number out of 100 as a small ring with the number inside (the Map's route cards, option B): the ring
 * fills to the score in the one accent, deeper for a stronger route and grey for a faint tie or a long shot. The
 * word, the scale and the why are on hover.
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
  const direct = path.hops.length === 1;
  const faint = isColdDirect(path) || word === 'Long shot';
  const stroke = faint
    ? 'color-mix(in srgb, var(--color-ink-3) 55%, transparent)'
    : direct || word === 'Strong route'
      ? 'var(--color-accent)'
      : 'color-mix(in srgb, var(--color-accent) 60%, transparent)';
  return (
    <ScoreRing
      score={score}
      stroke={stroke}
      size={size}
      className={className}
      title={`${word}: ${score} of 100. ${direct ? directWhy(path) : ROUTE_SCORE_WHY}`}
      testId={testId}
      word={word}
    />
  );
}

/** The ring itself: a number out of 100 filling a small circle, the number inside. */
export function ScoreRing({
  score,
  stroke = 'var(--color-accent)',
  size = 36,
  className,
  title,
  testId,
  word,
}: {
  score: number;
  stroke?: string;
  size?: number;
  className?: string;
  title?: string;
  testId?: string;
  word?: string;
}) {
  return (
    <span
      className={cx('relative inline-flex shrink-0', className)}
      style={{ width: size, height: size }}
      title={title}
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
      <span
        className="absolute inset-0 inline-flex items-center justify-center font-mono tabular-nums text-ink"
        style={{ fontSize: size < 30 ? 10 : 11.5 }}
      >
        {score}
      </span>
    </span>
  );
}
