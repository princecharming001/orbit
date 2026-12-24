/**
 * People at a company the student has no warm path into, found on LinkedIn by Orbit itself (the default action, not a
 * button): one search filtered on the company, ranked for the student's goals (their target roles and functions
 * first, then alumni of their school, then 2nd-degree before 3rd), and kept in this browser.
 *
 * Looking is not adding: nothing here puts anyone in People or on the pipeline. The student's action on a row does
 * (addCompanyFind, startFromCompanyFind).
 *
 * Cost: LinkedIn searches are rationed. An automatic lookup runs at most once per company per student every
 * COMPANY_FINDS_FOR (seven days): the answer, people or nobody, is kept in `kv` under the student and the company's
 * normalized name with the time it was read. Each search takes one of Discover's searches for the day
 * (takeDiscoverSearch, DISCOVER_SEARCHES_PER_DAY), and one company view never runs more than one: the same company
 * asked twice at once shares the one search, and a failed search is not tried again by itself in the same session.
 *
 * Every list of people at a company reads this one lookup: the Company page, the Map, the target plan's card, the chat,
 * Discover, and the open role's pane on Roles (components/roles/useRolePeople.ts through engine/rolesWayIn.ts), so a
 * company costs one search a week wherever the student meets it.
 *
 * linkedInPeopleAt is the target plan's own look for the kinds of people a plan still lacks (a recruiter, someone in
 * the role, an alum): one search per kind, counted against the day's LinkedIn searches where this browser's own
 * LinkedIn makes it.
 */
import {
  cleanRole,
  DIRECT_TIE_SCORE,
  functionOf,
  junkProfile,
  keptOutOfSuggestions,
  normalizeCompany,
  type Person,
  peopleNamed,
  type ReachPath,
  roleFromHeadline,
  schoolShort,
  stripDiacritics,
  titleSimilarity,
  titleStatus,
  type User,
} from '@orbit/core';
import { allPeople } from '../db/rows';
import { db } from '../db/schema';
import { usesMockConnectors } from '../integrations/connectorsMock';
import { callApi, isServerUser } from '../integrations/orbitApi';
import type { LinkedInFound } from '../integrations/unipile';
import { startWarmUpOrOutreach } from './brief';
import { discoverSearchesLeft, noteDiscoverLimit, takeDiscoverSearch } from './discoverFeed';
import { budgetLeft, readBudget, spend } from './enrichment/store';
import { wantedFunctions } from './fitRank';
import { type CompanyReach, ROUTE_LONG_SHOT } from './graph';
import {
  addLinkedInFound,
  type FoundView,
  linkedInLookupReady,
  lookUpLinkedInPeople,
  rememberFound,
  searchLinkedInLive,
} from './linkedinSearch';
import { slightlyLine } from './slightly';
import { orbitRunsWarmUp } from './warmupAuto';

/** A way in under this is a long shot (the badge's "Long shot", on the badge's scale): the find runs anyway. */
export const FAINT_ROUTE_SCORE = ROUTE_LONG_SHOT;
/** The student's own tie at or above this is someone they know there (DIRECT_TIE_SCORE out of 100). */
export const KNOWN_TIE_SCORE = DIRECT_TIE_SCORE / 100;

type RouteLike = { kind: 'direct' | 'warm' | 'cold'; score: number; band?: ReachPath['band'] };
type ReachLike = Pick<CompanyReach, 'people' | 'twoHop'> & Partial<Pick<CompanyReach, 'alumni'>>;

/** One way in, strong enough to lead with: someone the student knows, or a route that is not a long shot. */
export function strongRoute(r: RouteLike): boolean {
  if (r.kind === 'direct') return r.score >= KNOWN_TIE_SCORE;
  if (r.kind === 'warm') return r.band !== 'long_shot' && r.score >= FAINT_ROUTE_SCORE;
  return false;
}

/**
 * How good the student's ways into a company are: `strong` with someone they know there, an alum of their school
 * they know there, or a route through someone that is not a long shot; `weak` when every way in is faint (a long
 * shot through someone, a tie of their own too faint to write on); `none` with nobody at all. Weak counts as no warm
 * path: Orbit finds the best people there to write to directly, and the faint way stays as a long shot under them.
 */
