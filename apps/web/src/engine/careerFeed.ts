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
const LIST_TAIL = /,?\s*(on your list|on your target list|a top target|in your field)$/i;

/**
 * The reasons as up to three bullets, a few words each ("Berkeley alum", "Replied Mar 5"), and only what is specific
 * to this person: no "knows you a little", "in the role you want", a company on the list or an industry, and no
 * restating the company or title the tile already shows. A person with nothing specific gets no bullets at all, not a
 * filler line.
 */
export function reasonBullets(c: DiscoverCard): string[] {
  return whyBullets(c.why, c.kind === 'found' ? c.entry.company : c.person.currentOrganizationRaw, {
    max: 3,
    clip: 34,
  });
}

/** A count of LinkedIn mutuals with no names: true of nearly everyone, so no reason of its own. */
const COUNT_ONLY = /^\d+ mutuals?( connections?)?$/i;

/**
 * The same bullets for any list of reasons: up to `max`, one line each, only what is specific to this person. A place
 * comes last and only when there is room, since the card already shows it.
 */
export function whyBullets(
  why: DiscoverCard['why'],
  employer: string | null | undefined,
  { max = 4, clip = 52, counts = false }: { max?: number; clip?: number; counts?: boolean } = {},
): string[] {
  const company = employer?.trim().toLowerCase();
  const out: string[] = [];
  let city: string | undefined;
  let mutual: string | undefined;
  // the company they work at, when it is on the student's list: the one reason some people have, kept only when little else is known
  let weak: string | undefined;
  for (const w of why) {
    if (FILLER_KINDS.has(w.kind)) continue;
    // an empty short: true of anyone the search turns up; a count of mutuals with no names says nothing of this one
    if (w.short === '' || (w.kind === 'mutuals' && !w.short)) {
      // on a full card only, and only to fill it: how many people they share on LinkedIn, when no names are known
      const n = Number(/(\d+)\s+mutual/.exec(w.text)?.[1]);
      if (counts && n > 1) mutual ??= `${n} mutual connections`;
      continue;
    }
    let b =
      (w.short?.trim() ||
        w.text
          ?.replace(/\s+/g, ' ')
          .trim()
          .split(/[,;]| and now | and /)[0]
          ?.trim()) ??
      '';
    const whole = b;
    b = b.replace(LIST_TAIL, '').trim();
    if (!b || FILLER_WORDS.test(b) || COUNT_ONLY.test(b)) continue;
    // "At Google", "Works at Google": the tile's own line already says it
    if (
      company &&
      new RegExp(`^(works )?at ${company.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i').test(b)
    ) {
      weak ??= clipWords(whole, clip);
      continue;
    }
    const clipped = clipWords(b, clip);
    if (w.kind === 'city') {
      city ??= clipped;
      continue;
    }
    if (!out.includes(clipped)) out.push(clipped);
    if (out.length === max) break;
  }
  if (counts && weak && out.length < 2 && !out.includes(weak)) out.unshift(weak);
  if (mutual && out.length < Math.min(max, 3)) out.push(mutual);
  if (city && out.length < Math.min(max, 3)) out.push(city);
  return out;
}
