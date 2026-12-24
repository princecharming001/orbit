/**
 * Sourcing (§6): find people for a goal across providers routed by goal kind (§6.1), merge and dedupe them (LinkedIn
 * URL / member id, email, then normalized name + org; Apollo's obfuscated last names match on the initial), relax
 * the query when nothing comes back (§6.5), and rank `0.45·fit + 0.35·reach + 0.20·responsiveness` (§6.2).
 * Returns rows shaped like `orbit.recommendations` (§11.3) plus the providers that had no key.
 */

import { unnamedProfile } from '../../../../packages/core/src/recommend/quality.ts';
import type { ContactState } from '../../../../packages/core/src/scoring/contact.ts';
import { type Apollo, type ApolloPeopleSearch, type ApolloPerson, apolloName } from '../providers/apollo';
import {
  type Exa,
  type ExaResult,
  type ExaSearchRequest,
  estimateExaSearchUsd,
  exaCostUsd,
} from '../providers/exa';
import { cacheKey, type ProviderResult } from '../providers/request';
import type { S2Author, SemanticScholar } from '../providers/semanticScholar';
import {
  cleanLinkedInUrl,
  hasSalesNavigator,
  linkedInPerson,
  linkedInSlugOf,
  type PeopleSearch,
  type SearchParameterType,
  type UnipileResearch,
} from '../providers/unipileResearch';
import type { BudgetDep, ClaudeDep, Clock } from '../research/deps';
import type { GoalKind } from '../research/dossier';
import { norm, normOrg, orgFromTitle } from '../research/guards';
import type { SharedCache, WebSource } from '../research/web';
import type { EmailConfidence } from './email';
import {
  type FilterCheck,
  filterChecks,
  type Job,
  jobLine,
  leadJob,
  linkedInKeywords,
  type PeopleFilters,
  peopleQueries,
  readExaPerson,
  tidyFilters,
} from './people';
import { FIT_BATCH, type FitCandidate, fitSchema, fitSystem, fitUser } from './prompts';
import { type Warmth, warmRank } from './warmth';
import { sourceFromWeb, type WebAsk, webAsk } from './web';

export type SourceName = 'unipile' | 'apollo' | 'exa' | 'semantic_scholar' | 'web';

export interface SourcingGoal {
  id: string | null;
  kind: GoalKind;
  title: string;
  /** what a good match looks like, in short phrases; drives fit */
  criteria: string[];
  /** target organizations (names) and their domains */
  orgs?: string[];
  domains?: string[];
  /** roles or titles sought */
  roles?: string[];
  skills?: string[];
  keywords?: string[];
  sector?: string;
  stage?: string;
  /** geography or city */
  location?: string;
  /** Apollo seniority values (director, vp, c_suite, manager, ...) */
  seniorities?: string[];
  /** Apollo employee ranges such as "1,10" */
  employeeRanges?: string[];
  pastCompanies?: string[];
  /** research or community topic */
  topic?: string;
  /** the school named in the ask (plan 31: the web provider reads its faculty pages) */
  school?: string;
  /**
   * Checks each person is read against (a search's criteria): a must-have answered "no" leaves them out, the answers
   * go on the row
   */
  checks?: { text: string; need: 'must' | 'nice' }[];
  /** people only: an organization a provider returned is left out */
  peopleOnly?: boolean;
  /**
   * A people search's own filters (Find people): they build the queries, and each is a statement every person found
   * is checked against, so a filter the student set is one the results keep to
   */
  filters?: PeopleFilters;
}

/** One statement a person is read against: a filter of the search, or a criterion the student wrote. */
export interface AskedCheck {
  text: string;
  need: 'must' | 'nice';
  /** set when the statement stands for a filter (not shown as a column) */
  filter?: FilterCheck['key'];
}

/** Everything a search asks of each person, the filters first, then the student's criteria. */
export function askedChecks(goal: SourcingGoal): AskedCheck[] {
  const fromFilters: AskedCheck[] = goal.peopleOnly
    ? filterChecks(goal.filters).map((f) => ({ text: f.text, need: f.need, filter: f.key }))
    : [];
  return [...fromFilters, ...(goal.checks ?? [])];
}

export interface SourcingInput {
  userId: string;
  goal: SourcingGoal;
  user: { firstName: string; school?: string };
  /** the user's connected Unipile LinkedIn account */
  unipileAccountId?: string;
  /** whether the account has a Sales Navigator seat; detected from GET /users/me when undefined */
  salesNavigator?: boolean;
  /** rows to return, default 50 */
  limit?: number;
}

export interface Candidate {
  key: string;
  entity: 'person' | 'organization';
  name: string;
  firstName?: string;
  lastName?: string;
  lastNameObfuscated?: boolean;
  title?: string;
  org?: string;
  headline?: string;
  location?: string;
  linkedinUrl?: string;
  memberId?: string;
  email?: string;
  /** how the email was found: on a page, from the company's pattern, or a guess (email.ts) */
  emailConfidence?: EmailConfidence;
  /** the company domains the search knew them by, kept so a lookup later can use them (ondemand.ts) */
  domains?: string[];
  /** a paid lookup ran for them (plan 35 C3); without it and without an email, nobody has looked yet */
  emailLookedUp?: boolean;
  /** how warm the student is to them, in five tiers (warmth.ts) */
  warmth?: Warmth;
  url?: string;
  /** what a first message can be written from (plan 31): what they work on, the lab, the page it came from */
  evidence?: string[];
  networkDistance?: number;
  /** their LinkedIn photo, when the search that found them listed one */
  photoUrl?: string;
  /** the search's checks, answered for them (rank); `filter` marks one that stands for a filter of the search */
  checks?: { text: string; need: 'must' | 'nice'; answer: CheckAnswer; filter?: FilterCheck['key'] }[];
  /** where they work and worked, newest first, when the provider gave a profile */
  history?: Job[];
  /** where they studied */
  schools?: string[];
  /** a few lines of what they wrote about themselves */
  about?: string;
  /** the filters the provider itself applied when it found them (LinkedIn's own company, school and place fields) */
  met?: FilterCheck['key'][];
  sources: SourceName[];
  externalIds: Partial<Record<SourceName, string>>;
}

/** The student's own person a candidate is, how close they are and whether they have talked. */
export type KnownPerson = { personId: string; score?: number; contact?: ContactState };

export type CheckAnswer = 'yes' | 'no' | 'unknown';

export interface FitScore {
  fit: number;
  reasons: string[];
  /** one answer per check of the goal, in order (absent when the goal asks none) */
  checks?: CheckAnswer[];
}

export type FitScorer = (
  goal: SourcingGoal,
  user: { firstName: string },
  candidates: Candidate[],
) => Promise<Map<string, FitScore>>;

