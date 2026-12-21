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

/** Reasons that say nothing about this one person: what is true of anyone the search turns up. */
const FILLER_KINDS: ReadonlySet<string> = new Set(['thin', 'search', 'like', 'industry']);
const FILLER_WORDS =
  /^(knows you a little|in the role you want|a company on your target list|one of your top target companies)$/i;
/** A tail that only says the company is on the student's list: the same for every person at it. */
const LIST_TAIL = /,?\s*(on your list|on your target list|in your field)$/i;

/**
 * The reasons as up to three bullets, a few words each ("Berkeley alum", "Replied Mar 5"), and only what is specific
 * to this person: no "knows you a little", "in the role you want", a company on the list or an industry, and no
 * restating the company or title the tile already shows. A person with nothing specific gets no bullets at all, not a
 * filler line.
 */
export function reasonBullets(c: DiscoverCard): string[] {
  const company = (c.kind === 'found' ? c.entry.company : c.person.currentOrganizationRaw)
    ?.trim()
    .toLowerCase();
  const out: string[] = [];
  for (const w of c.why) {
    if (FILLER_KINDS.has(w.kind)) continue;
    let b =
      (w.short?.trim() ||
        w.text
          ?.replace(/\s+/g, ' ')
          .trim()
          .split(/[,;]| and now | and /)[0]
          ?.trim()) ??
      '';
    b = b.replace(LIST_TAIL, '').trim();
    if (!b || FILLER_WORDS.test(b)) continue;
    // "At Google", "Works at Google": the tile's own line already says it
    if (company && new RegExp(`^(works )?at ${company.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i').test(b))
      continue;
    const clipped = clipWords(b, 34);
    if (!out.includes(clipped)) out.push(clipped);
    if (out.length === 3) break;
  }
  return out;
}
