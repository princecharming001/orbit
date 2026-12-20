/**
 * What comes after the exact next actions on Drafts: people worth meeting for the student's career, one after another,
 * from the same place Discover reads (discoverView), a few at a time as the strip is scrolled to its end. It asks for
 * more people only when the ones in hand are shown, and says plainly when there are no more for today.
 */
import { cleanName } from '@orbit/core';
import { clipWords } from '../data/clip';
import type { DiscoverCard, DiscoverView, LoadMoreOutcome } from './discoverFeed';

/** How many more tiles each step to the end of the strip adds. */
export const FEED_STEP = 4;

/**
 * The people worth a tile, strongest first and each once. Left out: a name with only an initial, someone already
 * shown or put away in this visit (`skip`), and a new person with no way to reach them (the card's own action is only
 * "save", which a tile has no room to explain).
 */
export function feedPool(
  view: Pick<DiscoverView, 'suggestions' | 'feed'>,
  skip: ReadonlySet<string> = new Set(),
): DiscoverCard[] {
  const seen = new Set<string>();
  const out: DiscoverCard[] = [];
  const all = [...view.suggestions, ...view.feed].sort((a, b) => b.metrics.score - a.metrics.score);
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

/** One short reason for the tile, clipped so a long sentence does not push the tile taller than its neighbours. */
export function reasonLine(c: DiscoverCard): string | undefined {
  // the card already shows their name, title and company: the line keeps only what is new, in a few words each
  // ("Berkeley alum · Amazon, on your list"), so it fits on the card without being cut off
  const shorts = [...new Set(c.why.map((w) => w.short?.trim()).filter((x): x is string => !!x))].slice(0, 2);
  if (shorts.length) return clipWords(shorts.join(' · '), 60);
  const t = c.why[0]?.text?.replace(/\s+/g, ' ').trim();
  return t ? clipWords(t, 88) : undefined;
}

/**
 * The same reasons as two or three bullets, a few words each ("Berkeley alum", "Works at Google"): never a sentence
 * cut off with dots. With only a long reason in hand, its first clause.
 */
export function reasonBullets(c: DiscoverCard): string[] {
  const shorts = [...new Set(c.why.map((w) => w.short?.trim()).filter((x): x is string => !!x))];
  if (shorts.length) return shorts.slice(0, 3).map((x) => clipWords(x, 34));
  const t = c.why[0]?.text?.replace(/\s+/g, ' ').trim();
  if (!t) return [];
  const first = t.split(/[,;]| and now | and /)[0]?.trim() ?? t;
  return [clipWords(first, 40)];
}