export interface SourcingDeps {
  unipile: UnipileResearch;
  apollo: Apollo;
  exa: Exa;
  semanticScholar: SemanticScholar;
  /** used by the default fit scorer (Haiku, 20 per call) */
  claude?: ClaudeDep;
  /** overrides the default fit scorer */
  fitScorer?: FitScorer;
  /** the public web, for asks that name a place (plan 31): Exa, then Claude's own search; none means no web */
  web?: WebSource[];
  /** plain page fetches for the web provider's profile pass */
  fetch?: typeof fetch;
  /** best path P to the candidate (§4), or null when there is none */
  reachOf: (c: Candidate) => Promise<number | null> | number | null;
  /** the existing responsePrior, 0..1 */
  responsiveness: (c: Candidate) => Promise<number> | number;
  /** the person, when the user already knows them (resolution §2) */
  knownPerson?: (c: Candidate) => Promise<KnownPerson | null>;
  /** those with nothing on their LinkedIn profile, by key: dropped before anything is spent on them (substance.ts) */
  empty?: (cands: Candidate[]) => Promise<Set<string>>;
  /** already in the pipeline for this goal: dropped */
  inPipeline?: (c: Candidate) => Promise<boolean>;
  /** the warmth tier from the student's own context (warmth.ts); without it every candidate ranks as before */
  warmthOf?: (c: Candidate, known: KnownPerson | null) => Warmth;
  /** fills emails for the best candidates who have none (email.ts) */
  fillEmails?: (cands: Candidate[]) => Promise<void>;
  /** one pass over every candidate before ranking, alongside fit: who is known, which orgs have a domain (run.ts) */
  prefetch?: (cands: Candidate[]) => Promise<void>;
  budget?: BudgetDep;
  /**
   * The research cache shared by every student (plan 34 B2): Exa and Apollo searches 7 days, Semantic Scholar 30
   * days, LinkedIn search parameter ids 30 days; the same ask from anyone is asked once.
   */
  cache?: SharedCache;
  clock: Clock;
  newId?: () => string;
}

const DAY_MS = 86_400_000;
export const SOURCING_CACHE_TTL = {
  exa: 7 * DAY_MS,
  apollo: 7 * DAY_MS,
  scholar: 30 * DAY_MS,
  searchParameters: 30 * DAY_MS,
} as const;

/**
 * A provider call through the shared cache: a hit is the stored answer, a miss calls and keeps an ok answer. `call`
 * may answer null (it chose not to call, such as over a budget): nothing is kept then.
 */
async function cachedCall<T>(
  ctx: Ctx,
  kind: string,
  req: unknown,
  ttlMs: number,
  call: () => Promise<ProviderResult<T> | null>,
): Promise<ProviderResult<T> | null> {
  const cache = ctx.deps.cache;
  if (!cache) return call();
  const key = await cacheKey(kind, req);
  const hit = await cache.get(key).catch(() => undefined);
  if (hit !== undefined && hit !== null) return { ok: true, value: hit as T };
  const r = await call();
  if (r?.ok) await cache.put(key, kind, r.value, ttlMs).catch(() => undefined);
  return r;
}

/** An `orbit.recommendations` row (§11.3) without id and timestamps. */
export interface RecommendationRow {
  user_id: string;
  goal_id: string | null;
  person_id: string | null;
  candidate: Omit<Candidate, 'key'>;
  source: string;
  external_id: string | null;
  rank: number;
  fit: number;
  reach: number;
  responsiveness: number;
  reasons: string[];
  status: 'new';
  batch_id: string;
}

export interface SourcingResult {
  results: RecommendationRow[];
  unconfigured: string[];
  /** what was dropped from the query to find anyone, in order; `place` means the web was searched by subject alone */
  relaxed: ('location' | 'seniority' | 'place')[];
  /** the student's school stood in for a place the ask did not name */
  assumedPlace?: string;
  /** providers that answered with an error (the others still count) */
  errors: string[];
  /** what the web pass did (plan 31), for the log */
  notes: string[];
  /** how many were left out for having nothing on their LinkedIn profile */
  emptyProfiles?: number;
  batchId: string;
  /** how long each stage took, in milliseconds, for the log (plan 39) */
  timings: { gather: number; relax: number; dedupe: number; rank: number; total: number };
}

export const WEIGHTS = { fit: 0.45, reach: 0.35, responsiveness: 0.2 };
/** reach is computed for this many candidates, best fit first (§6.2) */
export const REACH_TOP = 30;
/** LinkedIn search: stop at 100 results per search (§6.5) */
export const LINKEDIN_MAX_RESULTS = 100;
const LINKEDIN_PAGES = 3;
/** candidates sent to fit scoring at most (5 Haiku calls) */
const MAX_SCORED = 100;

interface Relax {
  location: boolean;
  seniority: boolean;
  /** the web may be searched with no place at all */
  place: boolean;
}

interface Ctx {
  deps: SourcingDeps;
  input: SourcingInput;
  unconfigured: Set<string>;
  errors: Set<string>;
  /** what the web pass did, for the log */
  notes: Set<string>;
  idCache: Map<string, string | undefined>;
  salesNav?: boolean;
  seq: number;
  /** some provider was configured and called (relaxing a query nobody ran is pointless) */
  ran: boolean;
  /** the student's school stood in for a place the ask did not name */
  assumedPlace?: string;
  /** the web's answer per ask, so a relaxed pass does not read the same pages twice */
  webDone: Map<string, Candidate[]>;
}

type Call = (relax: Relax) => Promise<Candidate[]>;

