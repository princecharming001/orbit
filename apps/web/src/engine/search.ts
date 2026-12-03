import { interactionCount, isColdPitch, isRecruiter, normalizeCompany, type Person } from '@orbit/core';

const plain = (v: string | undefined) => (v ?? '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

/** What is typed, as the words that must all be found ("daniel stripe" is "daniel" and "stripe"). */
export function searchTerms(query: string): string[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  // a lone "&" or "-" says nothing about anyone: only words with a letter or a digit count
  const real = words.filter((w) => /[\p{L}\p{N}]/u.test(w));
  return real.length ? real : words.slice(0, 1);
}

interface Hay {
  /** the name, lower case, without accents */
  name: string;
  words: string[];
  first: string;
  /** name, company and title: where a typed name or company is looked for first */
  core: string;
  /** everything else a search can reach: headline, school, city, address */
  rest: string;
}
const hays = new WeakMap<Person, Hay>();
function hayOf(p: Person): Hay {
  let h = hays.get(p);
  if (!h) {
    const name = plain(p.displayName);
    h = {
      name,
      words: name.split(/\s+/),
      first: plain(p.firstName),
      core: `${name} ${plain(p.currentOrganizationRaw)} ${plain(p.currentTitle)}`,
      rest: `${plain(p.headline)} ${plain(p.school)} ${plain(p.location)} ${plain(p.primaryEmail)}`,
    };
    hays.set(p, h);
  }
  return h;
}

/**
 * How well a person matches what was typed, lower is better, or undefined when they do not match. Every word typed has
 * to be found somewhere on them, in any order and in any field, so "daniel stripe", "software engineer stripe" and
 * "ramp engineer" find people; the rank says how: an exact name, a name that starts with it, a word of the name that
 * starts with each word typed, then the same words anywhere in the name, then across name, company and title, then only
 * in the headline, school, city or address.
 */
export function matchRank(p: Person, terms: readonly string[]): number | undefined {
  if (!terms.length) return 0;
  const h = hayOf(p);
  const typed = terms.join(' ');
  if (!terms.every((t) => h.core.includes(t) || h.rest.includes(t))) return undefined;
  if (h.name === typed || (terms.length === 1 && h.first === typed)) return 0;
  if (h.name.startsWith(typed)) return 1;
  if (terms.every((t) => h.words.some((w) => w.startsWith(t)))) return 2;
  if (terms.every((t) => h.name.includes(t))) return 3;
  if (terms.every((t) => h.core.includes(t))) return 4;
  return 5;
}

/** Whether a person matches what was typed (the board and the companies use this, the list uses the rank). */
export function matchesQuery(p: Person, query: string): boolean {
  const terms = searchTerms(query);
  return !terms.length || matchRank(p, terms) !== undefined;
}

/**
 * Rank people for a typed query the way the command palette does: an exact name (or first name) first, then a
 * name that starts with what was typed ("Lena" finds Lena Novak before Elena Cohen), then a word in the name that
 * starts with it, then anything else that contains it (name, company, title, headline); closer people first within a
 * rank. Several words must each be found somewhere ("dan ok" finds Daniel Okafor). An empty query lists the closest
 * people.
 */
export function rankPeople<P extends Person>(people: P[], query: string, limit = 8): P[] {
  const terms = searchTerms(query);
  const visible = people.filter((p) => p.isHuman && !p.hiddenAt);
  // the closest people never include a cold pitch; a typed name still finds one, after everyone else
  if (!terms.length)
    return visible
      .filter((p) => !isColdPitch(p))
      .sort((a, b) => b.strength - a.strength)
      .slice(0, limit);
  const last = (p: Person) => (isColdPitch(p) ? 1 : 0);
  return visible
    .map((p) => ({ p, rank: matchRank(p, terms) }))
    .filter((x): x is { p: P; rank: number } => x.rank !== undefined)
    .sort((a, b) => last(a.p) - last(b.p) || a.rank - b.rank || b.p.strength - a.p.strength)
    .slice(0, limit)
    .map((x) => x.p);
}

/**
 * When the student last actually dealt with them: a message, a meeting, a note. Becoming LinkedIn connections (the
 * date in the LinkedIn file) or sharing a CC line is not a touch.
 */
export function lastTouch(p: Person): string | undefined {
  const b = p.strengthBreakdown;
  if (!b) return p.lastInteractionAt;
  return b.lastConversationAt ?? (interactionCount(b.counts) > 0 ? p.lastInteractionAt : undefined);
}

export type PeopleFilter =
  | 'all'
  | 'alumni'
  | 'strong'
  | 'chats'
  | 'targets'
  | 'recruiters'
  | 'quiet'
  | 'hidden';
/** `open`: the people with an open chat first, in the order of the pipeline, then everyone else by closeness. */
export type PeopleSort = 'open' | 'strength' | 'recent' | 'name';

/**
 * The People page's list: search, one filter, one sort. `activeChat` is the people with a non-archived chat, `quiet`
 * the people whose chat went quiet. A target company matches by its name as typed or normalized ("McKinsey" covers
 * "McKinsey & Company"). `stageRank` (for the `open` sort): where each person's open chat stands in the pipeline,
 * lowest first; someone with no open chat is not in it and comes after all who are (audit PP-26: the people the
 * student is talking to were rows 93 to 95 of 95).
 */
export function filterPeople<P extends Person>(
  people: P[],
  opts: {
    query?: string;
    filter?: PeopleFilter;
    sort?: PeopleSort;
    activeChat: Set<string>;
    targetNames: Set<string>;
    quiet?: Set<string>;
    stageRank?: Map<string, number>;
  },
): P[] {
  const terms = searchTerms(opts.query ?? '');
  const filter = opts.filter ?? 'all';
  const sort = opts.sort ?? 'strength';
  const place = (p: P) => opts.stageRank?.get(p.id) ?? Number.MAX_SAFE_INTEGER;
  // a typed search lists the best matches first ("dan" finds Daniel before Jordan); the chosen order breaks ties
  const ranks = new Map<string, number>();
  return people
    .filter((p) => (filter === 'hidden' ? !!p.hiddenAt : p.isHuman && !p.hiddenAt))
    .filter((p) => {
      if (!terms.length) return true;
      const r = matchRank(p, terms);
      if (r !== undefined) ranks.set(p.id, r);
      return r !== undefined;
    })
    .filter((p) =>
      filter === 'alumni'
        ? p.isAlumni
        : filter === 'strong'
          ? p.strength >= 0.6
          : filter === 'chats'
            ? opts.activeChat.has(p.id)
            : filter === 'targets'
              ? opts.targetNames.has((p.currentOrganizationRaw ?? '').toLowerCase()) ||
                (!!p.currentOrganizationRaw &&
                  opts.targetNames.has(normalizeCompany(p.currentOrganizationRaw)))
              : filter === 'recruiters'
                ? p.relationshipType === 'recruiter' || isRecruiter(p.currentTitle ?? p.headline ?? undefined)
                : filter === 'quiet'
                  ? !!opts.quiet?.has(p.id)
                  : true,
    )
    .sort(
      (a, b) =>
        // cold pitches stay in the list, after everyone else
        (isColdPitch(a) ? 1 : 0) - (isColdPitch(b) ? 1 : 0) ||
        (ranks.get(a.id) ?? 0) - (ranks.get(b.id) ?? 0) ||
        (sort === 'open'
          ? place(a) - place(b) || b.strength - a.strength
          : sort === 'strength'
            ? b.strength - a.strength
            : sort === 'recent'
              ? (lastTouch(b) ?? '').localeCompare(lastTouch(a) ?? '')
              : a.displayName.localeCompare(b.displayName)),
    );
}