export function warmPathStrength(reach: ReachLike): 'strong' | 'weak' | 'none' {
  if (reach.alumni?.length) return 'strong';
  if (reach.people.some((c) => strongRoute(c.route))) return 'strong';
  if (reach.twoHop.some((t) => t.path.band !== 'long_shot' && t.path.score >= FAINT_ROUTE_SCORE))
    return 'strong';
  return reach.twoHop.length || reach.people.some((c) => c.route.kind !== 'cold') ? 'weak' : 'none';
}

/** A strong way in (warmPathStrength): without one, the people Orbit finds on LinkedIn are the default. */
export function hasWarmPath(reach: ReachLike): boolean {
  return warmPathStrength(reach) === 'strong';
}

/** The same for a plan's picks: no step is a strong way in. */
export function planPathsWeak(steps: { route: RouteLike }[]): boolean {
  return !steps.some((s) => strongRoute(s.route));
}

/**
 * The faint ways in, said once each, for under the list: "You know all five only slightly", "Anika knows Blaise a
 * little". Everyone the student knows only slightly is one line, not one line a person (it was the same fact five times
 * over, and told the student nothing about who to pick). At most `n`, best first.
 */
export function longShots(reach: Pick<CompanyReach, 'people'>, n = 2): string[] {
  const faint = reach.people
    .filter((c) => c.route.kind !== 'cold' && !strongRoute(c.route))
    .sort((a, b) => b.route.score - a.route.score);
  const them = (c: (typeof faint)[number]) => c.person.firstName || c.person.displayName;
  const slight = faint.filter((c) => !(c.route.kind === 'warm' && c.route.via));
  const through = faint.filter((c) => c.route.kind === 'warm' && c.route.via);
  const lines: { score: number; text: string }[] = through.map((c) => ({
    score: c.route.score,
    text: `A long shot: ${c.route.via!.name} knows ${them(c)} a little`,
  }));
  if (slight.length) {
    const all = slight.length === reach.people.length && slight.length > 1;
    const names = slight.map(them);
    lines.push({
      score: slight[0]!.route.score,
      text:
        slight.length === 1
          ? `A long shot: you know ${names[0]} only slightly`
          : all
            ? slightlyLine(slight.length)
            : slight.length <= 3
              ? `You know ${names.slice(0, -1).join(', ')} and ${names.at(-1)} only slightly`
              : `You know ${slight.length} of them only slightly`,
    });
  }
  return lines
    .sort((a, b) => b.score - a.score)
    .slice(0, n)
    .map((l) => l.text);
}

/** How long a company's lookup stands before Orbit looks again by itself. */
export const COMPANY_FINDS_FOR = 7 * 86_400_000;

const KEY = 'companyFinds:';
export const companyFindsKey = (userId: string, company: string) =>
  `${KEY}${userId}:${normalizeCompany(company)}`;

/** One lookup as it is kept: who LinkedIn said works there, as it said it, and when. */
export interface CompanyFindsRecord {
  v: 1;
  company: string;
  at: string;
  people: LinkedInFound[];
}

/** A person at the company, as the list shows them. */
export interface CompanyFind {
  /** the id addLinkedInFound takes ("li:" + member id) */
  id: string;
  memberId: string;
  name: string;
  /** their role, read from the headline */
  title?: string;
  headline?: string;
  profileUrl?: string;
  pictureUrl?: string;
  /** 1, 2 or 3 on LinkedIn */
  distance?: number;
  mutualCount?: number;
  /** went to the student's school, as their headline says */
  alum: boolean;
  /** how they fit the student's goals: a target role, or a target function */
  fit?: 'role' | 'function';
  /** a connection they share with the student, when LinkedIn names one, and who that is in Orbit */
  through?: { name: string; firstName: string; personId?: string };
  /** already in Orbit (saved or started from this list, or known before) */
  personId?: string;
}

export type CompanyLookup =
  | { status: 'found' | 'none'; record: CompanyFindsRecord; cached: boolean }
  /** LinkedIn is not connected (or not ready) for searching */
  | { status: 'not_connected' }
  /** today's searches are used: Discover's share, or LinkedIn's own limit. A kept older answer comes along. */
  | { status: 'budget' | 'limit'; record?: CompanyFindsRecord }
  | { status: 'error'; record?: CompanyFindsRecord }
  /** `cacheOnly` and nothing fresh is kept: nothing was searched */
  | { status: 'not_looked'; record?: CompanyFindsRecord };

