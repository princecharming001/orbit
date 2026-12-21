/**
 * Discover's sourcing and scoring (plan 17 D): which LinkedIn searches find people worth meeting, and how well each
 * person fits and how easy they are to reach, as continuous scores so two cards rarely read the same.
 *
 * What it reads about the student: their goals (roles, functions, industries, places, target companies by priority),
 * their resume (where they worked), who they actually wrote to (titles and companies; people who replied count
 * double) and what they turned down on Discover (a company or a role that was wrong). Every reason it gives is one
 * the data proves: a role match is read from the person's title, never from a headline that only hopes for the role,
 * and a school is claimed only with education evidence.
 */

import { article } from '../drafts/phrasing';
import { isRecruiter } from '../drafts/sector';
import { normalizeCompany, stripDiacritics } from '../text/normalize';
import type { Goal, RecruitingGoals, ResumeFacet, TargetCompany } from '../types';
import { rankScore, replyOdds } from './quality';
import {
  FUNCTION_SEARCH_TITLE,
  LEVEL_ANSWERS,
  LEVEL_FIT,
  LEVEL_RANK,
  searchTitleFor,
  type TitleLevel,
  type TitleStatus,
  titleFunctions,
  titleLevel,
  titleSimilarity,
  titleStatus,
} from './title';
import { parseWantToMeet, type WantToMeet, wantFit, wantsAnything } from './wantToMeet';
import { schoolShort, WANT_TO_MEET_ANY } from './why';

/** Someone the student wrote to (or started writing to): what kind of person they reach out to. */
export interface OutreachExample {
  /** first name, for a reason that names them ("like Maya, who replied") */
  name?: string;
  title?: string;
  company?: string;
  replied: boolean;
}

/** A card the student turned down on Discover, with the reason they picked. */
export interface DismissSignal {
  reason: string;
  title?: string;
  company?: string;
}

export interface DiscoverProfile {
  school?: string;
  /** titles of the roles the student targets, as people in them write them ("Software Engineer") */
  targetTitles: string[];
  targetFunctions: string[];
  industries: string[];
  /** places the student wants to work (Remote left out: it is not a place to search) */
  locations: string[];
  /** where the student lives now or comes from: a weaker pull than a target place */
  homeLocations: string[];
  targetCompanies: { name: string; key: string; priority: 1 | 2 | 3 }[];
  /** organisations on the student's resume; `current` only when the resume says "present" */
  pastOrgs: { name: string; key: string; title?: string; current: boolean }[];
  outreach: OutreachExample[];
  dismissed: DismissSignal[];
  /** who the student said they most want to meet (plan 24), read for roles, levels, alumni and topic words */
  wantToMeet?: WantToMeet;
}