/** Search, merge, rank. Never throws for a missing key: the provider is listed in `unconfigured` instead. */
export async function sourcePeople(deps: SourcingDeps, input: SourcingInput): Promise<SourcingResult> {
  const ctx: Ctx = {
    deps,
    input,
    unconfigured: new Set(),
    errors: new Set(),
    notes: new Set(),
    idCache: new Map(),
    seq: 0,
    ran: false,
    webDone: new Map(),
  };
  const batchId = deps.newId?.() ?? crypto.randomUUID();
  const calls = plan(ctx);
  const relax: Relax = { location: false, seniority: false, place: false };
  const relaxed: SourcingResult['relaxed'] = [];
  const t0 = Date.now();
  let mark = t0;
  const lap = () => {
    const now = Date.now();
    const ms = now - mark;
    mark = now;
    return ms;
  };

  let merged = await gather(calls, relax);
  const gatherMs = lap();
  const g = input.goal;
  const canDropLocation = !!g.location;
  const canDropSeniority = !!g.seniorities?.length;
  if (merged.length === 0 && canDropLocation && ctx.ran) {
    relax.location = true;
    relaxed.push('location');
    merged = await gather(calls, relax);
  }
  if (merged.length === 0 && canDropSeniority && ctx.ran) {
    relax.seniority = true;
    relaxed.push('seniority');
    merged = await gather(calls, relax);
  }
  // nobody anywhere and no place to search: the web by the subject alone, the last pass (a named or assumed place
  // was searched already in the passes above)
  if (
    merged.length === 0 &&
    deps.web?.length &&
    !askFor(ctx, relax) &&
    askFor(ctx, { ...relax, place: true })
  ) {
    relax.place = true;
    relaxed.push('place');
    // only the web changes in this pass: the other providers already answered
    merged = await gather([(r) => webCall(ctx, r)], relax);
  }

  const relaxMs = lap();
  // a place or a level left out of the queries is not held against the people then found
  if (g.filters && (relax.location || relax.place)) g.filters = { ...g.filters, placesNeed: 'nice' };
  if (g.filters && relax.seniority) g.filters = { ...g.filters, seniority: [] };
  // a people search lists people: a fund or a company a provider returned is not one
  if (g.peopleOnly) merged = merged.filter((c) => c.entity === 'person');
  // someone LinkedIn will not name ("LinkedIn Member", initials only) cannot be written to or opened: their
  // profile address does not resolve outside their network. They are never listed, saved or suggested
  merged = merged.filter((c) => c.entity !== 'person' || !unnamedProfile(c.name));

  // nothing on their profile: left out here, before the fit score, the address lookups and the ranking (plan 49)
  let emptyProfiles = 0;
  if (deps.empty && merged.length) {
    const empty = await deps.empty(merged).catch(() => new Set<string>());
    emptyProfiles = merged.filter((c) => empty.has(c.key)).length;
    if (emptyProfiles) merged = merged.filter((c) => !empty.has(c.key));
  }

  // dedupe against the pipeline for this goal: each check is a lookup, so a few run at once (order is kept)
  if (deps.inPipeline) {
    const inPipeline = deps.inPipeline;
    const drop = await mapLimit(merged, LOOKUP_CONCURRENCY, (c) => inPipeline(c));
    merged = merged.filter((_, i) => !drop[i]);
  }
  const dedupeMs = lap();

  const rows = await rank(ctx, merged.slice(0, MAX_SCORED), batchId);
  const rankMs = lap();
  return {
    results: rows.slice(0, input.limit ?? 50),
    unconfigured: [...ctx.unconfigured].sort(),
    relaxed,
    ...(ctx.assumedPlace ? { assumedPlace: ctx.assumedPlace } : {}),
    errors: [...ctx.errors].sort(),
    notes: [...ctx.notes],
    ...(emptyProfiles ? { emptyProfiles } : {}),
    batchId,
    timings: { gather: gatherMs, relax: relaxMs, dedupe: dedupeMs, rank: rankMs, total: Date.now() - t0 },
  };
}

/** Lookups (the student's own people, their reach) a few at a time, so a search never floods the database. */
export const LOOKUP_CONCURRENCY = 8;