/** The kept lookup for a company, fresh or not. */
export async function readCompanyFinds(
  userId: string,
  company: string,
): Promise<CompanyFindsRecord | undefined> {
  if (!normalizeCompany(company)) return undefined;
  const v = (await db.kv.get(companyFindsKey(userId, company)))?.value as CompanyFindsRecord | undefined;
  return v && v.v === 1 && Array.isArray(v.people) ? v : undefined;
}

const fresh = (r: CompanyFindsRecord | undefined, now: Date): r is CompanyFindsRecord =>
  !!r && now.getTime() - Date.parse(r.at) < COMPANY_FINDS_FOR;

/** The kept lookup while it is under a week old (what a view shows at once, searching nothing); else undefined. */
export async function keptCompanyFinds(
  userId: string,
  company: string,
  now = new Date(),
): Promise<CompanyFindsRecord | undefined> {
  const kept = await readCompanyFinds(userId, company);
  return fresh(kept, now) ? kept : undefined;
}

/** One search at a time per student and company: a second caller (the card under a chat answer) shares it. */
const running = new Map<string, Promise<CompanyLookup>>();
/** Lookups that failed in this session: not tried again by themselves until a reload or Search again. */
const failed = new Set<string>();

/** tests only */
export function resetCompanyFindsForTests(): void {
  running.clear();
  failed.clear();
  turns.clear();
}

/**
 * The people at a company on LinkedIn: the kept answer while it is under a week old, else one search (counted against
 * today's Discover searches). `force` is Search again: it looks now even with a fresh answer kept, still within the
 * day's budget. `cacheOnly` never searches (a card under a chat answer whose turn already spent its search). Nobody is
 * added to Orbit.
 */
export function findCompanyPeople(
  user: Pick<User, 'id' | 'school' | 'fullName'>,
  company: string,
  opts: { now?: Date; force?: boolean; cacheOnly?: boolean } = {},
): Promise<CompanyLookup> {
  const key = companyFindsKey(user.id, company);
  // a read of the kept answer never stands in for a search, or the other way round
  const slot = opts.cacheOnly ? `${key}|kept` : key;
  const busy = running.get(slot);
  if (busy) return busy;
  const p = lookUp(user, company, key, opts).finally(() => running.delete(slot));
  running.set(slot, p);
  return p;
}

/** Chat turns that spent their one search (by conversation and the student's message). */
const turns = new Set<string>();

/**
 * The people at a company for a chat answer: automatic, through the same kept lookup the card under the answer reads,
 * and never more than one search in one chat turn (a second company in the same turn reads only what is kept).
 */
export async function companyFindsForTurn(
  user: Pick<User, 'id' | 'school' | 'fullName'>,
  company: string,
  turn: string,
  now = new Date(),
): Promise<{ lookup: CompanyLookup; people: CompanyFind[] }> {
  const spent = turns.has(turn);
  const lookup = await findCompanyPeople(user, company, { now, cacheOnly: spent });
  const searched = !(
    ('cached' in lookup && lookup.cached) ||
    lookup.status === 'not_connected' ||
    lookup.status === 'budget' ||
    lookup.status === 'not_looked'
  );
  if (!spent && searched) {
    if (turns.size > 200) turns.clear();
    turns.add(turn);
  }
  const record = 'record' in lookup ? lookup.record : undefined;
  return { lookup, people: record ? await companyFindsView(user, record) : [] };
}

