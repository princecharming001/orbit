/**
 * Plan 45 §3 and §4.3: the way into a company with an open role, and the next step there, done where the role is
 * open. Who the student knows there and the alumni come from `pathsFor` at once; intros (a person they know who knows
 * someone there) need the reach graph, read here in the background for the companies on screen and kept for the
 * visit. The actions write the message and return it, so the role's pane shows it under the person: a referral ask
 * to someone they know, a first message to an alum, an intro request through a friend.
 */
import { normalizeCompany, type OutboundMessage, type RoleMatch, schoolShort, type User } from '@orbit/core';
import { db } from '../db/schema';
import type { LinkedInFound } from '../integrations/unipile';
import { type FindRole, type FindStop, linkedInPeopleAt } from './companyFinds';
import { composeDraft, requestIntro } from './drafts';
import { reachCompany } from './graph';
import { addLinkedInFound, linkedInLookupReady, rememberFound } from './linkedinSearch';
import type { RoleIntro } from './roles';
import { addTarget } from './targets';

/** The companies whose intros are read in one visit: past this, the slowest part (one reach per company) waits. */
export const INTRO_COMPANIES = 40;
/** Intros kept per company: the best few routes. */
const PER_COMPANY = 3;

/** Someone the student knows who could introduce them to a person at the company. */
export interface Introducer {
  id: string;
  name: string;
  /** they worked there and left: the row says so */
  former?: boolean;
}

/** One read of the reach graph for a company: the intros, and someone the student knows who used to work there. */
interface ReachRead {
  intros: RoleIntro[];
  former?: Introducer;
}

const cache = new Map<string, Promise<ReachRead>>();
const keyOf = (userId: string, company: string) => `${userId}:${normalizeCompany(company)}`;

/** Forget what was read (a test, or the student's network changed a lot). */
export function forgetIntros(): void {
  cache.clear();
  finds.clear();
}

function reachAt(userId: string, company: string): Promise<ReachRead> {
  const k = keyOf(userId, company);
  let p = cache.get(k);
  if (!p) {
    p = readReach(userId, company).catch(() => ({ intros: [] }));
    cache.set(k, p);
  }
  return p;
}

/** The intros at one company, best first: read once a visit. */
export function introsAt(userId: string, company: string): Promise<RoleIntro[]> {
  return reachAt(userId, company).then((r) => r.intros);
}

/**
 * Someone the student knows who worked at the company and left within a few years, the closest of them: they can
 * introduce the student to a person there now. From the same read as the intros, so it asks nothing more.
 */
export function formerAt(userId: string, company: string): Promise<Introducer | undefined> {
  return reachAt(userId, company).then((r) => r.former);
}

async function readReach(userId: string, company: string): Promise<ReachRead> {
  const r = await reachCompany(userId, company);
  const warm = r.people
    .filter((c) => c.route.kind === 'warm' && c.route.via)
    .sort((a, b) => b.route.score - a.route.score)
    .slice(0, PER_COMPANY);
  const vias = await db.people.bulkGet(warm.map((c) => c.route.via!.id));
  // the same test the Path column uses for "someone the student knows" (pathsFor)
  const left = (r.former ?? []).find(
    ({ person: p }) => (p.tieScore ?? 0) > 0 || p.interactionCount > 0 || p.strength > 0.15,
  )?.person;
  return {
    intros: warm.map((c, i) => ({
      via: { id: c.route.via!.id, name: c.route.via!.name, photoUrl: vias[i]?.photoUrl },
      to: {
        id: c.person.id,
        name: c.person.displayName,
        photoUrl: c.person.photoUrl,
        title: c.person.currentTitle,
      },
      score: c.route.score,
      hops: c.route.path?.hops,
    })),
    former: left && { id: left.id, name: left.displayName, former: true },
  };
}

/**
 * The intros for the companies named, keyed by normalized name: the first INTRO_COMPANIES in the order given (the
 * order the list shows them), one at a time so the page stays quick. `onEach` hears each company as it is read.
 */
export async function introsFor(
  userId: string,
  companies: string[],
  onEach?: (key: string, intros: RoleIntro[]) => void,
): Promise<Map<string, RoleIntro[]>> {
  const out = new Map<string, RoleIntro[]>();
  const seen = new Set<string>();
  for (const c of companies) {
    const k = normalizeCompany(c);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    if (seen.size > INTRO_COMPANIES) break;
    const got = await introsAt(userId, c);
    out.set(k, got);
    onEach?.(k, got);
  }
  return out;
}

/** What an action in the pane gives back: the message written, or why there is none. */
export type WayInResult =
  | { kind: 'draft'; draft: OutboundMessage }
  | { kind: 'warmup'; text: string }
  | { kind: 'failed'; text: string };

