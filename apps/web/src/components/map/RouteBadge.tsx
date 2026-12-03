import { REACH_BAND_LABELS, type ReachPath, TIE_BAND_LABELS, tieBand } from '@orbit/core';
import { isColdDirect, ROUTE_LONG_SHOT, ROUTE_STRONG, type WarmReachPath } from '../../engine/graph';
import { Chip } from '../../ui';

/** A route's number out of 100: for writing to someone, your tie to them; through someone, the chance the intro happens. */
export const routeScore = (p: { score: number }) => Math.round(Math.max(0, Math.min(1, p.score)) * 100);

/** The scale a route through someone reads on, said wherever its number is. */
const SCALE = `${Math.round(ROUTE_STRONG * 100)} and up is strong, ${Math.round(ROUTE_LONG_SHOT * 100)} to ${
  Math.round(ROUTE_STRONG * 100) - 1
} possible, under ${Math.round(ROUTE_LONG_SHOT * 100)} a long shot.`;

export const ROUTE_SCORE_WHY = `Out of 100: how likely this intro is to happen. Your tie to the first person, times how well each pair along the way knows each other, a little less for each extra hop. ${SCALE}`;

export const DIRECT_WHY =
  'Your own tie to them out of 100, the same number as on their page: how well you know each other, from how much you have been in touch and how recently.';
const COLD_WHY = 'No one you know is connected to them yet, so a first note would be a cold one.';

/** Writing straight to someone: the word of the tie the student has, "Warm tie", "Faint tie" (the person page's). */
export function directWord(path: { score: number }): string {
  return `${TIE_BAND_LABELS[tieBand(routeScore(path))]} tie`;
}

/** The tie's own hover: its number and, for a faint one, that a note straight to them would be a cold one. */
export function directWhy(path: WarmReachPath | ReachPath): string {
  return isColdDirect(path) ? `${DIRECT_WHY} A note straight to them would be a cold one.` : DIRECT_WHY;
}

/**
 * The route's badge, the same on the Map, the company page and the plan (plan 23 §4.2): the tie's own word and number
 * when the student writes to someone they know ("Warm tie · 44", "Faint tie · 12", the person page's), "Strong route ·
 * 74" through someone, "Weaker route · 30" for a LinkedIn-only first hop, "Cold" with no way in. A tie is never given
 * the chance they answer, so a faint one never reads higher than a warmer one. Hover gives the why and the scale.
 */
export function RouteBadge({
  path,
  className,
  testId = 'route-badge',
}: {
  path?: WarmReachPath | ReachPath;
  className?: string;
  testId?: string;
}) {
  if (!path)
    return (
      <Chip className={className} title={COLD_WHY} data-testid={testId}>
        Cold
      </Chip>
    );
  const score = routeScore(path);
  if (path.hops.length === 1)
    return (
      <Chip
        className={className}
        tone={isColdDirect(path) ? 'neutral' : 'good'}
        title={directWhy(path)}
        data-testid={testId}
      >
        {directWord(path)} · {score}
      </Chip>
    );
  // plan 29 §A5: a route through a friend on Orbit is drawn with the friend's name, like a Village path
  if ((path as WarmReachPath).via === 'friend_path' && (path as WarmReachPath).friend)
    return (
      <Chip
        className={className}
        tone="accent"
        title={`Through ${(path as WarmReachPath).friend!.name}, a friend on Orbit. ${ROUTE_SCORE_WHY}`}
        data-testid="route-badge-friend"
      >
        via {(path as WarmReachPath).friend!.name.split(' ')[0]} · {score}
      </Chip>
    );
  if ((path as WarmReachPath).weak)
    return (
      <Chip
        className={className}
        title={`${(path as WarmReachPath).reason ?? ''} ${ROUTE_SCORE_WHY}`.trim()}
        data-testid={testId}
      >
        Weaker route · {score}
      </Chip>
    );
  return (
    <Chip
      className={className}
      tone={path.band === 'strong' ? 'good' : path.band === 'possible' ? 'warn' : 'neutral'}
      title={ROUTE_SCORE_WHY}
      data-testid={testId}
    >
      {REACH_BAND_LABELS[path.band]} · {score}
    </Chip>
  );
}