async function lookUp(
  user: Pick<User, 'id' | 'school' | 'fullName'>,
  company: string,
  key: string,
  opts: { now?: Date; force?: boolean; cacheOnly?: boolean },
): Promise<CompanyLookup> {
  const now = opts.now ?? new Date();
  const name = company.trim();
  if (!normalizeCompany(name)) return { status: 'error' };
  const kept = await readCompanyFinds(user.id, name);
  if (!opts.force && fresh(kept, now))
    return { status: kept.people.length ? 'found' : 'none', record: kept, cached: true };
  if (!opts.force && failed.has(key)) return { status: 'error', record: kept };
  if (!(await linkedInLookupReady(user))) return { status: 'not_connected' };
  if (opts.cacheOnly && !opts.force) return { status: 'not_looked', record: kept };
  if (!(await takeDiscoverSearch(user.id, now))) return { status: 'budget', record: kept };
  const r = await searchCompany(user, name).catch(() => ({ ok: false as const, limit: false }));
  if (!r.ok) {
    if (r.limit) {
      await noteDiscoverLimit(user.id, now);
      return { status: 'limit', record: kept };
    }
    failed.add(key);
    return { status: 'error', record: kept };
  }
  failed.delete(key);
  const record: CompanyFindsRecord = {
    v: 1,
    company: name,
    at: now.toISOString(),
    people: worksThere(r.people, name, user),
  };
  await db.kv.put({ key, value: record });
  return { status: record.people.length ? 'found' : 'none', record, cached: false };
}

/** One LinkedIn search for the people at a company: Orbit's server with an account, this browser's LinkedIn without. */
async function searchCompany(
  user: Pick<User, 'id'>,
  company: string,
): Promise<{ ok: true; people: LinkedInFound[] } | { ok: false; limit: boolean }> {
  if (isServerUser(user.id)) {
    // a server from before the company filter searches `q` as words: the company name still finds them
    const r = await callApi('/linkedin/search', { q: company, company });
    if (!r.ok) return { ok: false, limit: false };
    if (!r.value.ok) return { ok: false, limit: r.value.reason === 'limit' };
    return { ok: true, people: r.value.people };
  }
  const r = await searchLinkedInLive(user, undefined, { filters: { company } });
  if (!r.ok) return { ok: false, limit: !!r.limit };
  return { ok: true, people: r.people.map(({ id: _id, knownPersonId: _k, ...f }) => f) };
}

