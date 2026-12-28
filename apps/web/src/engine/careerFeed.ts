/**
 * What comes after the exact next actions on Drafts: people worth meeting for the student's career, one after another,
 * from the same place Discover reads (discoverView), a few at a time as the strip is scrolled to its end. It asks for
 * more people only when the ones in hand are shown, and says plainly when there are no more for today.
 */
import { cleanName } from '@orbit/core';
import type { DiscoverCard, DiscoverView, LoadMoreOutcome } from './discoverFeed';

/** How many more tiles each step to the end of the strip adds: one view of it. */
export const FEED_STEP = 6;

/** LinkedIn's count is full marks from here on. */
const MANY_SHARED = 50;
/** A friend Orbit can name who knows them well says more than one of the many in LinkedIn's count. */
const NAMED_FRIEND = 6;

/**
 * Who belongs at the front: people who match the student's goals and know many of the same people, both at once. With
 * no count known, their match decides, below those known to share many and above those known to share none.
 */
export function stepRank(c: DiscoverCard): number {
  const n =
    c.kind === 'found' ? c.entry.mutualCount : c.shared === undefined ? undefined : c.shared * NAMED_FRIEND;
  const shared = n === undefined ? 0.35 : Math.min(1, Math.log1p(n) / Math.log1p(MANY_SHARED));
  return c.metrics.match * (0.4 + 0.6 * shared);
}

/**
 * The people worth a tile, best first (`stepRank`) and each once. Left out: a name with only an initial, someone already
 * shown or put away in this visit (`skip`), and a new person with no way to reach them (the card's own action is only
 * "save", which a tile has no room to explain).
 */
export function feedPool(
  view: Pick<DiscoverView, 'suggestions' | 'feed'>,
  skip: ReadonlySet<string> = new Set(),
): DiscoverCard[] {
  const seen = new Set<string>();
  const out: DiscoverCard[] = [];
  const all = [...view.suggestions, ...view.feed].sort(
    (a, b) => stepRank(b) - stepRank(a) || b.metrics.score - a.metrics.score,
  );
  for (const c of all) {
    if (seen.has(c.id) || skip.has(c.id)) continue;
    seen.add(c.id);
    if (cleanName(c.name).quality !== 'full') continue;
    if (c.kind === 'found' && c.action === 'save') continue;
    out.push(c);
  }
  return out;
}

/** The one plain line at the end of the strip once Discover has nothing more to give, for what it said. */
export function endNote(o: LoadMoreOutcome | { status: 'none' }): string {
  switch (o.status) {
    case 'budget':
    case 'limit':
      return 'That is all for today. More people come in tomorrow.';
    case 'no_queries':
      return 'Add a goal or a target company and Orbit will keep finding people for you.';
    case 'not_connected':
      return 'Connect LinkedIn in Settings to find new people past these.';
    case 'error':
      return 'Could not find more just now. Open Discover to try again.';
    default:
      return 'That is everyone Orbit can find for now. It looks again as your goals and companies change.';
  }
}
