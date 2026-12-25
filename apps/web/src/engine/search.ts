import {
  contactViewOf,
  interactionCount,
  isColdPitch,
  isRecruiter,
  normalizeCompany,
  type Person,
  RELATIONSHIP_LABELS,
} from '@orbit/core';

const plain = (v: string | undefined) => (v ?? '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

/** What is typed, as the words that must all be found ("daniel stripe" is "daniel" and "stripe"). */
export function searchTerms(query: string): string[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  // a lone "&" or "-" says nothing about anyone: only words with a letter or a digit count
  const real = words.filter((w) => /[\p{L}\p{N}]/u.test(w));
  return real.length ? real : words.slice(0, 1);
}

/**
 * What people shorten in a search box and what they stand for ("figma pm" is "figma" and a product manager). Both ways:
 * typing "pm" finds a "Product Manager", and typing "product manager" finds someone whose title is just "PM".
 */
const SHORT: Record<string, string[]> = {
  pm: ['product manager', 'product management', 'program manager', 'project manager'],
  apm: ['associate product manager'],
  swe: ['software engineer', 'software engineering'],
  sde: ['software engineer', 'software development engineer'],
  eng: ['engineer', 'engineering'],
  mgr: ['manager'],
  ib: ['investment banking', 'investment banker'],
  vc: ['venture capital', 'venture capitalist'],
  pe: ['private equity'],
  ds: ['data scientist', 'data science'],
  ml: ['machine learning'],
  ux: ['user experience', 'design'],
  hr: ['human resources', 'people operations'],
};

interface Hay {
  /** the name, lower case, without accents */
  name: string;
  words: string[];
  first: string;
  /** name, company and title: where a typed name or company is looked for first */
  core: string;
  /** the words on the row's badges (Alum, Recruiter, Cold pitch, how they know them) and what a short title stands for */
  badges: string;
  /** everything else a search can reach: headline, school, city, address */
  rest: string;
}
const hays = new WeakMap<Person, Hay>();

/** The words a row's badges and chips say, so what the student sees is what a search finds. */
function badgeWords(p: Person): string {
  const w: string[] = [];
  if (p.isAlumni) w.push('alum', 'alumni');
  if (p.hiddenAt && p.hiddenReason === 'marketer') w.push('marketer');
  if (p.hiddenAt && p.hiddenReason === 'not_person') w.push('not a person');
  if (p.hiddenAt && p.hiddenReason === 'empty_profile') w.push('empty profile');
  if (p.hiddenAt) w.push('hidden');
  if (isColdPitch(p)) w.push('cold pitch');
  if (p.relationshipType !== 'unknown') w.push(plain(RELATIONSHIP_LABELS[p.relationshipType]));
  if (isRecruiter(p.currentTitle ?? p.headline ?? undefined)) w.push('recruiter');
  return w.join(' ');
}

/** The long forms of any short title word on the person ("PM"), and the short form of any long one. */
function titleAliases(text: string): string {
  const out: string[] = [];
  for (const [short, longs] of Object.entries(SHORT)) {
    if (!longs.length) continue;
    if (new RegExp(`(?:^|[^a-z0-9])${short}(?:$|[^a-z0-9])`).test(text)) out.push(...longs);
    else if (longs.some((l) => text.includes(l))) out.push(short);
  }
  return out.join(' ');
}

function hayOf(p: Person): Hay {
  let h = hays.get(p);
  if (!h) {
    const name = plain(p.displayName);
    const role = `${plain(p.currentTitle)} ${plain(p.headline)}`;
    h = {
      name,
      words: name.split(/\s+/),
      first: plain(p.firstName),
      core: `${name} ${plain(p.currentOrganizationRaw)} ${plain(p.currentTitle)}`,
      badges: `${badgeWords(p)} ${titleAliases(role)}`.trim(),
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
 * in the headline, school, city or address. The words on a row's badges count too ("alum" finds the people marked
 * Alum) and so does a short title ("figma pm" finds the Product Manager at Figma).
 */
export function matchRank(p: Person, terms: readonly string[]): number | undefined {
  if (!terms.length) return 0;
  const h = hayOf(p);
  const typed = terms.join(' ');
  if (!terms.every((t) => h.core.includes(t) || h.badges.includes(t) || h.rest.includes(t))) return undefined;
  if (h.name === typed || (terms.length === 1 && h.first === typed)) return 0;
  if (h.name.startsWith(typed)) return 1;
  if (terms.every((t) => h.words.some((w) => w.startsWith(t)))) return 2;
  if (terms.every((t) => h.name.includes(t))) return 3;
  if (terms.every((t) => h.core.includes(t) || h.badges.includes(t))) return 4;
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
  // worked out from the whole mailbox (plan 48): the last direct contact either way, or none at all
  // (a connection request is not a message: the first one is still to be written)
  if (p.contact) {
    const v = contactViewOf(p);
    return v.via === 'request' ? undefined : v.lastAt;
  }
  const b = p.strengthBreakdown;
  if (!b) {
    // before closeness is worked out, the connect date can sit in "last interaction": it is the one thing on that day
    // (a single interaction, on the day they connected), so it is not a touch (audit NU-13)
    const day = p.linkedinConnectedOn?.slice(0, 10);
    if (day && p.lastInteractionAt?.slice(0, 10) === day && (p.interactionCount ?? 0) <= 1) return undefined;
    return p.lastInteractionAt;
  }
  return b.lastConversationAt ?? (interactionCount(b.counts) > 0 ? p.lastInteractionAt : undefined);
}

/** "March 2024": the month a LinkedIn connection began, or undefined for a date that is not one. */
function monthAndYear(iso: string | undefined): string | undefined {
  if (!iso || !/^\d{4}-\d{2}/.test(iso) || Number.isNaN(Date.parse(iso))) return undefined;
  // a bare date ("2024-03-27") is a day, not a moment: read it in UTC so it never slips to the day before
  return new Date(iso).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/**
 * What a LinkedIn connect date says, and no more: "Connected on LinkedIn in March 2024". Accepting a connection is not
 * meeting someone and not being in touch, so nothing built from this date says "met" or "contact" (audit NU-13). The
 * People list, the person page and the chat's cards all say it this way.
 */
export function linkedInConnectedWords(p: Pick<Person, 'linkedinConnectedOn'>): string | undefined {
  const when = monthAndYear(p.linkedinConnectedOn);
  return when ? `Connected on LinkedIn in ${when}` : undefined;
}

const WARM_UP_DONE: Record<string, string> = {
  view_profile: 'Viewed their LinkedIn',
  react_post: 'Liked their post',
  comment_post: 'Commented on their post',
  follow: 'Followed them on LinkedIn',
};

/**
 * The newest warm-up step the student (or Orbit for them) did on LinkedIn, in plain words with its time: "Followed
 * them on LinkedIn" and the day. It is a touch even when no message was sent, so a warm-up that was stopped after two
 * steps never reads "last touch: never" (audit PL-24).
 */
export function lastWarmUpStep(
  chat: { warmUp?: { actions: { kind: string; doneAt?: string }[] } } | undefined,
): { words: string; at: string } | undefined {
  const done = (chat?.warmUp?.actions ?? [])
    .filter((a): a is { kind: string; doneAt: string } => !!a.doneAt)
    .sort((a, b) => b.doneAt.localeCompare(a.doneAt))[0];
  return done ? { words: WARM_UP_DONE[done.kind] ?? 'Engaged on LinkedIn', at: done.doneAt } : undefined;
}

export type PeopleFilter =
  | 'all'
  | 'alumni'
  | 'strong'
  | 'chats'
  | 'targets'
  | 'recruiters'
  | 'quiet'
  | 'talked'
  | 'not_talked'
  | 'hidden';
/**
 * How many people each choice of the People filter holds, so every choice says so and not one alone (audit PL-37).
 * `known` is the list the other choices read, `everyone` the pool "Hidden" reads (it holds the hidden people too).
 */
export function filterCounts<P extends Person>(
  known: P[],
  everyone: P[],
  opts: {
    activeChat: Set<string>;
    targetNames: Set<string>;
    quiet?: Set<string>;
    talked?: Set<string>;
    notTalked?: Set<string>;
  },
): Record<PeopleFilter, number> {
  // counted, not listed, and in one go through the people: going through everyone once for each choice held the page
  // up on every visit
  const out: Record<PeopleFilter, number> = {
    all: 0,
    alumni: 0,
    strong: 0,
    chats: 0,
    targets: 0,
    recruiters: 0,
    quiet: 0,
    talked: 0,
    not_talked: 0,
    hidden: 0,
  };
  for (const p of known) {
    if (!listable(p)) continue;
    out.all++;
    for (const filter of COUNTED) if (fits(p, filter, opts)) out[filter]++;
  }
  for (const p of everyone) if (p.hiddenAt) out.hidden++;
  return out;
}
/** Every choice that narrows the people the student knows ("Everyone" holds them all, "Hidden" reads another pool). */
const COUNTED: PeopleFilter[] = [
  'alumni',
  'strong',
  'chats',
  'targets',
  'recruiters',
  'quiet',
  'talked',
  'not_talked',
];

/** Whether one filter of the People page keeps this person. */
function inFilter(
  p: Person,
  filter: PeopleFilter,
  opts: {
    activeChat: Set<string>;
    targetNames: Set<string>;
    quiet?: Set<string>;
    talked?: Set<string>;
    notTalked?: Set<string>;
  },
): boolean {
  if (filter === 'hidden') return !!p.hiddenAt;
  return listable(p) && fits(p, filter, opts);
}

/** A person any choice but "Hidden" may hold. */
const listable = (p: Person): boolean => p.isHuman && !p.hiddenAt;

/** Whether a choice that narrows the list keeps this person, who is `listable`. */
function fits(
  p: Person,
  filter: PeopleFilter,
  opts: {
    activeChat: Set<string>;
    targetNames: Set<string>;
    quiet?: Set<string>;
    talked?: Set<string>;
    notTalked?: Set<string>;
  },
): boolean {
  switch (filter) {
    case 'alumni':
      return !!p.isAlumni;
    case 'strong':
      return p.strength >= 0.6;
    case 'chats':
      return opts.activeChat.has(p.id);
    case 'targets':
      return (
        opts.targetNames.has((p.currentOrganizationRaw ?? '').toLowerCase()) ||
        (!!p.currentOrganizationRaw && opts.targetNames.has(normalizeCompany(p.currentOrganizationRaw)))
      );
    case 'recruiters':
      return p.relationshipType === 'recruiter' || isRecruiter(p.currentTitle ?? p.headline ?? undefined);
    case 'quiet':
      return !!opts.quiet?.has(p.id);
    case 'talked':
      return !!opts.talked?.has(p.id);
    case 'not_talked':
      return !!opts.notTalked?.has(p.id);
    default:
      return true;
  }
}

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
    /** engine/contact `talkedSets` */
    talked?: Set<string>;
    notTalked?: Set<string>;
    stageRank?: Map<string, number>;
  },
): P[] {
  const terms = searchTerms(opts.query ?? '');
  const filter = opts.filter ?? 'all';
  const sort = opts.sort ?? 'strength';
  const place = (p: P) => opts.stageRank?.get(p.id) ?? Number.MAX_SAFE_INTEGER;
  // a typed search lists the best matches first ("dan" finds Daniel before Jordan); the chosen order breaks ties
  const ranks = new Map<string, number>();
  const cold = new Set<string>();
  return people
    .filter((p) => {
      if (!inFilter(p, filter, opts)) return false;
      if (terms.length) {
        const r = matchRank(p, terms);
        if (r === undefined) return false;
        ranks.set(p.id, r);
      }
      if (isColdPitch(p)) cold.add(p.id);
      return true;
    })
    .sort(
      (a, b) =>
        // cold pitches stay in the list, after everyone else
        (cold.has(a.id) ? 1 : 0) - (cold.has(b.id) ? 1 : 0) ||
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