/** The role becomes the company's target role, so the message names it (the referral ask reads it from there). */
async function holdRole(user: User, m: RoleMatch): Promise<void> {
  const j = m.job;
  await addTarget(user.id, j.companyName, {
    role: j.title,
    team: j.team,
    postingUrl: j.url || undefined,
    postingSeenAt: j.url ? new Date().toISOString() : undefined,
  });
}

/** Someone the student knows there: ask them for a referral for this role. */
export async function askReferral(user: User, m: RoleMatch, personId: string): Promise<WayInResult> {
  await holdRole(user, m);
  const r = await composeDraft(user, personId, 'referral_ask');
  if (r.kind === 'draft') return { kind: 'draft', draft: r.draft };
  return { kind: 'failed', text: 'Orbit could not write that message. Try again from their page.' };
}

/** An alum there, or anyone the student would write to first: a first message. */
export async function writeFirst(user: User, m: RoleMatch, personId: string): Promise<WayInResult> {
  await holdRole(user, m);
  const r = await composeDraft(user, personId, 'outreach', { confirmed: true });
  if (r.kind === 'draft') return { kind: 'draft', draft: r.draft };
  if (r.kind === 'warmup_started')
    return { kind: 'warmup', text: 'Warm-up started. Orbit sends the first message when it is ready.' };
  return { kind: 'failed', text: 'Orbit could not write that message. Try again from their page.' };
}

/** No one there, but a friend knows someone: ask the friend for an intro, naming the role. */
export async function askIntroForRole(user: User, m: RoleMatch, intro: RoleIntro): Promise<WayInResult> {
  await holdRole(user, m);
  const r = await requestIntro(user, intro.via.id, intro.to.id, {
    path: { score: intro.score, hops: intro.hops },
    posting: { role: m.job.title, team: m.job.team },
  });
  if (r?.draft) return { kind: 'draft', draft: r.draft };
  if (r) return { kind: 'failed', text: 'The intro request is in Drafts, still being written.' };
  return { kind: 'failed', text: 'Orbit could not find one of them to write the intro request.' };
}

// ---- Find people at X, in the pane ----------------------------------------------------------------------------

/**
 * Someone at the company LinkedIn found for the open role. They are a search result only: nobody joins Orbit and
 * nothing is written until the student presses the action on their row.
 */
export interface RoleFind {
  /** the search result's id (`li:<member id>`), what addLinkedInFound takes */
  id: string;
  name: string;
  headline?: string;
  photoUrl?: string;
  /** their LinkedIn profile */
  profileUrl?: string;
  /**
   * which search picked them, checked against the headline: a recruiter's headline says so, and a result of the
   * recruiter search whose headline does not is only someone who works `there`
   */
  picked: FindRole | 'there';
  /** connections the student shares with them, when LinkedIn says */
  mutualCount?: number;
  /** the result as LinkedIn gave it, so they can be added after a reload */
  raw: LinkedInFound;
}

export type RoleFinds = { ok: true; people: RoleFind[] } | { ok: false; reason: FindStop };

/** The most people a look brings back, and the most from one of its three searches. */
export const FINDS_MAX = 5;
const FINDS_PER_SEARCH = 2;
/** Found people are kept this long in this browser: opening the role again shows them without a search. */
const FINDS_KEPT_MS = 7 * 86_400_000;
const RECRUITS = /recruit|talent|sourcer|sourcing|hiring/i;
const findsKey = (userId: string, company: string) => `roles:finds:${keyOf(userId, company)}`;

/** This visit's looks, by company: a second click (or the role opened again) asks LinkedIn nothing. */
const finds = new Map<string, Promise<RoleFinds>>();

/** The warmest first: an alum, then the most shared connections, then a recruiter, then the team. */
const FIND_ORDER: Record<RoleFind['picked'], number> = { alum: 0, recruiter: 2, team: 3, there: 4 };
const findRank = (f: RoleFind) => (f.picked === 'alum' ? 0 : f.mutualCount ? 1 : FIND_ORDER[f.picked]);

/**
 * Why this person, in a few words, from what the search itself said (no lookup per person): the connections the
 * student shares with them, the school they share, or what they do there. Empty when the headline is all there is.
 */
export function findReason(f: RoleFind, user: Pick<User, 'school'>): string {
  if (f.mutualCount) return `${f.mutualCount} mutual connection${f.mutualCount === 1 ? '' : 's'}`;
  if (f.picked === 'alum' && user.school) return `Also went to ${schoolShort(user.school)}`;
  return f.picked === 'recruiter' ? 'Recruits there' : f.picked === 'team' ? 'On the team' : '';
}

/** What an earlier look found (this visit, or kept in this browser), without searching; undefined when none was made. */
export async function keptFindsAt(
  userId: string,
  company: string,
  now = new Date(),
): Promise<RoleFinds | undefined> {
  const k = keyOf(userId, company);
  const live = finds.get(k);
  if (live) return live;
  const people = await keptPeople(userId, company, now);
  if (!people) return undefined;
  const r: RoleFinds = { ok: true, people };
  if (!finds.has(k)) finds.set(k, Promise.resolve(r));
  return r;
}

