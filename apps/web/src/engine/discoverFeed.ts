/**
 * Discover's feed of new people (plan 17 D): people not in the student's network, found on LinkedIn by searches
 * built from their goals, their resume and who they actually write to (core/recommend/discover.ts), a page at a time
 * with LinkedIn's cursor. Pages are kept in this browser (the `kv` table), so a reload shows the same people and the
 * next scroll continues each search where it stopped; tomorrow's searches pick up the same cursors.
 *
 * Nobody is added to Orbit until the student acts on a card (save, warm up, write, ask for an intro). People already
 * in Orbit (by LinkedIn member id, profile link, or name and company), the student themself, and people the student
 * turned down never come back. LinkedIn searches are rationed: Orbit's proxy allows 100 search calls a day per
 * account and lets Discover's searches fill at most 70 of them (orbit-connectors LEDGER_CEILINGS, shared with chat
 * and the Map search), and Discover itself runs at most DISCOVER_SEARCHES_PER_DAY; when either runs out the feed
 * says "more tomorrow".
 */
import type {
  CoffeeChat,
  DiscoverQuery,
  DiscoverReason,
  DiscoverScore,
  DismissSignal,
  Person,
  Recommendation,
  User,
  WhyReason,
} from '@orbit/core';
import {
  buildDiscoverProfile,
  buildWarmUpPlan,
  cleanName,
  cleanRole,
  DISCOVER_MIN_MATCH,
  DISCOVER_MIN_SCORE,
  directorOrAbove,
  discoverQueries,
  isSmallCompany,
  junkProfile,
  keptOutOfSuggestions,
  linkedInSlug,
  looksLikeSchool,
  newId,
  nextDiscoverQuery,
  normalizeCompany,
  rankScore,
  roleFromHeadline,
  scoreDiscoverCandidate,
  stripDiacritics,
  tieBand,
  titleStatus,
  whyFromReasons,
  whyThem,
  worthSuggesting,
} from '@orbit/core';
import { feedback } from '../db/repo';
import { allPeople } from '../db/rows';
import { db } from '../db/schema';
import { callApi, isServerUser } from '../integrations/orbitApi';
import type { LinkedInFound } from '../integrations/unipile';
import { isOffline } from '../state/useOnline';
import { evaluateImmediateSuggestions, recommendationsRefresh, startWarmUpOrOutreach } from './brief';
import { attachProfiles, myBackground } from './discoverProfiles';
import { addLinkedInFound, linkedInSearchReady, rememberFound, searchLinkedInLive } from './linkedinSearch';
import {
  type LoadedPointContext,
  loadPointContext,
  type PersonPoint,
  personPoints,
  whySignalsFor,
} from './personPoints';
import type { DeepProfile, MyBackground } from './profileLines';
import { reachOutCandidates, reachOutWorthIt } from './reachOut';
import { realHow } from './realHow';
import { introducerIdFor, isColdRecommendation, loadDiscoverSignals, waitingOnThem } from './recommend';
import { currentResumeFacets } from './resume';

/** LinkedIn searches Discover may run per account per day, well inside the proxy's 70 for Discover (of 100). */
export const DISCOVER_SEARCHES_PER_DAY = 15;
/** One "load more" runs at most this many searches, and stops once it has this many new people. */
const MAX_CALLS_PER_LOAD = 4;
const ENOUGH_NEW = 8;
/** How many new people at one company a friend there is suggested to introduce. */
const INTROS_PER_COLLEAGUE = 2;
/** People kept in the browser's feed; the oldest beyond this are dropped (they can be found again). */
const KEEP = 600;

const stateKey = (userId: string) => `discoverFeed:${userId}`;

/** A person a search found, as the feed keeps them. */
export interface FoundEntry {
  memberId: string;
  name: string;
  headline?: string;
  /** read from the headline's first part ("Software Engineer at Stripe") */
  title?: string;
  company?: string;
  location?: string;
  profileUrl?: string;
  pictureUrl?: string;
  distance?: number;
  mutualCount?: number;
  /** found by a search filtered on the student's school: LinkedIn matched it in their education */
  schoolEvidence?: boolean;
  queryKey: string;
  /** what the search that found them was for ("Cornell alumni at Stripe") */
  why: string;
  seenAt: string;
}

export type FoundAction = 'save' | 'warm_up' | 'write' | 'intro';

export interface FeedState {
  v: 1;
  /** the UTC day the counters belong to (the proxy counts by UTC day too) */
  day: string;
  searches: number;
  /** the day the proxy said the account had run all its searches */
  limitDay?: string;
  queries: Record<string, { cursor?: string; pages: number; done?: boolean }>;
  people: FoundEntry[];
  dismissed: { memberId: string; reason: string; title?: string; company?: string; at: string }[];
  acted: { memberId: string; personId: string; action: FoundAction; at: string }[];
  /** people a Refresh moved out for a new set: not shown again for two weeks */
  rotated?: { memberId: string; at: string }[];
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

function freshState(now: Date): FeedState {
  return { v: 1, day: dayOf(now), searches: 0, queries: {}, people: [], dismissed: [], acted: [] };
}

export async function readFeedState(userId: string, now = new Date()): Promise<FeedState> {
  const row = await db.kv.get(stateKey(userId));
  const v = row?.value as FeedState | undefined;
  const s = v && v.v === 1 && Array.isArray(v.people) ? v : freshState(now);
  // a new day: the day's counters start again, the cursors stay
  if (s.day !== dayOf(now)) return { ...s, day: dayOf(now), searches: 0 };
  return s;
}

async function saveFeedState(userId: string, s: FeedState): Promise<void> {
  const people = s.people.length > KEEP ? s.people.slice(-KEEP) : s.people;
  await db.kv.put({ key: stateKey(userId), value: { ...s, people } });
}

/** Changes to the feed state, one at a time per student: a write never lands on top of another's half-done one. */
const writing = new Map<string, Promise<unknown>>();
function serial<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const before = writing.get(userId) ?? Promise.resolve();
  const next = before.then(fn, fn);
  writing.set(
    userId,
    next.catch(() => undefined),
  );
  return next;
}

/**
 * Take one of today's Discover searches for a search outside the feed (the people at a company with no warm path,
 * engine/companyFinds.ts): the same daily budget, so the two never run more than DISCOVER_SEARCHES_PER_DAY together.
 * False when none are left today, or LinkedIn said the account had run all of its searches.
 */
export function takeDiscoverSearch(userId: string, now = new Date()): Promise<boolean> {
  return serial(userId, async () => {
    const s = await readFeedState(userId, now);
    if (s.limitDay === dayOf(now) || s.searches >= DISCOVER_SEARCHES_PER_DAY) return false;
    await saveFeedState(userId, { ...s, searches: s.searches + 1 });
    return true;
  });
}

/** How many of today's Discover searches are left (0 once LinkedIn said the account ran all of its searches). */
export async function discoverSearchesLeft(userId: string, now = new Date()): Promise<number> {
  const s = await readFeedState(userId, now);
  return s.limitDay === dayOf(now) ? 0 : Math.max(0, DISCOVER_SEARCHES_PER_DAY - s.searches);
}