/** Map with at most `n` calls in flight, keeping the input's order in the output. */
export async function mapLimit<T, R>(xs: T[], n: number, f: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let next = 0;
  const worker = async () => {
    while (next < xs.length) {
      const i = next++;
      out[i] = await f(xs[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, worker));
  return out;
}

async function gather(calls: Call[], relax: Relax): Promise<Candidate[]> {
  const lists = await Promise.all(calls.map((c) => c(relax)));
  return mergeCandidates(lists.flat());
}

// ---- routing (§6.1) -----------------------------------------------------------------------------------------

/**
 * A people search (Find people): the filters decide where to look, whatever the goal's kind. The profile index is
 * asked with the filters as a sentence (and the student's own, when it says more), the student's LinkedIn for people
 * one connection away, who come with a way in, and Apollo when it is set up.
 */
function planPeople(ctx: Ctx): Call[] {
  const g = ctx.input.goal;
  const f = tidyFilters(g.filters);
  const calls: Call[] = [];
  const queriesFor = (r: Relax) =>
    peopleQueries(g.topic ?? g.title, f, { place: r.location || r.place, seniority: r.seniority });
  // every pass asks the same number of queries, so the calls line up with the first pass's
  const n = Math.max(1, queriesFor({ location: false, seniority: false, place: false }).length);
  for (let i = 0; i < n; i++)
    calls.push((r) => {
      const q = queriesFor(r)[i];
      return q
        ? exaCall(ctx, { query: q, category: 'people' }, r, 'person', {
            numResults: PEOPLE_RESULTS,
            asIs: true,
          })
        : Promise.resolve([]);
    });
  calls.push((r) =>
    linkedInCall(
      ctx,
      r,
      {
        keywords: linkedInKeywords(g.topic ?? g.title, f),
        companies: f.currentOrgs,
        pastCompanies: f.everOrgs,
        school: f.schools?.[0],
        // one connection away: the people a search can find who come with someone to ask
        distance: [2],
      },
      { pages: 1, places: r.location ? [] : (f.places ?? []) },
    ),
  );
  if (ctx.deps.apollo.configured)
    calls.push((r) =>
      apolloCall(ctx, r, {
        person_titles: f.titles?.length ? f.titles : undefined,
        q_keywords: [...(f.currentOrgs ?? []), ...(f.keywords ?? [])].join(' ') || undefined,
      }),
    );
  return calls;
}

/** results asked of the profile index per query in a people search (25 is the size its lowest price covers) */
export const PEOPLE_RESULTS = 25;

function plan(ctx: Ctx): Call[] {
  const g = ctx.input.goal;
  if (g.peopleOnly) return planPeople(ctx);
  const roles = g.roles ?? [];
  const words = (...xs: (string | undefined)[]) => xs.filter((x) => x?.trim()).join(' ');
  const exaPeople =
    (q: string, extra: Partial<ExaSearchRequest> = {}): Call =>
    (r) =>
      exaCall(ctx, { query: q, category: 'people', ...extra }, r, 'person');
  // the public pages of a place (plan 31): the one named, the student's school for advice and collaboration, and by
  // the subject alone only as the last pass (webCall decides from `relax`)
  const web: Call[] = [(r) => webCall(ctx, r)];
  switch (g.kind) {
    case 'recruiting':
    case 'advice':
      return [
        ...web,
        (r) =>
          linkedInCall(ctx, r, {
            keywords: orJoin(roles) || g.keywords?.join(' '),
            companies: g.orgs,
            school: ctx.input.user.school,
            distance: [2, 3],
          }),
        (r) =>
          apolloCall(ctx, r, {
            person_titles: roles.length ? roles : undefined,
            q_organization_domains_list: g.domains?.length ? g.domains : undefined,
            q_keywords: g.domains?.length
              ? g.keywords?.join(' ')
              : words(...(g.orgs ?? []), ...(g.keywords ?? [])),
          }),
      ];
    case 'fundraising':
      return [
        ...web,
        exaPeople(
          words(
            roles[0] ?? 'partner',
            `at a ${words(g.stage) || 'venture'} fund investing in`,
            g.sector ?? g.keywords?.join(' '),
          ),
          {},
        ),
        (r) =>
          exaCall(
            ctx,
            {
              query: words(g.stage, 'venture fund investing in', g.sector ?? g.keywords?.join(' ')),
              category: 'company',
            },
            r,
            'organization',
          ),
        (r) =>
          apolloCall(ctx, r, {
            person_titles: ['Partner', 'Principal', 'General Partner', 'Investor'],
            q_keywords: words(g.sector, g.stage, ...(g.keywords ?? [])) || undefined,
          }),
      ];
    case 'sales':
      return [
        ...web,
        (r) =>
          apolloCall(ctx, r, {
            person_titles: roles.length ? roles : undefined,
            organization_num_employees_ranges: g.employeeRanges,
            q_keywords: words(g.sector, ...(g.keywords ?? [])) || undefined,
            q_organization_domains_list: g.domains?.length ? g.domains : undefined,
          }),
      ];
    case 'hiring': {
      const calls: Call[] = [
        ...web,
        (r) =>
          linkedInCall(ctx, r, {
            keywords: words(orJoin(roles), ...(g.skills ?? [])),
            pastCompanies: g.pastCompanies,
            school: ctx.input.user.school,
            distance: [2, 3],
          }),
        exaPeople(words(roles[0], ...(g.skills ?? []))),
      ];
      if (roles.some((x) => /engineer|developer|programmer|software|ml|data scientist/i.test(x)))
        calls.push((r) =>
          exaCall(
            ctx,
            { query: words(roles[0], ...(g.skills ?? [])), includeDomains: ['github.com'] },
            r,
            'person',
          ),
        );
      return calls;
    }
    case 'cofounder':
      return [
        ...web,
        exaPeople(words(...(g.skills ?? []), g.topic, 'founder')),
        (r) => linkedInCall(ctx, r, { keywords: words(...(g.skills ?? []), g.topic), distance: [2] }),
      ];
    case 'collaboration':
      return [
        ...web,
        (r) => scholarCall(ctx, r),
        (r) =>
          exaCall(
            ctx,
            { query: words(g.topic, ...(g.keywords ?? [])), category: 'publication' },
            r,
            'person',
          ),
      ];
    case 'community':
      return [
        (r) => linkedInCall(ctx, r, { keywords: words(g.topic, ...(g.keywords ?? [])), distance: [1, 2] }),
        ...web,
      ];
  }
}

function orJoin(xs: string[]): string {
  return xs.map((x) => (/\s/.test(x) ? `"${x}"` : x)).join(' OR ');
}

function locationOf(ctx: Ctx, relax: Relax): string | undefined {
  return relax.location ? undefined : ctx.input.goal.location;
}

function note(ctx: Ctx, r: ProviderResult<unknown>): boolean {
  if (r.ok || r.kind !== 'unconfigured') ctx.ran = true;
  if (r.ok) return true;
  if (r.kind === 'unconfigured') ctx.unconfigured.add(r.provider);
  else ctx.errors.add(`${r.provider}: ${r.message}`);
  return false;
}

// ---- providers ----------------------------------------------------------------------------------------------

/**
 * What the web is asked for: the place the ask names; for advice and collaboration with none named, the student's own
 * school (its people share the student's background, warmth tier 3); with `relax.place`, the subject alone.
 */
function askFor(ctx: Ctx, relax: Relax): WebAsk | undefined {
  const g = ctx.input.goal;
  const named = webAsk(g);
  if (named) return named;
  if ((g.kind === 'advice' || g.kind === 'collaboration') && ctx.input.user.school) {
    const own = webAsk(g, { fallbackPlace: ctx.input.user.school });
    if (own) return own;
  }
  return relax.place ? webAsk(g, { broad: true }) : undefined;
}

/** The web provider (plan 31): the place's faculty or team pages, read for the people they name. */
async function webCall(ctx: Ctx, relax: Relax): Promise<Candidate[]> {
  const { deps, input } = ctx;
  const ask = askFor(ctx, relax);
  if (!ask) return [];
  // no web wired at all (a caller that never built one): nothing to say; wired but keyless: the student is told
  if (!deps.web) return [];
  if (!deps.web.length) {
    ctx.unconfigured.add('web');
    return [];
  }
  ctx.ran = true;
  if (ask.assumedPlace) {
    ctx.assumedPlace = ask.place;
    ctx.notes.add(`web: no place named, searched ${ask.place}`);
  }
  if (ask.broad) ctx.notes.add('web: no place named, searched by subject alone');
  const askKey = JSON.stringify(ask);
  const done = ctx.webDone.get(askKey);
  if (done) return done;
  try {
    const r = await sourceFromWeb({
      ask,
      sources: deps.web,
      claude: deps.claude,
      budget: deps.budget,
      userId: input.userId,
      nextKey: () => `c${++ctx.seq}`,
      clock: deps.clock,
      fetch: deps.fetch,
    });
    for (const n of r.notes) ctx.notes.add(`web: ${n}`);
    if (!r.candidates.length && r.notes.some((n) => /budget_exceeded/.test(n)))
      ctx.errors.add('web: budget_exceeded');
    ctx.webDone.set(askKey, r.candidates);
    return r.candidates;
  } catch (e) {
    ctx.errors.add(`web: ${e instanceof Error ? e.message : 'failed'}`);
    return [];
  }
}

async function exaCall(
  ctx: Ctx,
  base: Omit<ExaSearchRequest, 'numResults' | 'type' | 'contents'>,
  relax: Relax,
  entity: Candidate['entity'],
  /** `asIs`: the query already names its place (a people search builds it from the filters) */
  opts: { numResults?: number; asIs?: boolean } = {},
): Promise<Candidate[]> {
  const { deps, input } = ctx;
  if (!deps.exa.configured) {
    // Exa is optional once the web search is on (it finds the same pages): only say so when neither is
    if (!deps.web?.length) ctx.unconfigured.add('exa');
    return [];
  }
  const loc = locationOf(ctx, relax);
  const req: ExaSearchRequest = {
    ...base,
    query: loc && entity === 'person' && !opts.asIs ? `${base.query} ${loc}` : base.query,
    type: 'auto',
    numResults: opts.numResults ?? 10,
    contents: { highlights: { query: input.goal.title, maxCharacters: 600 } },
  };
  const est = estimateExaSearchUsd(req);
  let refused = false;
  const r = await cachedCall(ctx, 'sourcing:exa', req, SOURCING_CACHE_TTL.exa, async () => {
    if (deps.budget && !(await deps.budget.check(input.userId, 'exa', est)).ok) {
      refused = true;
      return null;
    }
    const got = await deps.exa.search(req);
    if (got.ok)
      await deps.budget?.record(input.userId, {
        provider: 'exa',
        operation: 'search',
        units: 1,
        costUsd: exaCostUsd(got.value, est),
      });
    return got;
  });
  if (refused || !r) {
    ctx.errors.add('exa: budget_exceeded');
    return [];
  }
  if (!note(ctx, r) || !r.ok) return [];
  return r.value.results.map((x) => fromExa(ctx, x, entity)).filter((c): c is Candidate => !!c);
}

function fromExa(ctx: Ctx, r: ExaResult, entity: Candidate['entity']): Candidate | null {
  // a people result carries the person's profile: their job, where they worked and studied, where they live
  const prof = entity === 'person' ? readExaPerson(r) : undefined;
  if (prof?.name) {
    const now = leadJob(prof.jobs, ctx.input.goal.filters);
    const image = (r as { image?: unknown }).image;
    const name = prof.name;
    const split = splitName(name);
    return {
      key: `c${++ctx.seq}`,
      entity: 'person',
      name,
      firstName: prof.firstName ?? split.firstName,
      lastName: prof.lastName ?? split.lastName,
      title: now?.title,
      org: now?.org,
      headline: prof.headline,
      location: prof.location ?? now?.location,
      linkedinUrl: cleanLinkedInUrl(r.url),
      url: r.url,
      ...(typeof image === 'string' && /^https:\/\//.test(image) ? { photoUrl: image } : {}),
      ...(prof.jobs.length ? { history: prof.jobs } : {}),
      ...(prof.schools.length ? { schools: prof.schools.map((x) => x.school) } : {}),
      ...(prof.about ? { about: prof.about } : {}),
      sources: ['exa'],
      externalIds: { exa: r.id ?? r.url },
    };
  }
  // a people query can still return a company's own page: the index says what each result is, and that is not a person
  const kinds = ((r as { entities?: { type?: unknown }[] }).entities ?? []).map((e) => e?.type);
  if (entity === 'person' && kinds.length && !kinds.includes('person')) return null;
  const title = (r.title ?? '').replace(/\s*[|·]\s*linkedin.*$/i, '').trim();
  const parts = title.split(/\s+[-–—|·]\s+/).map((p) => p.trim());
  const name = (entity === 'person' ? (parts[0] ?? r.author ?? '') : (parts[0] ?? '')).trim();
  if (!name) return null;
  const org = entity === 'person' ? orgFromTitle(r.title, name) : undefined;
  const role = entity === 'person' && parts.length >= 3 ? parts[1] : undefined;
  const linkedinUrl = cleanLinkedInUrl(r.url);
  return {
    key: `c${++ctx.seq}`,
    entity,
    name,
    ...splitName(name),
    title: role?.replace(/\s+at\s+.+$/i, ''),
    org,
    headline: (r.highlights?.[0] ?? '').slice(0, 300) || undefined,
    linkedinUrl,
    url: r.url,
    sources: ['exa'],
    externalIds: { exa: r.id ?? r.url },
  };
}

async function apolloCall(ctx: Ctx, relax: Relax, params: ApolloPeopleSearch): Promise<Candidate[]> {
  const { deps, input } = ctx;
  if (!deps.apollo.configured) {
    ctx.unconfigured.add('apollo');
    return [];
  }
  const loc = locationOf(ctx, relax);
  const g = input.goal;
  const req: ApolloPeopleSearch = {
    ...params,
    person_locations: loc ? [loc] : undefined,
    person_seniorities: !relax.seniority && g.seniorities?.length ? g.seniorities : undefined,
    per_page: 25,
    page: 1,
  };
  const r = await cachedCall(ctx, 'sourcing:apollo', req, SOURCING_CACHE_TTL.apollo, () =>
    deps.apollo.searchPeople(req),
  );
  if (!r || !note(ctx, r) || !r.ok) return [];
  return r.value.people.map((p) => fromApollo(ctx, p));
}

function fromApollo(ctx: Ctx, p: ApolloPerson): Candidate {
  const n = apolloName(p);
  const name = `${n.first} ${n.last}`.trim();
  return {
    key: `c${++ctx.seq}`,
    entity: 'person',
    name,
    firstName: n.first,
    lastName: n.last,
    lastNameObfuscated: n.obfuscated,
    title: p.title ?? undefined,
    org: p.organization?.name ?? undefined,
    headline: p.headline ?? undefined,
    location: [p.city, p.state, p.country].filter(Boolean).join(', ') || undefined,
    linkedinUrl: cleanLinkedInUrl(p.linkedin_url),
    sources: ['apollo'],
    externalIds: { apollo: p.id },
  };
}

async function paramId(ctx: Ctx, type: SearchParameterType, keywords: string): Promise<string | undefined> {
  const k = `${type}:${norm(keywords)}`;
  if (ctx.idCache.has(k)) return ctx.idCache.get(k);
  // a company's or school's LinkedIn id is the same for every account: shared for 30 days
  const r = await cachedCall(
    ctx,
    'sourcing:li_param',
    { type, keywords: norm(keywords) },
    SOURCING_CACHE_TTL.searchParameters,
    () => ctx.deps.unipile.searchParameters(ctx.input.unipileAccountId!, type, keywords, { limit: 1 }),
  );
  const id = r?.ok ? r.value[0]?.id : undefined;
  ctx.idCache.set(k, id);
  return id;
}

async function linkedInCall(
  ctx: Ctx,
  relax: Relax,
  q: {
    keywords?: string;
    companies?: string[];
    pastCompanies?: string[];
    school?: string;
    distance: (1 | 2 | 3)[];
  },
  /** `pages`: how many pages of ten to read (a people search reads one); `places`: the places to keep to */
  opts: { pages?: number; places?: string[] } = {},
): Promise<Candidate[]> {
  const { deps, input } = ctx;
  if (!deps.unipile.configured || !input.unipileAccountId) {
    ctx.unconfigured.add('unipile');
    return [];
  }
  const accountId = input.unipileAccountId;
  if (deps.budget) {
    const v = await deps.budget.check(input.userId, 'unipile_search', 1);
    if (!v.ok) {
      ctx.errors.add('unipile: daily search cap reached');
      return [];
    }
  }
  const loc = opts.places ? opts.places[0] : locationOf(ctx, relax);
  const ids = async (type: SearchParameterType, names: string[] | undefined) =>
    (await Promise.all((names ?? []).slice(0, 3).map((n) => paramId(ctx, type, n)))).filter(
      (x): x is string => !!x,
    );
  // the Sales Navigator check and every name-to-id lookup go out together (they used to wait in line); company ids
  // are only used by a classic search, so they are dropped when the account has a seat
  const salesNavCheck = async () => {
    if (ctx.salesNav !== undefined) return;
    if (input.salesNavigator !== undefined) ctx.salesNav = input.salesNavigator;
    else {
      const me = await deps.unipile.me(accountId);
      ctx.salesNav = me.ok ? hasSalesNavigator(me.value) : false;
    }
  };
  const knowsSalesNav = ctx.salesNav !== undefined || input.salesNavigator !== undefined;
  const classicLikely = knowsSalesNav ? !(ctx.salesNav ?? input.salesNavigator) : true;
  const [, locationIds, schoolIds, companyIdsMaybe, pastIdsMaybe] = await Promise.all([
    salesNavCheck(),
    loc ? ids('LOCATION', [loc]) : Promise.resolve([] as string[]),
    q.school ? ids('SCHOOL', [q.school]) : Promise.resolve([] as string[]),
    classicLikely ? ids('COMPANY', q.companies) : Promise.resolve([] as string[]),
    classicLikely ? ids('COMPANY', q.pastCompanies) : Promise.resolve([] as string[]),
  ]);
  let body: PeopleSearch;
  if (ctx.salesNav) {
    const g = input.goal;
    body = {
      api: 'sales_navigator',
      category: 'people',
      keywords: q.keywords || undefined,
      network_distance: q.distance,
      company: q.companies?.length ? { include: q.companies } : undefined,
      past_company: q.pastCompanies?.length ? { include: q.pastCompanies } : undefined,
      role: g.roles?.length ? { include: g.roles } : undefined,
      school: schoolIds.length ? { include: schoolIds } : undefined,
      location: locationIds.length ? { include: locationIds } : undefined,
    };
  } else {
    const companyIds = classicLikely ? companyIdsMaybe : await ids('COMPANY', q.companies);
    const pastIds = classicLikely ? pastIdsMaybe : await ids('COMPANY', q.pastCompanies);
    body = {
      api: 'classic',
      category: 'people',
      keywords: q.keywords || undefined,
      network_distance: q.distance,
      company: companyIds.length ? companyIds : undefined,
      past_company: pastIds.length ? pastIds : undefined,
      school: schoolIds.length ? schoolIds : undefined,
      location: locationIds.length ? locationIds : undefined,
    };
  }
  // what LinkedIn's own fields held this search to: a person it lists meets those filters, whatever their headline says
  const met: FilterCheck['key'][] = [];
  if (body.company) met.push('current');
  if (body.past_company) met.push('ever');
  if (body.school) met.push('school');
  if (body.location) met.push('place');
  const out: Candidate[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < (opts.pages ?? LINKEDIN_PAGES) && out.length < LINKEDIN_MAX_RESULTS; page++) {
    const r = await deps.unipile.searchPeople(accountId, body, { cursor });
    if (!note(ctx, r) || !r.ok) break;
    for (const item of r.value.items) {
      if (item.type && item.type !== 'PEOPLE') continue;
      const p = linkedInPerson(item);
      if (!p.name) continue;
      const h = p.headline ?? '';
      const at = h.match(/^(.+?)\s+(?:at|@)\s+(.+)$/i);
      out.push({
        key: `c${++ctx.seq}`,
        entity: 'person',
        name: p.name,
        ...splitName(p.name),
        title: at?.[1]?.trim(),
        org: at?.[2]?.trim(),
        headline: p.headline,
        location: p.location,
        linkedinUrl: p.linkedinUrl,
        memberId: p.memberId,
        networkDistance: p.networkDistance,
        photoUrl: p.pictureUrl,
        ...(met.length ? { met: [...met] } : {}),
        sources: ['unipile'],
        externalIds: p.memberId ? { unipile: p.memberId } : {},
      });
    }
    cursor = r.value.cursor ?? undefined;
    if (!cursor) break;
  }
  await deps.budget?.record(input.userId, {
    provider: 'unipile_search',
    operation: 'search',
    units: 1,
    costUsd: 0,
  });
  return out.slice(0, LINKEDIN_MAX_RESULTS);
}

async function scholarCall(ctx: Ctx, _relax: Relax): Promise<Candidate[]> {
  const { deps, input } = ctx;
  if (!deps.semanticScholar.configured) {
    ctx.unconfigured.add('semantic_scholar');
    return [];
  }
  const g = input.goal;
  const q = [g.topic, ...(g.keywords ?? [])].filter(Boolean).join(' ');
  const r = await cachedCall(ctx, 'sourcing:s2_papers', { q, limit: 50 }, SOURCING_CACHE_TTL.scholar, () =>
    deps.semanticScholar.searchPapers(q, { limit: 50 }),
  );
  if (!r || !note(ctx, r) || !r.ok) return [];
  const counts = new Map<string, { name: string; n: number; latest: number }>();
  for (const p of r.value.data)
    for (const a of p.authors ?? []) {
      if (!a.authorId || !a.name) continue;
      const c = counts.get(a.authorId) ?? { name: a.name, n: 0, latest: 0 };
      c.n++;
      c.latest = Math.max(c.latest, p.year ?? 0);
      counts.set(a.authorId, c);
    }
  const top = [...counts.entries()].sort((a, b) => b[1].n - a[1].n || b[1].latest - a[1].latest).slice(0, 10);
  const authors = await Promise.all(
    top.map(([id]) =>
      cachedCall(ctx, 'sourcing:s2_author', { id }, SOURCING_CACHE_TTL.scholar, () =>
        deps.semanticScholar.author(id),
      ),
    ),
  );
  return top.map(([id, c], i) => {
    const got = authors[i];
    const a: S2Author | undefined = got?.ok ? got.value : undefined;
    const name = a?.name ?? c.name;
    return {
      key: `c${++ctx.seq}`,
      entity: 'person' as const,
      name,
      ...splitName(name),
      title: 'Researcher',
      org: a?.affiliations?.[0],
      headline: a
        ? `${a.paperCount ?? '?'} papers · h-index ${a.hIndex ?? '?'} · ${c.n} on this topic`
        : `${c.n} papers on this topic`,
      url: a?.homepage ?? a?.url ?? undefined,
      sources: ['semantic_scholar' as const],
      externalIds: { semantic_scholar: id },
    };
  });
}

// ---- merge and dedupe ---------------------------------------------------------------------------------------

function splitName(name: string): { firstName: string; lastName: string } {
  const parts = name.trim().split(/\s+/);
  return { firstName: parts[0] ?? '', lastName: parts.slice(1).join(' ') };
}

const nameKey = (s: string | undefined) =>
  norm(s)
    .replace(/[^a-z0-9 ]/g, '')
    .trim();

function strongKeys(c: Candidate): string[] {
  const keys: string[] = [];
  const slug = linkedInSlugOf(c.linkedinUrl);
  if (slug) keys.push(`li:${slug}`);
  if (c.memberId) keys.push(`mid:${c.memberId}`);
  if (c.email) keys.push(`em:${c.email.toLowerCase()}`);
  if (!c.lastNameObfuscated && c.org && c.lastName)
    keys.push(`no:${nameKey(c.firstName)}|${nameKey(c.lastName)}|${normOrg(c.org)}`);
  if (c.entity === 'organization') keys.push(`org:${normOrg(c.name)}`);
  return keys;
}

function looseKey(c: Candidate): string | undefined {
  if (c.entity !== 'person' || !c.org || !c.firstName || !c.lastName) return undefined;
  const initial = nameKey(c.lastName).charAt(0);
  return initial ? `lo:${nameKey(c.firstName)}|${initial}|${normOrg(c.org)}` : undefined;
}

function mergeInto(into: Candidate, c: Candidate): void {
  if (into.lastNameObfuscated && !c.lastNameObfuscated && c.lastName) {
    into.name = c.name;
    into.firstName = c.firstName;
    into.lastName = c.lastName;
    into.lastNameObfuscated = false;
  }
  for (const k of [
    'title',
    'org',
    'headline',
    'location',
    'linkedinUrl',
    'memberId',
    'email',
    'url',
    'photoUrl',
  ] as const)
    if (!into[k] && c[k]) into[k] = c[k];
  if (!into.history?.length && c.history?.length) into.history = c.history;
  if (!into.schools?.length && c.schools?.length) into.schools = c.schools;
  if (!into.about && c.about) into.about = c.about;
  if (c.met?.length) into.met = [...new Set([...(into.met ?? []), ...c.met])];
  if (c.networkDistance !== undefined)
    into.networkDistance = Math.min(into.networkDistance ?? c.networkDistance, c.networkDistance);
  for (const s of c.sources) if (!into.sources.includes(s)) into.sources.push(s);
  into.externalIds = { ...c.externalIds, ...into.externalIds };
}

/** Merge candidates that are the same person: LinkedIn URL / member id, email, name + org (initial for Apollo). */
export function mergeCandidates(cands: Candidate[]): Candidate[] {
  const groups: Candidate[] = [];
  const strong = new Map<string, number>();
  const looseFull = new Map<string, number>();
  const looseObf = new Map<string, number>();
  for (const c of cands) {
    const keys = strongKeys(c);
    const loose = looseKey(c);
    let gi: number | undefined;
    for (const k of keys) {
      gi = strong.get(k);
      if (gi !== undefined) break;
    }
    if (gi === undefined && loose) {
      const found = c.lastNameObfuscated
        ? (looseFull.get(loose) ?? looseObf.get(loose))
        : looseObf.get(loose);
      if (found !== undefined && found >= 0) gi = found;
    }
    if (gi === undefined) {
      groups.push({ ...c, sources: [...c.sources], externalIds: { ...c.externalIds } });
      gi = groups.length - 1;
    } else mergeInto(groups[gi]!, c);
    for (const k of [...keys, ...strongKeys(groups[gi]!)]) if (!strong.has(k)) strong.set(k, gi);
    if (loose) {
      // two different people on one initial (Jane Doe, Jane Dunn) make the initial useless: -1 marks it ambiguous
      const map = c.lastNameObfuscated ? looseObf : looseFull;
      const prev = map.get(loose);
      map.set(loose, prev === undefined || prev === gi ? gi : -1);
    }
  }
  return groups;
}

// ---- fit ----------------------------------------------------------------------------------------------------

const STOP = new Set([
  'the',
  'and',
  'for',
  'with',
  'who',
  'that',
  'are',
  'from',
  'into',
  'any',
  'has',
  'have',
  'a',
  'an',
  'of',
  'in',
  'at',
  'on',
  'or',
  'to',
]);

function candidateText(c: Candidate): string {
  return norm(
    [
      c.name,
      c.title,
      c.org,
      c.headline,
      c.location,
      ...(c.evidence ?? []),
      ...(c.history ?? []).map(jobLine),
      ...(c.schools ?? []),
      c.about,
    ]
      .filter(Boolean)
      .join(' '),
  );
}

/** Rule fallback (§6.2): the share of criteria whose words mostly appear in the candidate's fields. */
export function keywordFit(goal: SourcingGoal, c: Candidate): FitScore {
  const criteria = goal.criteria.length
    ? goal.criteria
    : [...(goal.roles ?? []), ...(goal.orgs ?? []), goal.sector, ...(goal.skills ?? []), goal.topic].filter(
        (x): x is string => !!x,
      );
  if (criteria.length === 0) return { fit: 0.5, reasons: [], ...ruleChecks(goal, c) };
  const text = candidateText(c);
  const matched = criteria.filter((cr) => wordsMostlyIn(text, cr));
  return {
    fit: matched.length / criteria.length,
    reasons: matched.slice(0, 2).map((m) => `Matches "${m}"`),
    ...ruleChecks(goal, c),
  };
}

/** Words a check is phrased with that say nothing about the person ("Works at a venture capital firm"). */
const CHECK_FILLER = new Set([
  'works',
  'work',
  'working',
  'worked',
  'based',
  'lives',
  'living',
  'currently',
  'someone',
  'person',
  'people',
  'they',
  'them',
  'their',
  'does',
  'been',
  'being',
  'was',
  'were',
  'is',
]);

function wordsMostlyIn(text: string, phrase: string): boolean {
  const ws = norm(phrase)
    .split(/[^a-z0-9+#]+/)
    .filter((w) => w.length >= 3 && !STOP.has(w));
  if (ws.length === 0) return false;
  const hits = ws.filter((w) => text.includes(w)).length;
  return hits >= Math.ceil(ws.length / 2);
}

/**
 * The checks without a model: "yes" when every telling word of the check is in what Orbit read about them, else
 * "unknown". Never "no": words that are missing prove nothing, so nobody is left out by this rule.
 */
export function ruleChecks(goal: SourcingGoal, c: Candidate): { checks?: CheckAnswer[] } {
  const asked = askedChecks(goal);
  if (!asked.length) return {};
  const text = candidateText(c);
  return {
    checks: asked.map((k) => {
      // a filter's statement is a sentence about a list ("Works now at Stripe or Plaid"): the rule cannot read it
      if (k.filter) return 'unknown';
      const ws = norm(k.text)
        .split(/[^a-z0-9+#]+/)
        .filter((w) => w.length >= 3 && !STOP.has(w) && !CHECK_FILLER.has(w));
      return ws.length > 0 && ws.every((w) => text.includes(w)) ? 'yes' : 'unknown';
    }),
  };
}

/** The default scorer: Haiku in batches of 20 (§6.2), the keyword rule for any batch or candidate it misses. */
export function llmFitScorer(claude: ClaudeDep): FitScorer {
  return async (goal, user, cands) => {
    const out = new Map<string, FitScore>();
    const batches: Candidate[][] = [];
    for (let i = 0; i < cands.length; i += FIT_BATCH) batches.push(cands.slice(i, i + FIT_BATCH));
    // every batch goes out at once (at most five: MAX_SCORED / FIT_BATCH); they used to wait for each other
    await Promise.all(
      batches.map(async (batch) => {
        const payload: FitCandidate[] = batch.map((c) => ({
          id: c.key,
          name: c.name,
          title: c.title,
          org: c.org,
          location: c.location,
          headline: c.headline,
          evidence: c.evidence?.slice(0, 3),
          ...(c.history?.length ? { jobs: c.history.slice(0, 6).map(jobLine) } : {}),
          ...(c.schools?.length ? { schools: c.schools.slice(0, 4) } : {}),
          ...(c.about ? { about: c.about.slice(0, 300) } : {}),
          ...(c.networkDistance ? { linkedin_degree: c.networkDistance } : {}),
          source: c.sources.join('+'),
        }));
        const asked = askedChecks(goal);
        const r = await claude.parse('sourcing_fit', fitSchema, {
          system: fitSystem(user.firstName, asked.length),
          user: fitUser(
            { title: goal.title, criteria: goal.criteria, checks: asked.map((k) => k.text) },
            payload,
          ),
        });
        if (r.ok)
          for (const s of r.value.scores) {
            const cand = batch.find((c) => c.key === s.id);
            if (!cand) continue;
            const fit = Number.isFinite(s.fit) ? Math.max(0, Math.min(1, s.fit)) : 0;
            // an answer for every check, in order: a short or missing list falls back to the rule, check by check
            const rule = ruleChecks(goal, cand).checks;
            const checks = asked.length
              ? asked.map((_, i) => s.checks?.[i] ?? rule?.[i] ?? 'unknown')
              : undefined;
            out.set(s.id, { fit, reasons: s.reasons.slice(0, 2), ...(checks ? { checks } : {}) });
          }
        for (const c of batch) if (!out.has(c.key)) out.set(c.key, keywordFit(goal, c));
      }),
    );
    return out;
  };
}

// ---- rank (§6.2) --------------------------------------------------------------------------------------------

const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

/**
 * How much of what the search asked is confirmed for a candidate, 0 to 1: a must-have counts double a nice-to-have,
 * "yes" is all of it and "unknown" a part. 1 when the search asked nothing.
 */
export function checkScore(c: Pick<Candidate, 'checks'>): number {
  const ks = c.checks ?? [];
  if (!ks.length) return 1;
  let got = 0;
  let of = 0;
  for (const k of ks) {
    const w = k.need === 'must' ? 2 : 1;
    of += w;
    got += w * (k.answer === 'yes' ? 1 : k.answer === 'unknown' ? 0.4 : 0);
  }
  return got / of;
}

async function rank(ctx: Ctx, cands: Candidate[], batchId: string): Promise<RecommendationRow[]> {
  const { deps, input } = ctx;
  if (cands.length === 0) return [];
  const scorer: FitScorer =
    deps.fitScorer ??
    (deps.claude
      ? llmFitScorer(deps.claude)
      : async (g, _u, cs) => new Map(cs.map((c) => [c.key, keywordFit(g, c)])));
  // who is already known and which orgs have a domain load while Haiku scores fit
  const [fits] = await Promise.all([
    scorer(input.goal, input.user, cands),
    deps.prefetch?.(cands).catch(() => undefined),
  ]);
  const fitOf = (c: Candidate) => fits.get(c.key) ?? keywordFit(input.goal, c);
  const asked = askedChecks(input.goal);
  // must-haves decide who fits: someone a must-have check says "no" about is left out; the answers go on the row
  const kept = asked.length
    ? cands.filter((c) => {
        const answers = fitOf(c).checks ?? [];
        c.checks = asked.map((k, i) => {
          const read = answers[i] ?? 'unknown';
          // a filter LinkedIn's own search applied is met, where the little a search result shows cannot say
          const answer = read === 'unknown' && k.filter && c.met?.includes(k.filter) ? 'yes' : read;
          return { text: k.text, need: k.need, answer, ...(k.filter ? { filter: k.filter } : {}) };
        });
        return !c.checks.some((k) => k.need === 'must' && k.answer === 'no');
      })
    : cands;
  const byFit = [...kept].sort((a, b) => checkScore(b) - checkScore(a) || fitOf(b).fit - fitOf(a).fit);
  const reachTop = new Set(byFit.slice(0, REACH_TOP).map((c) => c.key));
  if (deps.fillEmails) await deps.fillEmails(byFit.slice(0, 60)).catch(() => undefined);

  // each candidate's reach, reply prior and "do they know them" are lookups: a few at a time (they used to run one
  // candidate after another), then the rows are built in the same order as before
  const looked = await mapLimit(byFit, LOOKUP_CONCURRENCY, async (c) => {
    const [p, resp, known] = await Promise.all([
      reachTop.has(c.key) ? deps.reachOf(c) : null,
      deps.responsiveness(c),
      deps.knownPerson ? deps.knownPerson(c) : null,
    ]);
    return { p, resp, known };
  });
  const rows: RecommendationRow[] = [];
  for (const [i, c] of byFit.entries()) {
    const f = fitOf(c);
    const { p, resp, known } = looked[i]!;
    const reach = typeof p === 'number' && p > 0 ? Math.min(1, p) : c.networkDistance === 2 ? 0.05 : 0;
    const responsiveness = Math.max(0, Math.min(1, resp));
    const reasons = [...f.reasons];
    const warmth = deps.warmthOf?.(c, known);
    if (warmth) c.warmth = warmth;
    if (warmth?.why) reasons.unshift(warmth.why);
    // with the warmth read, someone in People it did not call known (saved, warming up) is not said to be known
    else if (known && !warmth)
      reasons.unshift(known.score !== undefined ? `You know them (${known.score})` : 'You know them');
    else if (c.networkDistance === 2) reasons.push('2nd-degree on LinkedIn');
    // with checks asked, the confirmed share of them scales the fit: a full match outranks a guess
    const fitted = asked.length ? f.fit * (0.5 + 0.5 * checkScore(c)) : f.fit;
    const base = WEIGHTS.fit * fitted + WEIGHTS.reach * reach + WEIGHTS.responsiveness * responsiveness;
    const { key: _key, ...candidate } = c;
    rows.push({
      user_id: input.userId,
      goal_id: input.goal.id,
      person_id: known?.personId ?? null,
      candidate,
      source: c.sources.join('+'),
      external_id:
        c.memberId ??
        c.externalIds.apollo ??
        c.externalIds.semantic_scholar ??
        c.linkedinUrl ??
        c.url ??
        null,
      rank: round4(warmth ? warmRank(base, f.fit, warmth.weak ? 3 : warmth.tier) : base),
      fit: round4(f.fit),
      reach: round4(reach),
      responsiveness: round4(responsiveness),
      reasons,
      status: 'new',
      batch_id: batchId,
    });
  }
  return rows.sort((a, b) => b.rank - a.rank);
}