const uniqBy = <T>(xs: T[], key: (x: T) => string): T[] => {
  const seen = new Set<string>();
  return xs.filter((x) => {
    const k = key(x);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

const placeName = (s: string | undefined) => (s ?? '').split(',')[0]!.trim();

export function buildDiscoverProfile(inp: {
  user: { school?: string; currentCity?: string; homeCity?: string };
  goals?: Partial<
    Pick<
      RecruitingGoals,
      'targetRoles' | 'targetFunctions' | 'targetIndustries' | 'targetLocations' | 'wantToMeet'
    >
  >;
  targetCompanies: Pick<TargetCompany, 'nameRaw' | 'priority' | 'status'>[];
  resumeFacets: Pick<
    ResumeFacet,
    'kind' | 'organizationName' | 'title' | 'startDate' | 'endDate' | 'excluded'
  >[];
  outreach?: OutreachExample[];
  dismissed?: DismissSignal[];
  /** the goals the student set in the chat or Settings (plan 30): their roles, companies and places count too */
  userGoals?: Pick<Goal, 'targets' | 'priority' | 'status'>[];
}): DiscoverProfile {
  const g = inp.goals ?? {};
  const active = (inp.userGoals ?? []).filter((x) => x.status === 'active');
  const goalRoles = active.flatMap((x) => x.targets.roles ?? []);
  const goalPlaces = active.flatMap((x) => x.targets.geographies ?? []);
  const goalCompanies = active.flatMap((x) =>
    (x.targets.organizations ?? []).map((nameRaw) => ({
      nameRaw,
      priority: x.priority,
      status: 'active' as const,
    })),
  );
  const titles = uniqBy(
    [
      ...(g.targetRoles ?? []).map(searchTitleFor),
      ...goalRoles.map(searchTitleFor),
      ...(g.targetFunctions ?? []).map((f) => FUNCTION_SEARCH_TITLE[f] ?? f),
    ].filter((t) => t.trim().length > 1),
    (t) => t.toLowerCase(),
  ).slice(0, 6);
  return {
    school: inp.user.school?.trim() || undefined,
    targetTitles: titles,
    targetFunctions: g.targetFunctions ?? [],
    industries: (g.targetIndustries ?? []).map((i) => i.trim()).filter(Boolean),
    locations: uniqBy(
      [...(g.targetLocations ?? []), ...goalPlaces].map(placeName).filter((l) => l && !/^remote$/i.test(l)),
      (l) => l.toLowerCase(),
    ),
    homeLocations: [inp.user.currentCity, inp.user.homeCity].map(placeName).filter(Boolean),
    targetCompanies: uniqBy(
      [...inp.targetCompanies, ...goalCompanies]
        .filter((t) => t.status !== 'closed')
        .map((t) => ({ name: t.nameRaw, key: normalizeCompany(t.nameRaw), priority: t.priority }))
        .sort((a, b) => a.priority - b.priority),
      (t) => t.key,
    ),
    pastOrgs: uniqBy(
      inp.resumeFacets
        .filter((f) => f.kind === 'experience' && !f.excluded && f.organizationName)
        .map((f) => ({
          name: f.organizationName!,
          key: normalizeCompany(f.organizationName),
          title: f.title,
          current: !!f.startDate && !f.endDate,
        })),
      (o) => o.key,
    ),
    outreach: inp.outreach ?? [],
    dismissed: inp.dismissed ?? [],
    ...(g.wantToMeet && wantsAnything(parseWantToMeet(g.wantToMeet))
      ? { wantToMeet: parseWantToMeet(g.wantToMeet) }
      : {}),
  };
}

// ---- sourcing ----------------------------------------------------------------------------------------------------

export type DiscoverQueryKind =
  | 'alumni_at_target'
  | 'role_at_target'
  | 'alumni_in_role'
  | 'like_replied'
  | 'like_reached'
  | 'replied_company'
  | 'past_org'
  | 'role_in_place'
  | 'industry_role'
  | 'want_to_meet'
  | 'alumni';

/** One LinkedIn people search: filters as the proxy's /search takes them, a weight, and why it finds good people. */
export interface DiscoverQuery {
  /** stable across days, so its cursor is kept and the next page continues where the last one stopped */
  key: string;
  kind: DiscoverQueryKind;
  title?: string;
  company?: string;
  school?: string;
  location?: string;
  keywords?: string;
  weight: number;
  why: string;
}

function queryKey(q: Omit<DiscoverQuery, 'key' | 'weight' | 'why' | 'kind'>): string {
  return ['title', 'company', 'school', 'location', 'keywords']
    .map((k) => `${k}=${(q[k as keyof typeof q] ?? '').toString().toLowerCase().trim()}`)
    .join('&');
}

/** The roles the student turned down twice are not searched again, once halves the search. */
function roleBlock(profile: DiscoverProfile, title: string | undefined): number {
  if (!title) return 0;
  return profile.dismissed.filter(
    (d) => d.reason === 'wrong_role' && d.title && titleSimilarity(d.title, title) >= 0.75,
  ).length;
}

function companyBlocked(profile: DiscoverProfile, company: string | undefined): boolean {
  if (!company) return false;
  const k = normalizeCompany(company);
  return profile.dismissed.some(
    (d) => d.reason === 'wrong_company' && !!d.company && normalizeCompany(d.company) === k,
  );
}

/** Clusters of what the student's messages went to: titles and companies, people who replied weighing double. */
function outreachClusters(profile: DiscoverProfile) {
  const titles: { title: string; w: number; replied: boolean }[] = [];
  const companies = new Map<string, { name: string; w: number; replied: boolean }>();
  for (const ex of profile.outreach) {
    const w = ex.replied ? 2 : 1;
    if (ex.title && titleStatus(ex.title) === 'working') {
      const c = titles.find((t) => titleSimilarity(t.title, ex.title) >= 0.8);
      if (c) {
        c.w += w;
        c.replied ||= ex.replied;
      } else titles.push({ title: ex.title, w, replied: ex.replied });
    }
    const k = normalizeCompany(ex.company);
    if (k) {
      const c = companies.get(k) ?? { name: ex.company!, w: 0, replied: false };
      c.w += w;
      c.replied ||= ex.replied;
      companies.set(k, c);
    }
  }
  return {
    titles: titles.sort((a, b) => b.w - a.w),
    companies: [...companies.values()].sort((a, b) => b.w - a.w),
  };
}

/**
 * The searches that find people worth meeting, best first: alumni at the target companies, people in the target
 * roles there, alumni in those roles, people like the ones who replied, then the student's past organisations, their
 * places and industries. Companies and roles the student turned down are left out.
 */
export function discoverQueries(profile: DiscoverProfile, max = 24): DiscoverQuery[] {
  const out: DiscoverQuery[] = [];
  const add = (q: Omit<DiscoverQuery, 'key'>) => {
    if (companyBlocked(profile, q.company)) return;
    const block = roleBlock(profile, q.title);
    if (block >= 2) return;
    const key = queryKey(q);
    if (out.some((x) => x.key === key)) return;
    out.push({ ...q, key, weight: q.weight * (block ? 0.5 : 1) });
  };
  const school = profile.school;
  const roles = profile.targetTitles.slice(0, 3);
  for (const tc of profile.targetCompanies.slice(0, 8)) {
    const p = (tc.priority - 1) * 0.1;
    if (school)
      add({
        kind: 'alumni_at_target',
        company: tc.name,
        school,
        weight: 1 - p,
        why: `${school} alumni at ${tc.name}`,
      });
    for (const [i, title] of roles.slice(0, 2).entries())
      add({
        kind: 'role_at_target',
        company: tc.name,
        title,
        weight: 0.9 - p - i * 0.05,
        why: `${title} at ${tc.name}`,
      });
  }
  for (const title of roles) {
    if (school)
      add({
        kind: 'alumni_in_role',
        title,
        school,
        weight: 0.8,
        why: `${school} alumni working as ${title}`,
      });
    for (const location of profile.locations.slice(0, 2))
      add({
        kind: 'role_in_place',
        title,
        location,
        weight: 0.5,
        why: `${title} in ${location}`,
      });
  }
  // who the student said they most want to meet: the roles they named (alumni of their school when they said so), or
  // their topic words in those roles
  const want = profile.wantToMeet;
  if (want) {
    const words = want.words.slice(0, 2).join(' ') || undefined;
    for (const [i, title] of want.titles.slice(0, 2).entries())
      add({
        kind: 'want_to_meet',
        title,
        school: want.alumni ? school : undefined,
        keywords: words,
        weight: 0.85 - i * 0.05,
        why: 'Who you said you want to meet',
      });
    if (!want.titles.length && (want.alumni || words))
      add({
        kind: 'want_to_meet',
        title: roles[0],
        school: want.alumni ? school : undefined,
        keywords: words,
        weight: 0.7,
        why: 'Who you said you want to meet',
      });
  }
  const { titles, companies } = outreachClusters(profile);
  for (const t of titles.slice(0, 2))
    add({
      kind: t.replied ? 'like_replied' : 'like_reached',
      title: t.title,
      school: t.replied ? undefined : school,
      weight: t.replied ? 0.75 : 0.55,
      why: t.replied ? 'People like those who replied to you' : 'People like those you have written to',
    });
  for (const c of companies.filter((c) => c.replied).slice(0, 2))
    add({
      kind: 'replied_company',
      company: c.name,
      title: roles[0],
      weight: 0.6,
      why: `At ${c.name}, where people replied to you`,
    });
  for (const o of profile.pastOrgs.slice(0, 3))
    add({
      kind: 'past_org',
      company: o.name,
      weight: 0.45,
      why: `At ${o.name}, where you worked`,
    });
  for (const industry of profile.industries.slice(0, 2))
    add({
      kind: 'industry_role',
      keywords: industry,
      title: roles[0],
      weight: 0.4,
      why: roles[0] ? `${roles[0]} in ${industry}` : industry,
    });
  if (!out.length && school) add({ kind: 'alumni', school, weight: 0.5, why: `${school} alumni` });
  return out.sort((a, b) => b.weight - a.weight).slice(0, max);
}

/**
 * The next search to run: the heaviest one not used up, each page already fetched counting against it, so the first
 * pages of several searches come before the third page of one.
 */
export function nextDiscoverQuery(
  queries: DiscoverQuery[],
  progress: Record<string, { pages: number; done?: boolean } | undefined>,
): DiscoverQuery | undefined {
  let best: DiscoverQuery | undefined;
  let bestW = -1;
  for (const q of queries) {
    const p = progress[q.key];
    if (p?.done) continue;
    const w = q.weight * 0.55 ** (p?.pages ?? 0);
    if (w > bestW) {
      best = q;
      bestW = w;
    }
  }
  return best;
}

// ---- scoring -----------------------------------------------------------------------------------------------------

export interface DiscoverCandidate {
  name: string;
  /** the role as their title says it (a headline's first part when there is no title) */
  title?: string;
  company?: string;
  headline?: string;
  location?: string;
  /** LinkedIn degree: 1 a connection, 2 a friend of a friend, 3 further out */
  distance?: number;
  /** mutual connections, when LinkedIn says how many */
  mutualCount?: number;
  /** they went to the student's school, from education evidence (LinkedIn's school filter, their education) */
  schoolEvidence?: boolean;
  /** someone already in Orbit: their closeness and best route */
  known?: { strength: number; pathStrength: number; linkedinConnected?: boolean };
  /** someone the student knows well (Warm or closer) who works at their company now */
  colleague?: {
    firstName: string;
    strength: number /** their full name, for the line that names them */;
    name?: string;
  };
  /** the target list's priority when the caller matched the company by id */
  targetPriority?: 1 | 2 | 3;
  /** a response prior from elsewhere (recommendPeople's responsePrior), instead of the level's */
  prior?: number;
  /** the search that found them, as a last-resort reason */
  why?: string;
  /** reply odds worked out by the caller with more than this knows (recommendPeople) */
  odds?: number;
}

export interface DiscoverReason {
  code: string;
  /** the reason as a full sentence (the search that found them is the search's own words) */
  text: string;
  /** the same reason as a predicate after their first name, for a card's summary sentence (why.ts whySummary) */
  clause?: string;
  /** on target_company: how the target list holds the company ("one of your top target companies") */
  detail?: string;
  /**
   * The reason in a few words for a bullet ("Cornell alum", "Maya works there too"), only what is particular to this
   * person. An empty string: true of anyone the search turns up (a role, a listed company), so no bullet of its own.
   */
  short?: string;
}

export interface DiscoverScore {
  /** Match: how well they fit the student's goals */
  fit: number;
  /** Reach: how warm the path to them is */
  reach: number;
  prior: number;
  /** Reply odds: how likely they are to answer the student */
  odds: number;
  /** what Discover ranks by (quality rankScore) */
  score: number;
  /** something ties them to the student's goals (a role in the target function, a wanted company, the school) */
  goalLink: boolean;
  /** strongest first: the first is the card's one line */
  reasons: DiscoverReason[];
  parts: {
    role: number;
    like: number;
    level: number;
    company: number;
    place: number;
    school: number;
    /** how well they are who the student said they want to meet (plan 24) */
    want: number;
    penalty: number;
  };
  seniority?: TitleLevel;
  status: TitleStatus;
}

const ALIASES: [RegExp, string][] = [
  [/\bnyc\b|\bnew york city\b|\bmanhattan\b|\bbrooklyn\b/g, 'new york'],
  [/\bsf\b|\bbay area\b|\bsilicon valley\b|\bpalo alto\b|\bmenlo park\b|\bmountain view\b/g, 'san francisco'],
  [/\bla\b/g, 'los angeles'],
  [/\bdc\b/g, 'washington'],
];

function placeKey(s: string | undefined): string {
  let t = ` ${stripDiacritics(s ?? '').toLowerCase()} `;
  for (const [re, to] of ALIASES) t = t.replace(re, to);
  return t
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The first of `places` that names the candidate's place (or that it names): "NYC" meets "New York". */
export function placeMatch(candidate: string | undefined, places: string[]): string | undefined {
  const c = placeKey(candidate);
  if (!c) return undefined;
  return places.find((p) => {
    const k = placeKey(p);
    return !!k && (c.includes(k) || k.includes(c));
  });
}

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
const round = (n: number) => Math.round(n * 1000) / 1000;
const noisyOr = (...ps: number[]) => 1 - ps.reduce((acc, p) => acc * (1 - clamp01(p)), 1);

/** How strongly a dismissed role or company argues against this person: a multiplier, 1 when nothing does. */
export function dismissPenalty(
  c: Pick<DiscoverCandidate, 'title' | 'company'>,
  dismissed: DismissSignal[],
): number {
  let m = 1;
  const k = normalizeCompany(c.company);
  if (k && dismissed.some((d) => d.reason === 'wrong_company' && normalizeCompany(d.company) === k))
    m *= 0.25;
  let worst = 0;
  for (const d of dismissed)
    if (d.reason === 'wrong_role' && d.title && c.title)
      worst = Math.max(worst, titleSimilarity(d.title, c.title));
  if (worst >= 0.5) m *= 1 - 0.65 * worst;
  return m;
}

/** The student's own organisation, worded by whether the resume says they are there now. */
function sharedOrgReason(
  org: DiscoverProfile['pastOrgs'][number],
  company: string,
  title?: string,
): DiscoverReason {
  if (org.current)
    return {
      code: 'shared_org_now',
      text: `You both work at ${company}${title ? `, where they are ${article(title)} ${title}` : ''}.`,
      clause: `works at ${company} with you`,
    };
  const verb = /\bintern/i.test(org.title ?? '') ? 'interned' : 'worked';
  return {
    code: 'shared_org',
    text: `Works at ${company}${title ? ` as ${article(title)} ${title}` : ''}, where you ${verb}${org.title ? ` as ${article(org.title)} ${org.title}` : ''}.`,
    clause: `works at ${company}, where you ${verb}`,
  };
}

/**
 * Fit, reach and the reasons for one person. Fit: how alike their title is to the roles the student targets and to
 * the people they wrote to, how good their level is for a student, how much the student wants their company, their
 * place and school; less for what the student turned down. Reach: for someone new, mutual connections (second
 * degree) above a shared school above third degree; for someone known, their closeness and best route. Both are
 * continuous, so cards differ.
 */
export function scoreDiscoverCandidate(c: DiscoverCandidate, profile: DiscoverProfile): DiscoverScore {
  const status = titleStatus(c.title ?? c.headline);
  const inRole = status === 'working';
  // ---- fit ----
  let role = 0;
  for (const t of profile.targetTitles) role = Math.max(role, titleSimilarity(c.title, t));
  // a title in a target function is the role, however it is written ("M&A Associate" is investment banking)
  const fnHit = [...titleFunctions(c.title)].some((f) => profile.targetFunctions.includes(f));
  if (fnHit) role = Math.max(role, 0.65);
  if (!inRole) role *= status === 'incoming' ? 0.6 : 0.3;
  const key = normalizeCompany(c.company);
  let like = 0;
  let likeEx: OutreachExample | undefined;
  for (const ex of profile.outreach) {
    if (!ex.title || !c.title) continue;
    const same = !!key && normalizeCompany(ex.company) === key;
    const s = clamp01(titleSimilarity(c.title, ex.title) * (ex.replied ? 1 : 0.8) + (same ? 0.1 : 0));
    if (s > like || (s === like && ex.replied && !likeEx?.replied)) {
      like = s;
      likeEx = ex;
    }
  }
  if (!inRole) like *= 0.3;
  const seniority = inRole || status === 'incoming' ? titleLevel(c.title) : 'student';
  let level = seniority ? LEVEL_FIT[seniority] : 0.5;
  const replierRanks = profile.outreach
    .filter((ex) => ex.replied && ex.title)
    .map((ex) => titleLevel(ex.title))
    .filter((s): s is TitleLevel => !!s)
    .map((s) => LEVEL_RANK[s]);
  if (seniority && replierRanks.length) {
    const mean = replierRanks.reduce((a, b) => a + b, 0) / replierRanks.length;
    level = 0.75 * level + 0.25 * (1 - Math.min(1, Math.abs(LEVEL_RANK[seniority] - mean) / 4));
  }
  const tc = key ? profile.targetCompanies.find((t) => t.key === key) : undefined;
  const priority = c.targetPriority ?? tc?.priority;
  const PRIORITY_FIT = { 1: 1, 2: 0.85, 3: 0.7 } as const;
  const repliedHere =
    !!key && profile.outreach.some((ex) => ex.replied && normalizeCompany(ex.company) === key);
  const wroteHere = !!key && profile.outreach.some((ex) => normalizeCompany(ex.company) === key);
  const pastOrg = key ? profile.pastOrgs.find((o) => o.key === key) : undefined;
  const text = `${c.headline ?? ''} ${c.company ?? ''} ${c.title ?? ''}`.toLowerCase();
  const industry = profile.industries.find((i) => i.length > 1 && text.includes(i.toLowerCase()));
  // an industry the role's own words name ("Software" in "Software Engineer") says nothing about where they work
  const industryOfWork =
    industry && !(c.title ?? '').toLowerCase().includes(industry.toLowerCase()) ? industry : undefined;
  const company = Math.max(
    priority ? PRIORITY_FIT[priority] : 0,
    repliedHere ? 0.6 : wroteHere ? 0.45 : 0,
    pastOrg ? 0.65 : 0,
    industryOfWork ? 0.35 : 0,
  );
  const targetPlace = placeMatch(c.location, profile.locations);
  const place = targetPlace ? 1 : placeMatch(c.location, profile.homeLocations) ? 0.5 : 0;
  const school = c.schoolEvidence && profile.school ? 1 : 0;
  const penalty = dismissPenalty(c, profile.dismissed);
  // the people the student said they want to meet weigh on top of the rest (only for someone in a role now)
  const wanted = wantFit(
    { title: c.title, company: c.company, headline: c.headline, alum: !!school },
    profile.wantToMeet,
  );
  const want = inRole || status === 'incoming' ? wanted.score : 0;
  const fit = clamp01(
    (0.34 * role + 0.14 * like + 0.14 * level + 0.22 * company + 0.06 * place + 0.1 * school + 0.16 * want) *
      penalty,
  );
  // ---- reach ----
  const answers = seniority ? LEVEL_ANSWERS[seniority] : 0.7;
  let reach: number;
  if (c.known) {
    reach = noisyOr(
      c.known.pathStrength,
      c.known.strength,
      school ? 0.3 : 0,
      c.known.linkedinConnected ? 0.12 : 0,
    );
  } else {
    const m = c.mutualCount ?? 0;
    const degree =
      c.distance === 1
        ? 0.75
        : c.distance === 2
          ? c.mutualCount !== undefined
            ? 0.36 + 0.34 * (1 - Math.exp(-m / 6))
            : 0.4
          : c.distance === 3
            ? 0.12
            : 0.15;
    reach = noisyOr(degree, school ? 0.28 : 0, c.colleague ? 0.5 * c.colleague.strength : 0);
  }
  // reach is the path alone; whether they answer is the reply odds
  reach = clamp01(Math.max(0.05, reach));
  const prior = clamp01(c.prior ?? answers + (school ? 0.05 : 0));
  const odds =
    c.odds ??
    replyOdds({
      title: c.title,
      status,
      recruiter: isRecruiter(c.title),
      alum: !!school,
      sharedOrg: pastOrg ? (pastOrg.current ? 'now' : 'past') : undefined,
      warmPath: c.colleague ? 'colleague' : undefined,
      strength: c.known?.strength,
      distance: c.known ? undefined : c.distance,
      mutualCount: c.mutualCount,
      connected: c.known?.linkedinConnected,
      likeReplied: !!likeEx?.replied && like >= 0.75,
    });
  const score = rankScore({ match: fit, reach, odds });
  const goalLink = (inRole && role >= 0.5) || company > 0 || !!school || like >= 0.75 || want >= 0.6;

  // ---- reasons, strongest first; each one the data proves, as a sentence with its specifics ----
  const reasons: DiscoverReason[] = [];
  const say = (code: string, t: string | undefined, clause?: string, detail?: string, short?: string) => {
    if (!t || reasons.some((r) => r.code === code)) return;
    const r: DiscoverReason = { code, text: t };
    if (clause) r.clause = clause;
    if (detail) r.detail = detail;
    if (short !== undefined) r.short = short;
    reasons.push(r);
  };
  const alumShort = profile.school ? `${schoolShort(profile.school)} alum` : '';
  const target =
    priority === 1
      ? { is: 'one of your top target companies', short: 'one of your top target companies' }
      : { is: 'on your target list', short: 'a company on your target list' };
  const roleHeld = inRole && !!c.title && role >= 0.6;
  if (c.colleague && c.company)
    say(
      'colleague',
      // the same employer is the whole evidence: it does not say the two know each other, so neither does the line
      `${c.colleague.name || c.colleague.firstName}, whom you know well, also works at ${c.company}.`,
      `works at the same company as ${c.colleague.firstName}, whom you know well`,
      undefined,
      `${c.colleague.firstName} works there too`,
    );
  if (school && priority && c.company)
    say(
      'alumni_target',
      `Went to ${profile.school}, like you, and now works at ${c.company}, ${target.short}.`,
      `is a fellow ${profile.school} alum at ${c.company}, ${target.short}`,
      undefined,
      alumShort,
    );
  const where = c.company ? ` at ${c.company}` : '';
  if (school && !priority && roleHeld)
    say(
      'alumni_field',
      `Went to ${profile.school}, like you, and is now ${article(c.title!)} ${c.title}${where}, the kind of role you are aiming for.`,
      `is a fellow ${profile.school} alum, now ${article(c.title!)} ${c.title}${where}`,
      undefined,
      alumShort,
    );
  if (!priority && roleHeld && industryOfWork && c.company)
    say(
      'role_industry',
      `Works as ${article(c.title!)} ${c.title}${where}, in ${industryOfWork}, one of the industries on your list.`,
      `is ${article(c.title!)} ${c.title}${where}, in ${industryOfWork}`,
      undefined,
      '',
    );
  if (want >= 0.6)
    say(
      'want_to_meet',
      wanted.roleHit && c.title
        ? `${c.title}${where}: the kind of person you said you want to meet.`
        : WANT_TO_MEET_ANY,
      wanted.roleHit && c.title
        ? `is ${article(c.title)} ${c.title}${where}, the kind of person you said you want to meet`
        : 'is the kind of person you said you want to meet',
      undefined,
      '',
    );
  if (pastOrg && c.company) {
    const r = sharedOrgReason(pastOrg, c.company, roleHeld ? c.title : undefined);
    say(
      r.code,
      r.text,
      r.clause,
      undefined,
      r.code === 'shared_org_now' ? `You both work at ${c.company}` : `Also worked at ${c.company}`,
    );
  }
  if (likeEx?.replied && likeEx.name && like >= 0.75) {
    // where they work, not their title: the card already shows this person's, and two titles read as one said twice
    const same =
      !!c.title && !!likeEx.title && c.title.trim().toLowerCase() === likeEx.title.trim().toLowerCase();
    const at = likeEx.company ? ` at ${likeEx.company}` : '';
    say(
      'like_replied',
      same
        ? `Has the same role as ${likeEx.name}${at}, who replied to you.`
        : `Has the same kind of role as ${likeEx.name}${at}, who replied to you.`,
      `has the same kind of role as ${likeEx.name}, who replied to you`,
      undefined,
      `Like ${likeEx.name}, who replied to you`,
    );
  }
  if (school)
    say(
      'alumni',
      `Went to ${profile.school}, like you.`,
      `also went to ${profile.school}`,
      undefined,
      alumShort,
    );
  if (priority && c.company)
    say(
      'target_company',
      `Works at ${c.company}. ${c.company} is ${target.is}.`,
      `works at ${c.company}, ${target.short}`,
      target.is,
      '',
    );
  if (roleHeld)
    say(
      'function_match',
      `Works as ${article(c.title!)} ${c.title}${where}, the kind of role you are aiming for.`,
      `is ${article(c.title!)} ${c.title}${where}, the kind of role you want`,
      undefined,
      '',
    );
  // a count of mutual connections says how warm the path is, not why to meet them: it comes after the reasons that do
  if (!c.known && c.mutualCount && c.mutualCount > 0)
    say(
      'mutuals',
      `LinkedIn shows ${c.mutualCount} mutual connection${c.mutualCount === 1 ? '' : 's'} between you.`,
    );
  if (like >= 0.75 && !likeEx?.replied)
    say('like_reached', 'Has the same kind of role as people you have written to.');
  if (targetPlace) say('location', `Based in ${targetPlace}, one of the places you want to work.`);
  if (industryOfWork && c.company) say('industry', `Works in ${industryOfWork} at ${c.company}.`);
  if (!c.known && c.distance === 2 && !c.mutualCount)
    say('second_degree', 'A second degree connection on LinkedIn: you share at least one connection.');
  if (c.why) say('search', c.why);
  return {
    fit: round(fit),
    reach: round(reach),
    prior: round(prior),
    odds,
    score,
    goalLink,
    reasons,
    parts: {
      role: round(role),
      like: round(like),
      level: round(level),
      company: round(company),
      place,
      school,
      want: round(want),
      penalty: round(penalty),
    },
    seniority,
    status,
  };
}

/** Which reason a card shows when it has one line, strongest first (codes from recommendPeople and Discover). */
const REASON_ORDER = [
  'referred',
  'path',
  'colleague',
  'shared_org_now',
  'alumni_target',
  'target_company',
  'alumni_field',
  'want_to_meet',
  'role_industry',
  'shared_org',
  'warm',
  'like_replied',
  'function_match',
  'alumni',
  'mutuals',
  'like_reached',
  'resume_overlap',
  'location',
  'industry',
  'second_degree',
  'search',
];

/** The one line a card shows: the strongest reason it has. */
export function cardReason<T extends { code: string; text: string }>(reasons: T[]): T | undefined {
  const rank = (r: T) => {
    const i = REASON_ORDER.indexOf(r.code);
    return i < 0 ? REASON_ORDER.length : i;
  };
  return [...reasons].sort((a, b) => rank(a) - rank(b))[0];
}