/** LinkedIn said the account ran all of today's searches: Discover and the company lookups stop until tomorrow. */
export function noteDiscoverLimit(userId: string, now = new Date()): Promise<void> {
  return serial(userId, async () => {
    const s = await readFeedState(userId, now);
    await saveFeedState(userId, { ...s, limitDay: dayOf(now) });
  });
}

/**
 * Save what a load of more people found. A search takes seconds, and the student may dismiss or act on a card
 * meanwhile: those lists are theirs, so they are read fresh at save time, never written back from the load's copy.
 */
function saveLoaded(userId: string, s: FeedState, base = s.searches): Promise<void> {
  return serial(userId, async () => {
    const latest = await readFeedState(userId);
    await saveFeedState(userId, {
      ...s,
      // searches a company lookup took meanwhile (takeDiscoverSearch) stay counted: this load adds its own on top
      searches: latest.day === s.day ? latest.searches + Math.max(0, s.searches - base) : s.searches,
      limitDay: s.limitDay ?? latest.limitDay,
      dismissed: latest.dismissed,
      acted: latest.acted,
      rotated: latest.rotated,
    });
  });
}

const looseName = (s: string | undefined) =>
  stripDiacritics(s ?? '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Who Orbit already has, by every key a search result can match on. */
function orbitIdentities(people: Person[], user: Pick<User, 'fullName' | 'linkedinUrl'>) {
  const members = new Set<string>();
  const slugs = new Set<string>();
  const nameCompany = new Set<string>();
  for (const p of people) {
    if (p.linkedinMemberId) members.add(p.linkedinMemberId);
    if (p.linkedinSlug) slugs.add(p.linkedinSlug.toLowerCase());
    const co = normalizeCompany(p.currentOrganizationRaw);
    if (co) nameCompany.add(`${looseName(p.displayName)}|${co}`);
  }
  const me = linkedInSlug(user.linkedinUrl);
  if (me) slugs.add(me.toLowerCase());
  const myName = looseName(user.fullName);
  return (f: Pick<FoundEntry, 'memberId' | 'profileUrl' | 'name' | 'company'>) => {
    if (members.has(f.memberId)) return true;
    const slug = linkedInSlug(f.profileUrl)?.toLowerCase();
    if (slug && slugs.has(slug)) return true;
    const co = normalizeCompany(f.company);
    if (co && nameCompany.has(`${looseName(f.name)}|${co}`)) return true;
    return !!myName && looseName(f.name) === myName;
  };
}

const sameSchool = (a: string | undefined, b: string | undefined) => {
  const x = looseName(a);
  const y = looseName(b);
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
};

/** A search result as the feed keeps it (exported for the simulation, which stores pages the way a search does). */
export function entryFrom(
  f: LinkedInFound,
  q: { key: string; why: string; school?: string; company?: string; title?: string },
  school: string,
  at: string,
) {
  const { title, org } = roleFromHeadline(f.headline);
  return {
    memberId: f.memberId,
    name: f.name,
    headline: f.headline,
    // a role, never a self-description ("Experienced and versatile Product Manager" is a Product Manager)
    title: cleanRole(title),
    // LinkedIn's company filter matched their current company: it stands when the headline names none
    company: org ?? (q.company?.trim() || undefined),
    location: f.location,
    profileUrl: f.profileUrl,
    pictureUrl: f.pictureUrl,
    distance: f.distance,
    mutualCount: f.mutualCount,
    schoolEvidence: !!q.school && sameSchool(q.school, school),
    queryKey: q.key,
    why: q.why,
    seenAt: at,
  } satisfies FoundEntry;
}

/** Everything the feed scores with: the student's profile for Discover, and who is already in Orbit. */
async function loadContext(user: User, now = new Date(), listed?: Person[]) {
  const [goals, userGoals, targetCompanies, resumeFacets, people, state] = await Promise.all([
    db.goals.get(user.id),
    db.userGoals.where('userId').equals(user.id).toArray(),
    db.targetCompanies.where('userId').equals(user.id).toArray(),
    currentResumeFacets(user.id),
    listed ?? allPeople(user.id),
    readFeedState(user.id, now),
  ]);
  const foundDismissed: DismissSignal[] = state.dismissed.map((d) => ({
    reason: d.reason,
    title: d.title,
    company: d.company,
  }));
  const signals = await loadDiscoverSignals(user.id, foundDismissed);
  const profile = buildDiscoverProfile({
    user,
    goals,
    userGoals: userGoals.filter((g) => !g.deletedAt),
    targetCompanies,
    resumeFacets,
    outreach: signals.outreach,
    dismissed: signals.dismissed,
  });
  return { profile, people, state };
}

export type LoadMoreOutcome =
  | { status: 'ok'; added: number }
  /** LinkedIn is not connected live in this browser */
  | { status: 'not_connected' }
  /** nothing to search for yet: no goals, target companies or school */
  | { status: 'no_queries' }
  /** Discover's share of today's searches is used: more tomorrow */
  | { status: 'budget' }
  /** the proxy says the account ran all of today's LinkedIn searches */
  | { status: 'limit'; message: string }
  /** every search has run out of pages */
  | { status: 'exhausted' }
  | { status: 'error'; message: string };

const inflight = new Map<string, Promise<LoadMoreOutcome>>();

/**
 * Fetch the next page(s) of new people: the next search by weight (core nextDiscoverQuery), from its saved cursor,
 * until enough new people came in or this load's searches are used. One load at a time per student.
 */
export function loadMoreDiscover(
  user: User,
  opts: { fetch?: typeof fetch; now?: Date } = {},
): Promise<LoadMoreOutcome> {
  // an Orbit account's LinkedIn is linked on the server, never in this browser: the server searches for it. Asking
  // this browser's LinkedIn said "Connect LinkedIn" to everyone signed in, though theirs was connected.
  if (isServerUser(user.id)) return findMoreOnServer(user, { ...(opts.now ? { now: opts.now } : {}) });
  const running = inflight.get(user.id);
  if (running) return running;
  const p = loadMore(user, opts).finally(() => inflight.delete(user.id));
  inflight.set(user.id, p);
  return p;
}

async function loadMore(user: User, opts: { fetch?: typeof fetch; now?: Date }): Promise<LoadMoreOutcome> {
  const now = opts.now ?? new Date();
  if (!(await linkedInSearchReady(user))) return { status: 'not_connected' };
  const { profile, people, state } = await loadContext(user, now);
  const today = dayOf(now);
  if (state.limitDay === today)
    return { status: 'limit', message: 'LinkedIn searches are used up for today.' };
  if (state.searches >= DISCOVER_SEARCHES_PER_DAY) return { status: 'budget' };
  const queries = discoverQueries(profile);
  if (!queries.length) return { status: 'no_queries' };
  const known = orbitIdentities(people, user);
  const base = state.searches;
  const skip = new Set([
    ...state.people.map((p) => p.memberId),
    ...state.dismissed.map((d) => d.memberId),
    ...state.acted.map((a) => a.memberId),
  ]);
  let added = 0;
  // how many of them a page would show: at most FOUND_PER_COMPANY from a company, so one search at one company is
  // never enough and the next search (another company, another role) runs too
  let mixed = 0;
  const perCompany = new Map<string, number>();
  const ran = new Set<string>();
  let calls = 0;
  const at = now.toISOString();
  while (calls < MAX_CALLS_PER_LOAD && mixed < ENOUGH_NEW) {
    if (state.searches >= DISCOVER_SEARCHES_PER_DAY) {
      await saveLoaded(user.id, state, base);
      return added ? { status: 'ok', added } : { status: 'budget' };
    }
    const q = nextDiscoverQuery(queries, state.queries);
    if (!q) break;
    // a second page of a search this load already ran adds no new company: it waits for the next load
    if (ran.has(q.key) && added) break;
    ran.add(q.key);
    const progress = state.queries[q.key] ?? { pages: 0 };
    const r = await searchLinkedInLive(user, q.keywords, {
      filters: { title: q.title, company: q.company, school: q.school, location: q.location },
      cursor: progress.cursor,
      fetch: opts.fetch,
    });
    calls++;
    state.searches++;
    if (!r.ok) {
      if (r.limit) state.limitDay = today;
      await saveLoaded(user.id, state, base);
      if (added) return { status: 'ok', added };
      return r.limit ? { status: 'limit', message: r.message } : { status: 'error', message: r.message };
    }
    progress.pages++;
    progress.cursor = r.cursor;
    if (!r.cursor || !r.people.length) progress.done = true;
    state.queries[q.key] = progress;
    for (const f of r.people) {
      const entry = entryFrom(f, q, user.school, at);
      if (skip.has(f.memberId)) {
        // found again by another search: keep the newer photo and count, and a school match as evidence
        const prev = state.people.find((p) => p.memberId === f.memberId);
        if (prev) {
          prev.pictureUrl = f.pictureUrl ?? prev.pictureUrl;
          prev.mutualCount = f.mutualCount ?? prev.mutualCount;
          prev.schoolEvidence ||= entry.schoolEvidence;
        }
        continue;
      }
      if (known(entry)) continue;
      skip.add(f.memberId);
      state.people.push(entry);
      added++;
      const co = normalizeCompany(entry.company);
      const n = co ? (perCompany.get(co) ?? 0) : 0;
      if (co) perCompany.set(co, n + 1);
      if (n < FOUND_PER_COMPANY) mixed++;
    }
  }
  await saveLoaded(user.id, state, base);
  if (added) return { status: 'ok', added };
  return nextDiscoverQuery(queries, state.queries) ? { status: 'ok', added: 0 } : { status: 'exhausted' };
}

// ---- new people through Orbit's server (account mode) --------------------------------------------------------------

/** At most this many searches go to the server in one ask, best first; it runs at most four of them. */
const SERVER_QUERIES = 6;
/** LinkedIn member ids sent as "already have them": the newest this many. */
const EXCLUDE_MAX = 2000;

/** The searches not run out yet, best first by the weight nextDiscoverQuery picks by (each once). */
function queriesInOrder(
  queries: DiscoverQuery[],
  progress: FeedState['queries'],
  n: number,
): DiscoverQuery[] {
  const out: DiscoverQuery[] = [];
  const seen: Record<string, { pages: number; done?: boolean }> = { ...progress };
  for (let i = 0; i < n; i++) {
    const q = nextDiscoverQuery(queries, seen);
    if (!q) break;
    out.push(q);
    seen[q.key] = { pages: seen[q.key]?.pages ?? 0, done: true };
  }
  return out;
}

/**
 * New people for an Orbit account, found by Orbit's server (POST /discover/refresh): people a search there found
 * before and nobody was shown yet, then LinkedIn searches built from the student's goals, through the LinkedIn linked
 * on the server. The server keeps everyone it finds (orbit.recommendations), never sends anyone shown in the last two
 * weeks or already in Orbit, and holds Discover's searches to their daily share; this browser keeps the people it gets
 * in its feed the way a search from its own LinkedIn does (loadMoreDiscover), and counts the searches against the
 * same day. With today's searches used here (company lookups take from them too) only the people found before are
 * asked for.
 */
export function findMoreOnServer(
  user: User,
  opts: { now?: Date; want?: number; exclude?: string[] } = {},
): Promise<LoadMoreOutcome> {
  const running = inflight.get(user.id);
  if (running) return running;
  const p = fromServer(user, opts).finally(() => inflight.delete(user.id));
  inflight.set(user.id, p);
  return p;
}

async function fromServer(
  user: User,
  opts: { now?: Date; want?: number; exclude?: string[] },
): Promise<LoadMoreOutcome> {
  const now = opts.now ?? new Date();
  const { profile, people, state } = await loadContext(user, now);
  const today = dayOf(now);
  const queries = discoverQueries(profile);
  const spent = state.limitDay === today || state.searches >= DISCOVER_SEARCHES_PER_DAY;
  const asking = spent ? [] : queriesInOrder(queries, state.queries, SERVER_QUERIES);
  const exclude = [
    ...new Set([
      ...(opts.exclude ?? []),
      ...state.people.map((p) => p.memberId),
      ...state.dismissed.map((d) => d.memberId),
      ...state.acted.map((a) => a.memberId),
      ...(state.rotated ?? []).map((r) => r.memberId),
    ]),
  ].slice(-EXCLUDE_MAX);
  const r = await callApi('/discover/refresh', {
    queries: asking.map((q) => ({
      key: q.key,
      ...(q.keywords ? { keywords: q.keywords } : {}),
      ...(q.title ? { title: q.title } : {}),
      ...(q.company ? { company: q.company } : {}),
      ...(q.school ? { school: q.school } : {}),
      ...(q.location ? { location: q.location } : {}),
      why: q.why,
      ...(state.queries[q.key]?.cursor ? { cursor: state.queries[q.key]!.cursor } : {}),
    })),
    exclude,
    want: opts.want ?? ENOUGH_NEW,
  });
  if (!r.ok) return { status: 'error', message: r.message };
  const v = r.value;
  if (!v.ok) {
    if (v.reason === 'not_connected') return { status: 'not_connected' };
    if (v.reason === 'budget') return { status: 'budget' };
    if (v.reason === 'limit') {
      await noteDiscoverLimit(user.id, now);
      return { status: 'limit', message: 'LinkedIn searches are used up for today.' };
    }
    return {
      status: 'error',
      message:
        v.reason === 'unconfigured'
          ? "LinkedIn search is not set up on Orbit's server yet."
          : 'LinkedIn did not answer just now.',
    };
  }
  const base = state.searches;
  state.searches += v.searches;
  if (v.stopped === 'limit') state.limitDay = today;
  for (const [key, p] of Object.entries(v.progress)) {
    const had = state.queries[key] ?? { pages: 0 };
    state.queries[key] = { pages: had.pages + 1, cursor: p.cursor, ...(p.done ? { done: true } : {}) };
  }
  const known = orbitIdentities(people, user);
  const skip = new Set([
    ...state.people.map((p) => p.memberId),
    ...state.dismissed.map((d) => d.memberId),
    ...state.acted.map((a) => a.memberId),
  ]);
  const byKey = new Map(queries.map((q) => [q.key, q]));
  const at = now.toISOString();
  let added = 0;
  for (const f of v.people) {
    if (!f.memberId || !f.name || skip.has(f.memberId)) continue;
    const q = byKey.get(f.queryKey);
    const entry = entryFrom(
      f,
      { ...(q ?? {}), key: f.queryKey, why: q?.why || f.why || 'Fits your goals' },
      user.school,
      at,
    );
    if (known(entry)) continue;
    skip.add(f.memberId);
    state.people.push(entry);
    added++;
  }
  await saveLoaded(user.id, state, base);
  if (added) return { status: 'ok', added };
  if (v.stopped === 'limit') return { status: 'limit', message: 'LinkedIn searches are used up for today.' };
  if (spent && state.limitDay === today && !v.people.length)
    return { status: 'limit', message: 'LinkedIn searches are used up for today.' };
  if (v.stopped === 'budget' || (spent && !v.people.length)) return { status: 'budget' };
  if (v.stopped === 'not_connected') return { status: 'not_connected' };
  if (v.stopped === 'error' || v.stopped === 'unconfigured')
    return { status: 'error', message: 'LinkedIn did not answer just now.' };
  if (!queries.length) return { status: 'no_queries' };
  return nextDiscoverQuery(queries, state.queries) ? { status: 'ok', added: 0 } : { status: 'exhausted' };
}

// ---- the view ----------------------------------------------------------------------------------------------------

/** The three meters on a card and the score the page ranks by (core rankScore), each 0..1. */
export interface CardMetrics {
  /** how well they fit the student's goals */
  match: number;
  /** how warm the path to them is */
  reach: number;
  /** how likely they are to answer the student */
  odds: number;
  score: number;
}

export interface FoundCard {
  kind: 'found';
  /** the large picture their profile brought, once Orbit has read it (engine/discoverProfiles) */
  photoUrl?: string;
  /** the add id ("li:" + member id) */
  id: string;
  entry: FoundEntry;
  /** their name as a card shows it ("CHAYA M." reads "Chaya M.") */
  name: string;
  /** their role, never a self-description from the headline */
  role?: string;
  scored: DiscoverScore;
  /** why them, strongest first: a specific reason leads */
  why: WhyReason[];
  metrics: CardMetrics;
  reason: DiscoverReason;
  /** the one action the card leads with */
  action: FoundAction;
  /** someone the student knows well at their company, who could introduce them */
  colleague?: {
    personId: string;
    firstName: string;
    name?: string;
    /** when the student and this friend were last in touch */
    lastAt?: string;
  };
  /** others in the student's network at their company, when it is a small one: how many, and two of them */
  crew?: { count: number; names: string[] };
  /** the student's own school, for the card's lines */
  mySchool?: string;
  /** their LinkedIn profile, when Orbit has read it (engine/discoverProfiles), and where the student has been */
  profile?: DeepProfile;
  me?: MyBackground;
}

export interface NetworkCard {
  kind: 'network';
  id: string;
  rec: Recommendation;
  person: Person;
  name: string;
  why: WhyReason[];
  /** what else is worth knowing about them (personPoints) */
  points: PersonPoint[];
  metrics: CardMetrics;
  /** an intro when someone on the route can introduce them, a warm-up when they know the student only from
   * LinkedIn, a first message when they know each other */
  action: 'intro' | 'warm_up' | 'write';
  reason?: { code: string; text: string };
  introducer?: Person;
  /** how many people the student knows well who know them too */
  shared?: number;
  /** the student's own school, for the card's lines */
  mySchool?: string;
  /** their LinkedIn profile, when Orbit has read it (engine/discoverProfiles), and where the student has been */
  profile?: DeepProfile;
  me?: MyBackground;
}

export type DiscoverCard = FoundCard | NetworkCard;

export interface DiscoverView {
  /** new people worth meeting, best first */
  found: FoundCard[];
  /** people in the network worth reaching now: saved first, then by score */
  network: NetworkCard[];
  /** the proactive picks at the top: the strongest few, each with one action */
  suggestions: DiscoverCard[];
  /** everything else, best first (saved people lead) */
  feed: DiscoverCard[];
  connected: boolean;
  searchesLeft: number;
  limitToday: boolean;
  /** every search Discover would run has no more pages */
  exhausted: boolean;
  hasQueries: boolean;
  warmUpEnabled: boolean;
}

/** Warm or closer: the student knows them well enough to ask a favour. */
function knowsWell(p: Person): boolean {
  const band = p.tieBand ?? tieBand(p.tieScore ?? p.strength * 100);
  return band === 'warm' || band === 'strong' || band === 'close';
}

/** How many picks "Suggested for you" holds at most, and how many from one company. */
const PICKS = 4;
const PICKS_PER_COMPANY = 2;

/**
 * New people on the page from one company at most, so a page is a mix and never one search's answer: the others wait
 * their turn and come with a later Refresh. When that leaves the page short (a student with one target company),
 * the best of the ones waiting fill it up to FOUND_MIN.
 */
export const FOUND_PER_COMPANY = 2;
const FOUND_MIN = 6;

/** The cards to show, best first, at most `per` from a company (a card with no company always shows). */
export function spreadByCompany<T>(
  cards: T[],
  companyOf: (c: T) => string,
  opts: { per?: number; min?: number } = {},
): T[] {
  const per = opts.per ?? FOUND_PER_COMPANY;
  const count = new Map<string, number>();
  const shown = new Set<T>();
  for (const c of cards) {
    const co = companyOf(c);
    if (co) {
      const n = count.get(co) ?? 0;
      if (n >= per) continue;
      count.set(co, n + 1);
    }
    shown.add(c);
  }
  for (const c of cards) {
    if (shown.size >= (opts.min ?? 0)) break;
    shown.add(c);
  }
  return cards.filter((c) => shown.has(c));
}

/**
 * A screen of the feed, and how many of its cards one company may have: no fourth card from the same company within
 * a screen, so a page is a mix of places and not one employer's whole team.
 */
export const SCREEN_CARDS = 8;
export const PER_COMPANY_PER_SCREEN = 3;

/**
 * The cards in their order, except that a card which would be one more than `per` from its company within `window`
 * cards in a row waits for the next gap. Nobody is dropped: they come on a later screen. A card with no company, and
 * one `keep` names (a saved person, who leads the list by the student's own choice), never wait.
 */
export function limitPerScreen<T>(
  cards: T[],
  companyOf: (c: T) => string,
  keep: (c: T) => boolean = () => false,
  o: { window?: number; per?: number } = {},
): T[] {
  const window = o.window ?? SCREEN_CARDS;
  const per = o.per ?? PER_COMPANY_PER_SCREEN;
  const out: T[] = [];
  const waiting = [...cards];
  while (waiting.length) {
    const count = new Map<string, number>();
    for (const c of out.slice(-(window - 1))) {
      const co = companyOf(c);
      if (co && !keep(c)) count.set(co, (count.get(co) ?? 0) + 1);
    }
    const next = waiting.findIndex((c) => {
      const co = companyOf(c);
      return !co || keep(c) || (count.get(co) ?? 0) < per;
    });
    // only one company is left: it fills what is left
    out.push(...waiting.splice(next < 0 ? 0 : next, 1));
  }
  return out;
}

const cardCompany = (c: DiscoverCard) =>
  normalizeCompany(c.kind === 'found' ? c.entry.company : c.person.currentOrganizationRaw);
const cardRole = (c: DiscoverCard) => (c.kind === 'found' ? c.role : c.person.currentTitle);
/** The person who is the way in: the friend at their company, or the introducer on the route. */
const wayIn = (c: DiscoverCard) => (c.kind === 'found' ? c.colleague?.personId : c.introducer?.id);

/**
 * Could this card be a pick: worth writing to now with one clear action. Not someone far out on LinkedIn with no way
 * in, a director or VP with no one to introduce them, a name with only an initial, or a card whose action is to save.
 */
export function pickable(c: DiscoverCard): boolean {
  if (c.kind === 'network' && c.rec.status === 'saved') return false;
  if (c.action === 'save') return false;
  if (cleanName(c.name).quality !== 'full') return false;
  if (c.kind === 'found' && (c.entry.distance ?? 3) >= 3 && !c.colleague) return false;
  if (directorOrAbove(cardRole(c)) && !wayIn(c)) return false;
  return !!c.why[0]?.anchor;
}

/**
 * The proactive picks: the strongest few by the score the feed is ranked by, at most two at one company and one per
 * friend asked for an intro, so the row is four different reasons to write today.
 */
export function pickSuggestions(cards: DiscoverCard[], n = PICKS): DiscoverCard[] {
  const perCompany = new Map<string, number>();
  const asked = new Set<string>();
  const out: DiscoverCard[] = [];
  for (const c of [...cards].sort((a, b) => b.metrics.score - a.metrics.score)) {
    if (out.length >= n) break;
    if (!pickable(c)) continue;
    const co = cardCompany(c);
    const via = wayIn(c);
    if (co && (perCompany.get(co) ?? 0) >= PICKS_PER_COMPANY) continue;
    if (via && asked.has(via)) continue;
    if (co) perCompany.set(co, (perCompany.get(co) ?? 0) + 1);
    if (via) asked.add(via);
    out.push(c);
  }
  return out;
}

function foundAction(scored: DiscoverScore, colleague: boolean, warmUpEnabled: boolean): FoundAction {
  if (colleague) return 'intro';
  if (scored.reach < 0.2) return 'save';
  return warmUpEnabled ? 'warm_up' : 'write';
}

/** One person, once: by name and company. The stronger card stays. */
function dedupe<T extends DiscoverCard>(cards: T[]): T[] {
  const seen = new Set<string>();
  return cards.filter((c) => {
    const co = cardCompany(c);
    const k = `${looseName(c.name)}|${co}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Who in the student's network is at a company small enough for them to know each other (core isSmallCompany: "also at
 * Google" says nothing). Names are handed out once each while there are others, so two cards from one company do not
 * say the same thing: people in the same line of work first, then those the student has been in touch with.
 */
export function networkAround(people: readonly Person[]) {
  const orgs = new Map<string, Person[]>();
  const keys = new Map<string, string>();
  const orgKey = (raw?: string) => {
    if (!raw) return '';
    let k = keys.get(raw);
    if (k === undefined) {
      k = looksLikeSchool(raw) ? '' : normalizeCompany(raw);
      keys.set(raw, k);
    }
    return k;
  };
  const put = (m: Map<string, Person[]>, k: string | undefined, p: Person) => {
    if (!k) return;
    const l = m.get(k);
    if (l) l.push(p);
    else m.set(k, [p]);
  };
  for (const p of people) {
    if (!p.isHuman || p.hiddenAt || keptOutOfSuggestions(p)) continue;
    put(orgs, orgKey(p.currentOrganizationRaw), p);
  }
  const used = new Set<string>();
  const words = (s?: string) => (s ?? '').toLowerCase().match(/[a-z]{4,}/g) ?? [];
  const nameOf = (p: Person) => p.displayName || p.firstName;
  const small = (company?: string) => isSmallCompany(company, orgs.get(orgKey(company))?.length);
  return {
    small,
    crew(company?: string, role?: string, except?: string) {
      const all = (orgs.get(orgKey(company)) ?? []).filter((p) => p.id !== except);
      if (!all.length || !small(company)) return undefined;
      const does = new Set(words(role));
      const rank = (p: Person) =>
        (used.has(p.id) ? -4 : 0) +
        (words(p.currentTitle).some((w) => does.has(w)) ? 2 : 0) +
        (p.lastInteractionAt ? 1 : 0);
      const two = all
        .map((p) => ({ p, r: rank(p) }))
        .sort((a, b) => b.r - a.r || (b.p.strength ?? 0) - (a.p.strength ?? 0))
        .slice(0, 2)
        .map((x) => x.p);
      for (const p of two) used.add(p.id);
      return { count: all.length, names: two.map(nameOf) };
    },
  };
}

/**
 * Score every kept person and lay out the page. Only people with a specific reason to meet them are shown (core
 * worthSuggesting), with a Match and a rank above the floor: when that leaves few, the page says that's everyone
 * rather than padding. Read inside a live query.
 */
export async function discoverView(
  user: User,
  now = new Date(),
  /**
   * `pointCtx`: what the network cards say about their people, when the page read it in its own live query (it reads
   * many tables a LinkedIn sync writes to, so the page keeps it out of this one and passes `readContext: false`:
   * someone it does not cover yet is shown once it does). Without it the view reads it here.
   */
  opts: {
    pointCtx?: LoadedPointContext;
    readContext?: boolean;
    /** new people to leave out, as a Refresh will once it moves the ones on screen out */
    hide?: Iterable<string>;
    /** false: no filling a short page past the per-company cap (a Refresh counts who is really new and mixed) */
    fill?: boolean;
    /** everyone in the network, when the page already has them: the big read, made again on every change otherwise */
    people?: Person[];
    /** new people shown from one company at most (FOUND_PER_COMPANY); Infinity reads everyone who clears the floor */
    perCompany?: number;
  } = {},
): Promise<DiscoverView> {
  const [ctx, connected, settings, recs, chats] = await Promise.all([
    loadContext(user, now, opts.people),
    linkedInSearchReady(user),
    db.settings.get(user.id),
    db.recommendations
      .where('userId')
      .equals(user.id)
      .filter((r) => r.status === 'new' || r.status === 'saved')
      .toArray(),
    db.chats.where('userId').equals(user.id).toArray(),
  ]);
  const { profile, people, state } = ctx;
  const warmUpEnabled = settings?.warmUpEnabled ?? true;
  const known = orbitIdentities(people, user);
  const gone = new Set([
    ...state.dismissed.map((d) => d.memberId),
    ...state.acted.map((a) => a.memberId),
    ...rotatedIds(state, now),
    ...(opts.hide ?? []),
  ]);
  const byOrg = new Map<string, Person[]>();
  for (const p of people) {
    if (keptOutOfSuggestions(p) || !p.isHuman || !knowsWell(p)) continue;
    const k = normalizeCompany(p.currentOrganizationRaw);
    if (k) byOrg.set(k, [...(byOrg.get(k) ?? []), p]);
  }
  const around = networkAround(people);

  // ---- new people ----
  const score = (e: FoundEntry, role: string | undefined, mate?: Person) =>
    scoreDiscoverCandidate(
      {
        name: e.name,
        title: role,
        company: e.company,
        headline: e.headline,
        location: e.location,
        distance: e.distance,
        mutualCount: e.mutualCount,
        schoolEvidence: e.schoolEvidence,
        colleague: mate
          ? { firstName: mate.firstName, strength: mate.strength, name: mate.displayName || mate.firstName }
          : undefined,
        why: e.why,
      },
      profile,
    );
  const candidates: {
    e: FoundEntry;
    role?: string;
    name: string;
    initial: boolean;
    mate?: Person;
    s: DiscoverScore;
  }[] = [];
  for (const e of state.people) {
    if (gone.has(e.memberId) || known(e)) continue;
    // a role read again on every view: a page kept from before keeps a self-description ("Experienced and
    // versatile Product Manager") as its title
    const role = cleanRole(e.title);
    if (junkProfile({ name: e.name, title: role, company: e.company, headline: e.headline })) continue;
    const status = titleStatus(role ?? e.headline);
    if (status === 'student' || status === 'aspiring') continue;
    const n = cleanName(e.name);
    // a friend at the same big company is no way in: only one where people know each other
    const mate = around.small(e.company)
      ? (byOrg.get(normalizeCompany(e.company)) ?? []).sort((a, b) => b.strength - a.strength)[0]
      : undefined;
    candidates.push({
      e,
      role,
      name: n.name,
      initial: n.quality === 'initial',
      mate,
      s: score(e, role, mate),
    });
  }
  candidates.sort((a, b) => b.s.score - a.s.score);
  // one friend at a big company is not an introduction to all of it: each is named as the way in for their
  // INTROS_PER_COLLEAGUE best matches; the others are scored and reasoned without them
  const asked = new Map<string, number>();
  for (const c of candidates) {
    if (!c.mate) continue;
    const n = (asked.get(c.mate.id) ?? 0) + 1;
    asked.set(c.mate.id, n);
    if (n <= INTROS_PER_COLLEAGUE) continue;
    c.mate = undefined;
    c.s = score(c.e, c.role);
  }
  const found: FoundCard[] = [];
  for (const { e, role, name, initial, mate, s } of candidates) {
    const why = whyFromReasons(
      s.reasons,
      {
        title: role,
        company: e.company,
        headline: e.headline,
        mutualCount: e.mutualCount,
        colleague: mate ? { id: mate.id, name: mate.displayName || mate.firstName } : undefined,
      },
      { filler: false },
    );
    const metrics: CardMetrics = {
      match: s.fit,
      reach: s.reach,
      odds: s.odds,
      score: rankScore({ match: s.fit, reach: s.reach, odds: s.odds, initialName: initial }),
    };
    if (!worthSuggesting(why, s.goalLink) || s.fit < DISCOVER_MIN_MATCH || metrics.score < DISCOVER_MIN_SCORE)
      continue;
    found.push({
      kind: 'found',
      id: `li:${e.memberId}`,
      entry: e,
      name,
      role,
      scored: s,
      why,
      metrics,
      reason: { code: why[0]!.kind, text: why[0]!.text },
      action: foundAction(s, !!mate, warmUpEnabled),
      colleague: mate
        ? {
            personId: mate.id,
            firstName: mate.firstName,
            name: mate.displayName || mate.firstName,
            lastAt: mate.lastInteractionAt,
          }
        : undefined,
      mySchool: profile.school,
    });
  }
  found.sort((a, b) => b.metrics.score - a.metrics.score);
  // a mix of companies: the rest of a company's people wait for a later Refresh
  const mixed = spreadByCompany(found, cardCompany, {
    per: opts.perCompany,
    min: opts.fill === false ? 0 : FOUND_MIN,
  });
  found.length = 0;
  found.push(...mixed);
  for (const c of found) c.crew = around.crew(c.entry.company, c.role, c.colleague?.personId);

  // ---- people in the network ----
  const byId = new Map(people.map((p) => [p.id, p]));
  const inChat = new Set(chats.map((c) => c.personId));
  // who is eligible, and the rank, are the Home brief's too (engine/reachOut.ts, audit NU-14): never a cold pitch,
  // nobody already in a chat (the board has them), nobody below the Match and rank floors
  const candidatesNet = reachOutCandidates(recs, byId, inChat);
  const given = opts.pointCtx;
  const covered = (id: string) => opts.readContext !== false || !!given?.forIds.has(id);
  const pointCtx = !candidatesNet.length
    ? undefined
    : opts.readContext === false || (given && candidatesNet.every((x) => given.forIds.has(x.person.id)))
      ? given
      : await loadPointContext(
          user,
          candidatesNet.map((x) => x.person.id),
          now,
          people,
        );
  const network: NetworkCard[] = [];
  for (const { rec, person, rank } of candidatesNet) {
    if (!pointCtx) break;
    if (!covered(person.id)) continue;
    const waiting = waitingOnThem(person.id, pointCtx.touchpoints, now);
    if (waiting) continue;
    const n = cleanName(person.displayName);
    const introId = introducerIdFor(rec);
    const introducer = introId ? byId.get(introId) : undefined;
    const cold = isColdRecommendation(person, rec);
    // the card names the introducer only when its button asks them: a card that says "Ines could introduce you" and
    // offers "Write first message" says two things. Someone the student knows is written to, not reached through
    // a third person.
    // and only when the two know each other by more than a big employer in common
    const lastHop = rec.bestPath?.hops?.at(-1)?.text?.trim();
    const asksIntro = cold && !!introducer && (!lastHop || !!realHow(lastHop));
    const pctx = { ...pointCtx, dossier: pointCtx.dossiers.get(person.id) };
    const signals = whySignalsFor(person, rec, pctx, asksIntro ? introducer : undefined);
    const why = whyThem(signals, { filler: false });
    if (!reachOutWorthIt({ rec }, why, waiting)) continue;
    const metrics: CardMetrics = {
      match: rec.fitScore,
      reach: rec.reachScore,
      odds: rec.responsePrior,
      score: rank,
    };
    network.push({
      kind: 'network',
      id: rec.id,
      rec,
      person,
      name: n.name,
      why,
      points: personPoints(person, rec, pctx),
      metrics,
      action: asksIntro ? 'intro' : cold && warmUpEnabled ? 'warm_up' : 'write',
      reason: why[0] ? { code: why[0].kind, text: why[0].text } : undefined,
      introducer: asksIntro || !cold ? introducer : undefined,
      shared: signals.mutuals?.people?.length,
      mySchool: profile.school,
    });
  }
  const isSaved = (c: DiscoverCard) => c.kind === 'network' && c.rec.status === 'saved';
  const byRank = (a: DiscoverCard, b: DiscoverCard) =>
    (isSaved(b) ? 1 : 0) - (isSaved(a) ? 1 : 0) || b.metrics.score - a.metrics.score;
  const net = dedupe(network.sort(byRank));
  const all = dedupe<DiscoverCard>([...found, ...net].sort(byRank));
  // a short list keeps its full cards: one pick for every three people, four at most
  const suggestions = pickSuggestions(all, Math.min(PICKS, Math.floor(all.length / 3)));
  await attachProfiles(user.id, all, await myBackground(user));
  const picked = new Set(suggestions.map((c) => c.id));
  const feed = limitPerScreen(
    all.filter((c) => !picked.has(c.id)),
    cardCompany,
    isSaved,
  );
  const queries = discoverQueries(profile);
  return {
    found: all.filter((c): c is FoundCard => c.kind === 'found'),
    network: net,
    suggestions,
    feed,
    connected,
    searchesLeft: Math.max(0, DISCOVER_SEARCHES_PER_DAY - state.searches),
    limitToday: state.limitDay === dayOf(now),
    exhausted: queries.length > 0 && !nextDiscoverQuery(queries, state.queries),
    hasQueries: queries.length > 0,
    warmUpEnabled,
  };
}

// ---- a new set ----------------------------------------------------------------------------------------------------

const ROTATE_FOR = 14 * 24 * 3_600_000;

function rotatedIds(state: FeedState, now: Date): string[] {
  return (state.rotated ?? [])
    .filter((r) => now.getTime() - new Date(r.at).getTime() < ROTATE_FOR)
    .map((r) => r.memberId);
}

export interface RotatedSet {
  memberIds: string[];
  recIds: string[];
}

/**
 * Refresh means a new set of people: the ones on screen now move out for two weeks (saved ones stay). Returns what
 * moved, so the page can put it back when nobody new turns up.
 */
export async function rotateDiscover(
  userId: string,
  shown: { memberIds: string[]; recIds: string[] },
  now = new Date(),
): Promise<RotatedSet> {
  const at = now.toISOString();
  const memberIds = await serial(userId, async () => {
    const s = await readFeedState(userId, now);
    const already = new Set(rotatedIds(s, now));
    const add = shown.memberIds.filter((id) => !already.has(id));
    // old marks drop off so the list stays short
    const kept = (s.rotated ?? []).filter((r) => now.getTime() - new Date(r.at).getTime() < ROTATE_FOR);
    await saveFeedState(userId, { ...s, rotated: [...kept, ...add.map((memberId) => ({ memberId, at }))] });
    return add;
  });
  const recs = await db.recommendations.bulkGet(shown.recIds);
  const recIds = recs.filter((r) => r && r.userId === userId && r.status === 'new').map((r) => r!.id);
  if (recIds.length)
    await db.recommendations.where('id').anyOf(recIds).modify({ status: 'expired', rotatedAt: at });
  return { memberIds, recIds };
}

/** Nobody new turned up: the set that moved out comes back as it was. */
export async function unrotateDiscover(userId: string, moved: RotatedSet): Promise<void> {
  const ids = new Set(moved.memberIds);
  await serial(userId, async () => {
    const s = await readFeedState(userId);
    await saveFeedState(userId, { ...s, rotated: (s.rotated ?? []).filter((r) => !ids.has(r.memberId)) });
  });
  if (moved.recIds.length)
    await db.recommendations
      .where('id')
      .anyOf(moved.recIds)
      .modify((r) => {
        if (r.status !== 'expired' || !r.rotatedAt) return;
        r.status = 'new';
        delete r.rotatedAt;
      });
}

/** Who is on screen when Refresh is pressed: the new people, and the network suggestions that are not saved. */
export interface ShownSet {
  memberIds: string[];
  recIds: string[];
  personIds: string[];
}

export function shownOf(view: Pick<DiscoverView, 'found' | 'network'> | undefined): ShownSet {
  const net = (view?.network ?? []).filter((c) => c.rec.status === 'new');
  return {
    memberIds: (view?.found ?? []).map((c) => c.entry.memberId),
    recIds: net.map((c) => c.rec.id),
    personIds: net.map((c) => c.person.id),
  };
}

/**
 * What a Refresh came back with. `new`: that many people nobody showed the student lately, and the old set moved out.
 * `none`: nobody new, and why (the old set stays): every search has run out (`exhausted`), today's searches are used
 * (`budget`, `limit`), LinkedIn is not connected, there is nothing to search for yet (`no_queries`), or the searches
 * that ran found only people already seen (`nothing_new`). `failed`: offline, or Orbit's server or LinkedIn did not
 * answer; the old set stays.
 */
export type RefreshOutcome =
  | { status: 'new'; count: number }
  | {
      status: 'none';
      reason: 'exhausted' | 'budget' | 'limit' | 'not_connected' | 'no_queries' | 'nothing_new';
    }
  | { status: 'failed'; reason: 'offline' | 'error'; message?: string };

/** With this many new people from the network, Refresh does not spend a LinkedIn search. */
const REFRESH_ENOUGH = 8;

/**
 * Refresh: an entirely new set of people, or the old set kept with the reason there is none. Nothing on screen moves
 * while it looks (the page keeps showing the old list); only when someone new came back does the old set move out
 * for two weeks (rotateDiscover), so the list is replaced at once and never emptied and put back.
 *
 * In order: the student's network not suggested lately (core recommendPeople through recommendationsRefresh, with the
 * people on screen kept out and only people who clear the floor a network card is shown at), then, when that leaves
 * fewer than REFRESH_ENOUGH, new people on LinkedIn for their goals: through Orbit's server with an account
 * (findMoreOnServer, which also brings people found before and not shown yet), or from this browser's own LinkedIn
 * (loadMoreDiscover). Both keep to the day's search budget.
 */
export async function refreshDiscover(
  user: User,
  shown: ShownSet,
  opts: { now?: Date; batchSize?: number; offline?: boolean } = {},
): Promise<RefreshOutcome> {
  const now = opts.now ?? new Date();
  const offline = opts.offline ?? isOffline();
  const seenMembers = new Set(shown.memberIds);
  const seenPeople = new Set(shown.personIds);
  // who the page would show once the ones on screen moved out: the people of a company that were waiting behind
  // them count, and only as many from one company as a page shows
  const fresh = (v: DiscoverView) =>
    v.found.filter((c) => !seenMembers.has(c.entry.memberId)).length +
    v.network.filter((c) => c.rec.status === 'new' && !seenPeople.has(c.person.id)).length;
  const after = (fill: boolean) => discoverView(user, now, { hide: seenMembers, fill });

  await recommendationsRefresh(user, now, {
    batchSize: opts.batchSize ?? 20,
    exclude: shown.personIds,
    floor: { match: DISCOVER_MIN_MATCH, score: DISCOVER_MIN_SCORE },
  });
  // a mix first: with fewer than REFRESH_ENOUGH across companies, LinkedIn is searched for more
  let search: LoadMoreOutcome | undefined;
  if (fresh(await after(false)) < REFRESH_ENOUGH) {
    if (isServerUser(user.id))
      search = offline
        ? { status: 'error', message: 'offline' }
        : await findMoreOnServer(user, { now, exclude: shown.memberIds });
    else if (await linkedInSearchReady(user))
      search = offline ? { status: 'error', message: 'offline' } : await loadMoreDiscover(user, { now });
    else search = { status: 'not_connected' };
  }
  // what the page will show (a short page fills from the same company rather than stay short)
  const count = fresh(await after(true));
  if (count > 0) {
    await rotateDiscover(user.id, { memberIds: shown.memberIds, recIds: shown.recIds }, now);
    return { status: 'new', count };
  }
  if (!search) return { status: 'none', reason: 'exhausted' };
  switch (search.status) {
    case 'error':
      return offline
        ? { status: 'failed', reason: 'offline' }
        : { status: 'failed', reason: 'error', message: search.message };
    case 'ok':
      return { status: 'none', reason: 'nothing_new' };
    default:
      return { status: 'none', reason: search.status };
  }
}

/** What the page says after a Refresh: how many new people, or plainly why there are none and the list stayed. */
export function refreshLine(r: RefreshOutcome, server: boolean): string {
  if (r.status === 'new') return `${r.count} new ${r.count === 1 ? 'person' : 'people'} for you.`;
  if (r.status === 'failed')
    return r.reason === 'offline'
      ? 'You are offline. These are still your best matches, and Refresh finds new people once you are back.'
      : server
        ? "Orbit's server did not answer just now. These are still your best matches. Try Refresh again in a moment."
        : 'LinkedIn did not answer just now. These are still your best matches. Try Refresh again in a moment.';
  switch (r.reason) {
    case 'budget':
    case 'limit':
      return "Today's searches are used up; more tomorrow. These are still your best matches.";
    case 'not_connected':
      return server
        ? 'Connect LinkedIn in Settings so Orbit can look beyond your network. These are still your best matches.'
        : 'Connect LinkedIn above so Orbit can look beyond your network. These are still your best matches.';
    case 'no_queries':
      return 'Add target companies or roles to your goals so Orbit knows who to look for. These are still your best matches.';
    case 'nothing_new':
      return 'Nobody new turned up in this search. Refresh again later to look further.';
    default:
      return 'You have seen everyone Orbit can find for now. New people come as your network grows.';
  }
}

// ---- acting on a card --------------------------------------------------------------------------------------------

/** Not a fit: the card goes, and its company or role teaches the next pages (and the network list). */
export async function dismissFound(
  userId: string,
  memberId: string,
  reason: string,
  now = new Date(),
): Promise<boolean> {
  const done = await serial(userId, async () => {
    const s = await readFeedState(userId, now);
    const e = s.people.find((p) => p.memberId === memberId);
    if (!e || s.dismissed.some((d) => d.memberId === memberId)) return false;
    s.dismissed.push({ memberId, reason, title: e.title, company: e.company, at: now.toISOString() });
    await saveFeedState(userId, s);
    return true;
  });
  if (!done) return false;
  await feedback(userId, 'recommendation_dismiss', { reason, refTable: 'discover_found', refId: memberId });
  return true;
}

/** Undo a dismissal. */
export async function restoreFound(userId: string, memberId: string, now = new Date()): Promise<boolean> {
  return serial(userId, async () => {
    const s = await readFeedState(userId, now);
    const n = s.dismissed.length;
    s.dismissed = s.dismissed.filter((d) => d.memberId !== memberId);
    if (s.dismissed.length === n) return false;
    await saveFeedState(userId, s);
    return true;
  });
}

export type ActOutcome =
  /**
   * `created`: they were not in Orbit before this click (what Undo may take out again). `marked`: this click made them
   * one of the student's own people, listed in People (Undo takes that back too). `chatAdded`: this click opened
   * their card at To contact (Undo takes it away again; a card they had before stays)
   */
  | {
      ok: true;
      personId: string;
      chatId?: string;
      draftId?: string;
      created: boolean;
      marked: boolean;
      chatAdded: boolean;
    }
  | { ok: false; message: string };

/**
 * The student acted on a new person: only now do they become a person in Orbit, and every action puts them in People
 * with a card at To contact (saving someone and putting them on the pipeline are one thing). Save stops there. Write
 * opens a first message on that card. An intro leaves the person ready for the Map's intro routes. Start warm-up
 * moves the card on to Warming up.
 */
export async function actOnFound(
  user: User,
  memberId: string,
  action: FoundAction,
  now = new Date(),
): Promise<ActOutcome> {
  const s = await readFeedState(user.id, now);
  const e = s.people.find((p) => p.memberId === memberId);
  if (!e) return { ok: false, message: 'That person is no longer in the list. Refresh and try again.' };
  const id = rememberFound({
    memberId: e.memberId,
    name: e.name,
    headline: e.headline,
    location: e.location,
    profileUrl: e.profileUrl,
    distance: e.distance,
    pictureUrl: e.pictureUrl,
    mutualCount: e.mutualCount,
  });
  // every action here is the student's own choice of this person: People lists them, at To contact
  const added = await addLinkedInFound(user, [id], now);
  if (!added.ok) return { ok: false, message: added.message };
  const { id: personId, chatId, created, marked, chatAdded } = added.people[0]!;
  await serial(user.id, async () => {
    const fresh = await readFeedState(user.id, now);
    if (!fresh.acted.some((a) => a.memberId === memberId))
      fresh.acted.push({ memberId, personId, action, at: now.toISOString() });
    await saveFeedState(user.id, fresh);
  });
  if (action === 'write') {
    const r = await startWarmUpOrOutreach(user, personId, 'linkedin', 'recommendation', { skipWarmUp: true });
    return {
      ok: true,
      personId,
      chatId: r.chat?.id ?? chatId,
      draftId: r.draft?.id,
      created,
      marked,
      chatAdded,
    };
  }
  if (action === 'warm_up' && chatId) await startWarmUp(user, personId, chatId, now);
  return { ok: true, personId, chatId, created, marked, chatAdded };
}

/**
 * Undo for Save: they are back among the people Discover suggests, the To contact card the save opened goes, and
 * someone the save brought into Orbit is taken out again (pipelineAdd's `undoAdd`: only an untouched card, and only a
 * person with nothing of the student's on them, is removed).
 */
export async function undoFoundSave(
  user: Pick<User, 'id'>,
  memberId: string,
  saved: { personId: string; created: boolean; marked?: boolean; chatId?: string; chatAdded?: boolean },
  now = new Date(),
): Promise<void> {
  await serial(user.id, async () => {
    const s = await readFeedState(user.id, now);
    s.acted = s.acted.filter((a) => !(a.memberId === memberId && a.action === 'save'));
    await saveFeedState(user.id, s);
  });
  const { undoAdd } = await import('./pipelineAdd');
  // only the card this save opened goes: one they had before stays where it is
  const chatId = saved.chatAdded ? saved.chatId : undefined;
  await undoAdd(user, { personId: saved.personId, chatId, created: saved.created }, now);
  // someone who was in Orbit before the save stays, as they were: off the People list again if the save put them on
  if (!saved.created && saved.marked) {
    const p = await db.people.get(saved.personId);
    if (p) await db.people.update(p.id, { sources: p.sources.filter((x) => x !== 'manual') });
  }
}

/**
 * Turn the "to contact" chat the add opened into a warm-up (two days at most, ending with the connection request),
 * the way Warm up does for someone already in Orbit.
 */
async function startWarmUp(user: User, personId: string, chatId: string, now: Date): Promise<void> {
  const [person, chat] = await Promise.all([db.people.get(personId), db.chats.get(chatId)]);
  if (!person?.linkedinSlug || !chat || chat.stage !== 'identified' || chat.warmUp) {
    await startWarmUpOrOutreach(user, personId, 'linkedin', 'recommendation');
    return;
  }
  const at = now.toISOString();
  await db.chats.update(chatId, {
    stage: 'warming',
    stageEnteredAt: at,
    source: 'recommendation',
    warmUp: buildWarmUpPlan(person.linkedinSlug, now, user.timezone, {
      needsRequest: await (await import('./warmupSend')).personNeedsRequest(personId),
    }),
    updatedAt: at,
  } satisfies Partial<CoffeeChat>);
  await db.stageEvents.add({
    id: newId('se'),
    userId: user.id,
    chatId,
    fromStage: 'identified',
    toStage: 'warming',
    status: 'applied',
    actor: 'user',
    reason: 'warmup:started',
    createdAt: at,
    decidedAt: at,
  });
  await evaluateImmediateSuggestions(user.id, { chatId, personId }, now);
}