const loose = (s: string | undefined) =>
  stripDiacritics(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The people a search found who work at the company now, as far as their headline says: not someone whose headline
 * names another employer, a past or hoped-for role, a student, a profile with nothing real on it, or the student.
 */
export function worksThere(
  people: LinkedInFound[],
  company: string,
  user: Pick<User, 'fullName'>,
): LinkedInFound[] {
  const co = normalizeCompany(company);
  const me = loose(user.fullName);
  const seen = new Set<string>();
  return people.filter((f) => {
    if (seen.has(f.memberId)) return false;
    seen.add(f.memberId);
    if (me && loose(f.name) === me) return false;
    const { title, org, notCurrent } = roleFromHeadline(f.headline);
    if (notCurrent) return false;
    const status = titleStatus(f.headline);
    if (status === 'student' || status === 'aspiring') return false;
    const at = normalizeCompany(org);
    if (at && co && at !== co && !at.includes(co) && !co.includes(at)) return false;
    return !junkProfile({
      name: f.name,
      title: cleanRole(title),
      company: org ?? company,
      headline: f.headline,
    });
  });
}

export interface RankGoals {
  targetRoles?: string[];
  targetFunctions?: string[];
  school?: string;
}

/** Their headline names the student's school ("Michigan alum", "University of Michigan"). */
export function alumOf(headline: string | undefined, school: string | undefined): boolean {
  const h = ` ${loose(headline)} `;
  if (!h.trim() || !school?.trim()) return false;
  const names = [loose(school), loose(schoolShort(school))].filter((n) => n.length >= 3);
  return names.some((n) => h.includes(` ${n} `));
}

/** How a role fits the student's goals: one of their target roles, or a target function. */
export function fitOf(title: string | undefined, goals: RankGoals): CompanyFind['fit'] {
  if (!title) return undefined;
  const roles = (goals.targetRoles ?? []).filter((r) => r.trim());
  if (roles.some((r) => titleSimilarity(title, r) >= 0.6)) return 'role';
  const fn = functionOf(title);
  if (!fn) return undefined;
  return wantedFunctions(goals).has(fn) ? 'function' : undefined;
}

const FIT_RANK = { role: 2, function: 1 } as const;

/**
 * Rank people at a company for the student: their target roles and functions first, then alumni of their school,
 * then 2nd-degree before 3rd (a 1st-degree connection before both), then more connections in common. Pure. (People the
 * student already knows are ranked by engine/fitRank, which puts recruiters first; this is the LinkedIn find.)
 */
export function rankCompanyFinds(people: LinkedInFound[], goals: RankGoals): CompanyFind[] {
  return people
    .map((f, i) => {
      const title = cleanRole(roleFromHeadline(f.headline).title);
      return {
        i,
        find: {
          id: `li:${f.memberId}`,
          memberId: f.memberId,
          name: f.name,
          title,
          headline: f.headline,
          profileUrl: f.profileUrl,
          pictureUrl: f.pictureUrl,
          distance: f.distance,
          mutualCount: f.mutualCount,
          alum: alumOf(f.headline, goals.school),
          fit: fitOf(title, goals),
        } satisfies CompanyFind,
      };
    })
    .sort(
      (a, b) =>
        (b.find.fit ? FIT_RANK[b.find.fit] : 0) - (a.find.fit ? FIT_RANK[a.find.fit] : 0) ||
        Number(b.find.alum) - Number(a.find.alum) ||
        (a.find.distance ?? 3) - (b.find.distance ?? 3) ||
        (b.find.mutualCount ?? 0) - (a.find.mutualCount ?? 0) ||
        a.i - b.i,
    )
    .map(({ find }) => find);
}

/**
 * The kept lookup as the list shows it, read now (so inside a live query it follows the student's goals and People):
 * ranked, with who is already in Orbit and who a shared connection is in Orbit.
 */
export async function companyFindsView(
  user: Pick<User, 'id' | 'school'>,
  record: CompanyFindsRecord,
  /** everyone, when the page already has them */
  listed?: readonly Person[],
): Promise<CompanyFind[]> {
  const [goals, people] = await Promise.all([db.goals.get(user.id), listed ?? allPeople(user.id)]);
  const byMember = new Map(people.filter((p) => p.linkedinMemberId).map((p) => [p.linkedinMemberId!, p.id]));
  const ranked = rankCompanyFinds(record.people, {
    targetRoles: goals?.targetRoles,
    targetFunctions: goals?.targetFunctions,
    school: user.school,
  });
  const raw = new Map(record.people.map((f) => [f.memberId, f]));
  // who could introduce them: never a cold pitch
  const live = people.filter((p) => !keptOutOfSuggestions(p));
  return ranked.map((f) => {
    const mutual = raw.get(f.memberId)?.mutualNames?.find((n) => n.trim());
    const known = mutual ? peopleNamed(live, mutual) : [];
    const through = mutual
      ? {
          name: mutual,
          firstName: mutual.trim().split(/\s+/)[0]!,
          personId: known.length === 1 ? known[0]!.id : undefined,
        }
      : undefined;
    return { ...f, personId: byMember.get(f.memberId), ...(through ? { through } : {}) };
  });
}

/** A manual search (Search again) can run now: LinkedIn is ready and today's searches are not used up. */
export async function canSearchCompanyAgain(user: Pick<User, 'id'>, now = new Date()): Promise<boolean> {
  if ((await discoverSearchesLeft(user.id, now)) <= 0) return false;
  return linkedInLookupReady(user);
}

/** Make a person from the list a person in Orbit: in People, with a card at To contact (one thing, never two). */
export async function addCompanyFind(
  user: Pick<User, 'id' | 'school'>,
  find: CompanyFind,
  opts: { now?: Date } = {},
): Promise<{ ok: true; personId: string; chatId?: string } | { ok: false; message: string }> {
  if (find.personId) return { ok: true, personId: find.personId };
  const id = rememberFound({
    memberId: find.memberId,
    name: find.name,
    headline: find.headline,
    profileUrl: find.profileUrl,
    pictureUrl: find.pictureUrl,
    distance: find.distance,
    mutualCount: find.mutualCount,
  });
  const r = await addLinkedInFound(user, [id], opts.now ?? new Date());
  if (!r.ok) return r;
  return { ok: true, personId: r.people[0]!.id, chatId: r.people[0]!.chatId };
}

export type StartOutcome =
  | { ok: true; personId: string; oneClick: true }
  | { ok: true; personId: string; oneClick?: false; draftId?: string; warming: boolean }
  | { ok: false; message: string };

/**
 * The one step a row starts: "Warm up" (Orbit's automated warm-up, started in one click, when that is available;
 * otherwise a warm-up or first message as Orbit would start it) or "Write first message" (a draft, no warm-up). The
 * person joins People and the pipeline here, not before. Every list starts its step through this one function, so a
 * one-click warm-up start can replace it in one place.
 */
export async function startFromCompanyFind(
  user: User,
  find: CompanyFind,
  step: 'warm_up' | 'write',
  now = new Date(),
): Promise<StartOutcome> {
  const added = await addCompanyFind(user, find, { now });
  if (!added.ok) return added;
  const { personId } = added;
  // Orbit runs it: the one-click start (components/StartWarmUp.tsx) takes over, with its own toast and plan
  if (step === 'warm_up' && (await orbitRunsWarmUp(user, personId)))
    return { ok: true, personId, oneClick: true };
  const r = await startWarmUpOrOutreach(user, personId, 'linkedin', 'reach', {
    skipWarmUp: step === 'write',
  });
  return { ok: true, personId, draftId: r.draft?.id, warming: !r.draft && !!r.chat?.warmUp };
}

// ---- The target plan's look: one search per kind of person ------------------------------------------------------

/** Which kind of person a plan's search was for: a recruiter, someone in the role, or an alum of the student's school. */
export type FindRole = 'recruiter' | 'team' | 'alum';

/** One person a kind's search picked, as LinkedIn gave them. */
export interface KindFind {
  role: FindRole;
  found: FoundView;
}

/** Why a look stopped early: today's searches are spent, LinkedIn is not connected, or it did not answer. */
export type FindStop = 'limit' | 'not_connected' | 'unavailable';

/** One counted search: the people it found, or why there are none to read. */
async function kindSearch(
  user: Pick<User, 'id'>,
  keywords: string,
  now: Date,
): Promise<{ ok: true; people: FoundView[] } | { ok: false; reason: FindStop }> {
  // with an account the server counts LinkedIn searches; this browser's own LinkedIn counts them here
  if (!isServerUser(user.id) && !usesMockConnectors(user.id)) {
    if (budgetLeft(await readBudget(user.id, now), 'search') <= 0) return { ok: false, reason: 'limit' };
    await spend(user.id, 'search', now);
  }
  return lookUpLinkedInPeople(user, keywords);
}

/** A result is at the company when its headline names it (a result with no headline is given the benefit). */
const headlineAt = (p: FoundView, norm: string) => !p.headline || normalizeCompany(p.headline).includes(norm);

/**
 * People at a company, one kind each: a recruiter (`<company> recruiter`), someone in the role (`<company> <role>`),
 * an alum of the student's school (`<company> <school>`). The target plan's card looks this way for the kinds it does
 * not have yet. Nobody is added to Orbit.
 */
export async function linkedInPeopleAt(
  user: Pick<User, 'id' | 'school'>,
  company: string,
  opts: {
    /** the role the posting names: the team search looks for it */
    role?: string;
    /** the most people to pick in all */
    max: number;
    /** the most to pick from one search (one by default) */
    perSearch?: number;
    /** searches not to run: that kind of person is found already */
    skip?: ReadonlySet<string>;
    /** result ids not to pick */
    seen?: Iterable<string>;
    /** also pick people Orbit already has (left out by default) */
    known?: boolean;
    now?: Date;
  },
): Promise<{ finds: KindFind[]; stopped?: FindStop }> {
  const now = opts.now ?? new Date();
  const per = opts.perSearch ?? 1;
  const queries: [FindRole, string][] = [
    ['recruiter', `${company} recruiter`],
    ['team', opts.role ? `${company} ${opts.role}` : company],
    ...(user.school ? ([['alum', `${company} ${user.school}`]] as [FindRole, string][]) : []),
  ];
  const norm = normalizeCompany(company);
  const seen = new Set(opts.seen ?? []);
  const finds: KindFind[] = [];
  for (const [role, keywords] of queries) {
    if (opts.skip?.has(role) || finds.length >= opts.max) continue;
    const r = await kindSearch(user, keywords, now);
    if (!r.ok) return { finds, stopped: r.reason };
    let took = 0;
    for (const p of r.people) {
      if (took >= per || finds.length >= opts.max) break;
      if ((p.knownPersonId && !opts.known) || seen.has(p.id) || !headlineAt(p, norm)) continue;
      seen.add(p.id);
      finds.push({ role, found: p });
      took++;
    }
  }
  return { finds };
}