async function keptPeople(userId: string, company: string, now: Date): Promise<RoleFind[] | undefined> {
  const kept = (await db.kv.get(findsKey(userId, company)))?.value as
    | { at: string; people: RoleFind[] }
    | undefined;
  return kept?.people?.length && now.getTime() - Date.parse(kept.at) <= FINDS_KEPT_MS
    ? kept.people
    : undefined;
}

/**
 * Find people at X, done where the role is open: a recruiter there, people in the role and alumni of the student's
 * school, from LinkedIn (three searches, FINDS_MAX people at most). What it finds is kept for the visit and in this
 * browser; a look that failed is not kept, so Try again looks again.
 */
export function findPeopleAt(user: User, m: RoleMatch, now = new Date()): Promise<RoleFinds> {
  const k = keyOf(user.id, m.job.companyName);
  const had = finds.get(k);
  if (had) return had;
  const p = lookForPeople(user, m, now).catch((): RoleFinds => ({ ok: false, reason: 'unavailable' }));
  finds.set(k, p);
  void p.then((r) => {
    if (!r.ok && finds.get(k) === p) finds.delete(k);
  });
  return p;
}

async function lookForPeople(user: User, m: RoleMatch, now: Date): Promise<RoleFinds> {
  const company = m.job.companyName;
  const kept = await keptPeople(user.id, company, now);
  if (kept) return { ok: true, people: kept };
  if (!(await linkedInLookupReady(user))) return { ok: false, reason: 'not_connected' };
  const r = await linkedInPeopleAt(user, company, {
    role: m.job.title,
    max: FINDS_MAX,
    perSearch: FINDS_PER_SEARCH,
    known: true,
    now,
  });
  if (!r.finds.length && r.stopped) return { ok: false, reason: r.stopped };
  const people = r.finds
    .map(({ role, found: f }): RoleFind => {
      const { id, knownPersonId: _known, ...raw } = f;
      return {
        id,
        name: f.name,
        headline: f.headline,
        photoUrl: f.pictureUrl,
        profileUrl: f.profileUrl,
        picked: role === 'recruiter' && !RECRUITS.test(f.headline ?? '') ? 'there' : role,
        mutualCount: f.mutualCount || undefined,
        raw,
      };
    })
    .map((f, i) => ({ f, i }))
    .sort(
      (a, b) => findRank(a.f) - findRank(b.f) || (b.f.mutualCount ?? 0) - (a.f.mutualCount ?? 0) || a.i - b.i,
    )
    .map(({ f }) => f);
  if (people.length)
    await db.kv.put({ key: findsKey(user.id, company), value: { at: now.toISOString(), people } });
  return { ok: true, people };
}

/** The person joins Orbit only now, when the student acts on them: saved to contact, with a chat at "to contact". */
async function joinFind(user: User, f: RoleFind): Promise<string | undefined> {
  // someone Orbit has already (added from here a moment ago, or there before) is not added twice
  const had = await db.people
    .where('userId')
    .equals(user.id)
    .filter((p) => p.linkedinMemberId === f.raw.memberId)
    .first();
  if (had) return had.id;
  rememberFound(f.raw);
  const r = await addLinkedInFound(user, [f.id]);
  return r.ok ? r.people[0]?.id : undefined;
}

const notAdded = (f: RoleFind): WayInResult => ({
  kind: 'failed',
  text: `Orbit could not add ${f.name.split(' ')[0]}. Try again.`,
});

/**
 * Write first to someone LinkedIn found: they are added to Orbit and the first message is written at once (the
 * student asked to write, so no warm-up is started), shown under their row. Nothing is sent.
 */
export async function writeToFind(user: User, m: RoleMatch, f: RoleFind): Promise<WayInResult> {
  const personId = await joinFind(user, f);
  if (!personId) return notAdded(f);
  await holdRole(user, m);
  const r = await composeDraft(user, personId, 'outreach', { confirmed: true, skipWarmUp: true });
  if (r.kind === 'draft') return { kind: 'draft', draft: r.draft };
  return { kind: 'failed', text: 'Orbit could not write that message. Try again from their page.' };
}

/** Someone LinkedIn found, reached through a person the student knows: they are added, and the friend is asked. */
export async function askIntroToFind(
  user: User,
  m: RoleMatch,
  f: RoleFind,
  via: Pick<Introducer, 'id' | 'name'>,
): Promise<WayInResult> {
  const personId = await joinFind(user, f);
  if (!personId) return notAdded(f);
  return askIntroForRole(user, m, { via, to: { id: personId, name: f.name }, score: 0 });
}
