/**
 * Plan 45 §3 and §4.3: the way into a company with an open role, and the next step there, done where the role is
 * open. Who the student knows there and the alumni come from `pathsFor` at once; intros (a person they know who knows
 * someone there) need the reach graph, read here in the background for the companies on screen and kept for the
 * visit. The actions write the message and return it, so the role's pane shows it under the person: a referral ask
 * to someone they know, a first message to an alum, an intro request through a friend.
 */
import {
  normalizeCompany,
  type OutboundMessage,
  type RoleMatch,
  schoolShort,
  storedConnector,
  type User,
} from '@orbit/core';
import { allPeople } from '../db/rows';
import { db } from '../db/schema';
import {
  addCompanyFind,
  type CompanyFind,
  type CompanyFindsRecord,
  companyFindsView,
  type FindRole,
  type FindStop,
  findCompanyPeople,
  keptCompanyFinds,
  startFromCompanyFind,
} from './companyFinds';
import { composeDraft, requestIntro } from './drafts';
import { reachCompany } from './graph';
import type { RoleIntro } from './roles';
import { addTarget } from './targets';
import { type OneClickResult, startWarmUpOneClick, type WarmUpNotice } from './warmupOneClick';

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

/**
 * Forget the intros read this visit (a test, or the student's network changed a lot). The people found at a company
 * are the shared lookup's (engine/companyFinds.ts), kept a week whatever is forgotten here.
 */
export function forgetIntros(): void {
  cache.clear();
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
  // an introducer, so a close tie: someone in the stored warm-connector pool (graph/connectors.ts), never a person the
  // student is only connected to
  const left = (r.former ?? []).find(({ person: p }) => !!storedConnector(p))?.person;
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

/**
 * The role and its posting as a referral ask names them ("Software Engineer Intern at Stripe" and the link): passed
 * to the message itself, so nothing has to become a target first.
 */
const roleInputs = (m: RoleMatch) => ({
  role: `${m.job.title} at ${m.job.companyName}`,
  ...(m.job.url ? { posting: m.job.url } : {}),
});

/**
 * Make the role's company a target, holding this role: its own named button in the pane, never a side effect of
 * writing to someone. `added` is false when it was a target already, so Undo knows whether to take it off.
 */
export async function addRoleTarget(user: User, m: RoleMatch): Promise<{ added: boolean; id?: string }> {
  const j = m.job;
  const r = await addTarget(user.id, j.companyName, {
    role: j.title,
    team: j.team,
    postingUrl: j.url || undefined,
    postingSeenAt: j.url ? new Date().toISOString() : undefined,
  });
  return { added: r.status === 'added', id: r.target?.id };
}

/** Someone the student knows there: ask them for a referral for this role. The message names the role. */
export async function askReferral(user: User, m: RoleMatch, personId: string): Promise<WayInResult> {
  const r = await composeDraft(user, personId, 'referral_ask', { inputs: roleInputs(m) });
  if (r.kind === 'draft') return { kind: 'draft', draft: r.draft };
  return { kind: 'failed', text: 'Orbit could not write that message. Try again from their page.' };
}

/**
 * An alum there, or anyone the student would write to first: the first message, written now and shown in the pane.
 * The student asked to write, so no warm-up is started, and no company becomes a target.
 */
export async function writeFirst(user: User, _m: RoleMatch, personId: string): Promise<WayInResult> {
  const r = await composeDraft(user, personId, 'outreach', { confirmed: true, skipWarmUp: true });
  if (r.kind === 'draft') return { kind: 'draft', draft: r.draft };
  return { kind: 'failed', text: 'Orbit could not write that message. Try again from their page.' };
}

/** No one there, but a friend knows someone: ask the friend for an intro, naming the role. */
export async function askIntroForRole(user: User, m: RoleMatch, intro: RoleIntro): Promise<WayInResult> {
  const r = await requestIntro(user, intro.via.id, intro.to.id, {
    path: { score: intro.score, hops: intro.hops },
    posting: { role: m.job.title, team: m.job.team },
  });
  if (r?.draft) return { kind: 'draft', draft: r.draft };
  if (r) return { kind: 'failed', text: 'The intro request is in Drafts, still being written.' };
  return { kind: 'failed', text: 'Orbit could not find one of them to write the intro request.' };
}

// ---- People at X, found in the pane ----------------------------------------------------------------------------

/**
 * Someone at the company LinkedIn found for the open role. They are a search result only: nobody joins Orbit and
 * nothing is written until the student presses the action on their row. The look itself is the shared one
 * (engine/companyFinds.ts): the same kept answer, daily budget and ranking as the Company page, the Map and the chat.
 */
export interface RoleFind {
  /** the search result's id (`li:<member id>`) */
  id: string;
  name: string;
  headline?: string;
  photoUrl?: string;
  /** their LinkedIn profile */
  profileUrl?: string;
  /**
   * who they are to the role, read from what the search said: an alum of the student's school, a recruiter's headline
   * says so, someone in the role's line of work (or one of the student's target roles) is `team`, anyone else `there`
   */
  picked: FindRole | 'there';
  /** connections the student shares with them, when LinkedIn says */
  mutualCount?: number;
  /** the person as the shared lookup lists them: what addCompanyFind and startFromCompanyFind take */
  find: CompanyFind;
}

export type RoleFinds = { ok: true; people: RoleFind[] } | { ok: false; reason: FindStop };

/** The most people the pane lists from a look. */
export const FINDS_MAX = 5;
const RECRUITS = /recruit|talent|sourcer|sourcing|hiring/i;

/**
 * Why this person, in a few words, from what the search itself said (no lookup per person): the connections the
 * student shares with them, the school they share, or what they do there. Empty when the headline is all there is.
 */
export function findReason(f: RoleFind, user: Pick<User, 'school'>): string {
  if (f.mutualCount) return `${f.mutualCount} mutual connection${f.mutualCount === 1 ? '' : 's'}`;
  if (f.picked === 'alum' && user.school) return `Also went to ${schoolShort(user.school)}`;
  return f.picked === 'recruiter' ? 'Recruits there' : f.picked === 'team' ? 'On the team' : '';
}

/**
 * The one step on a found person's row: a first message when there is something to open with (a shared school or
 * shared connections), a warm-up otherwise, so a stranger sees the student's name before the message.
 */
export function findStep(f: RoleFind): 'write' | 'warm' {
  return f.picked === 'alum' || (f.mutualCount ?? 0) > 0 ? 'write' : 'warm';
}

/** Who someone is to the role, from their headline and how the shared ranking read them. */
function pickedFrom(f: CompanyFind, m: RoleMatch): RoleFind['picked'] {
  if (f.alum) return 'alum';
  if (RECRUITS.test(f.headline ?? '')) return 'recruiter';
  if (f.fit === 'role') return 'team';
  const words = m.job.title
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length > 3 && !['intern', 'internship', 'senior', 'junior', 'summer'].includes(w));
  const head = (f.headline ?? '').toLowerCase();
  return words.some((w) => head.includes(w)) ? 'team' : 'there';
}

const asRoleFind = (f: CompanyFind, m: RoleMatch): RoleFind => ({
  id: f.id,
  name: f.name,
  headline: f.headline,
  photoUrl: f.pictureUrl,
  // a result without its link still has its member id, which LinkedIn opens as their profile
  profileUrl: f.profileUrl ?? `https://www.linkedin.com/in/${encodeURIComponent(f.memberId)}`,
  picked: pickedFrom(f, m),
  mutualCount: f.mutualCount || undefined,
  find: f,
});

/** A kept lookup as the pane lists it: the shared ranking (the student's goals first), the first FINDS_MAX. */
async function roleFindsOf(user: User, m: RoleMatch, record: CompanyFindsRecord): Promise<RoleFind[]> {
  const view = await companyFindsView(user, record);
  return view.slice(0, FINDS_MAX).map((f) => asRoleFind(f, m));
}

/**
 * What an earlier look found, from any list of people at the company in the last week, without searching; undefined
 * when there is none to show.
 */
export async function keptFindsAt(
  user: User,
  m: RoleMatch,
  now = new Date(),
): Promise<RoleFinds | undefined> {
  const kept = await keptCompanyFinds(user.id, m.job.companyName, now);
  return kept ? { ok: true, people: await roleFindsOf(user, m, kept) } : undefined;
}

/**
 * People at the role's company, looked up on LinkedIn where the role is open, through the shared lookup
 * (findCompanyPeople). The pane calls this by itself when the student has no way in there, so it is careful with
 * searches: one search for the company, counted against today's Discover searches, and what it finds (nobody
 * included) is kept for a week, for this pane and every other list of people there. `again` is Search again: it
 * looks now even with a fresh answer kept, still within the day's budget.
 *
 * A look that failed (not connected, the day's searches spent, LinkedIn not answering) says why. Nobody found joins
 * Orbit; only the action on their row adds them.
 */
export async function findPeopleAt(
  user: User,
  m: RoleMatch,
  now = new Date(),
  opts: { again?: boolean } = {},
): Promise<RoleFinds> {
  try {
    const r = await findCompanyPeople(user, m.job.companyName, { now, force: opts.again });
    switch (r.status) {
      case 'found':
      case 'none':
        return { ok: true, people: await roleFindsOf(user, m, r.record) };
      case 'not_connected':
        return { ok: false, reason: 'not_connected' };
      case 'budget':
      case 'limit':
        return { ok: false, reason: 'limit' };
      default:
        return { ok: false, reason: 'unavailable' };
    }
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

/**
 * The person joins Orbit only now, when the student acts on them: saved with a chat at "to contact". Someone Orbit
 * has already (added from here a moment ago, or there before) is not added twice.
 */
async function joinFind(user: User, f: RoleFind): Promise<string | undefined> {
  const had = await knownFind(user, f);
  if (had) return had;
  const r = await addCompanyFind(user, f.find);
  return r.ok ? r.personId : undefined;
}

async function knownFind(user: User, f: RoleFind): Promise<string | undefined> {
  const had = await allPeople(user.id).then((all) => all.find((p) => p.linkedinMemberId === f.find.memberId));
  return had?.id ?? f.find.personId;
}

const notAdded = (f: RoleFind): WayInResult => ({
  kind: 'failed',
  text: `Orbit could not add ${f.name.split(' ')[0]}. Try again.`,
});

/**
 * Write first message to someone LinkedIn found: they are added to Orbit and the first message is written at once
 * (the student asked to write, so no warm-up is started), shown under their row. Nothing is sent, and the company
 * does not become a target.
 */
export async function writeToFind(user: User, _m: RoleMatch, f: RoleFind): Promise<WayInResult> {
  const personId = await joinFind(user, f);
  if (!personId) return notAdded(f);
  const r = await composeDraft(user, personId, 'outreach', { confirmed: true, skipWarmUp: true });
  if (r.kind === 'draft') return { kind: 'draft', draft: r.draft };
  return { kind: 'failed', text: 'Orbit could not write that message. Try again from their page.' };
}

/**
 * Warm up someone LinkedIn found, the way every list starts it (startFromCompanyFind): they are added to Orbit, and
 * when Orbit runs warm-ups the one-click start takes over (`oneClick`: the pane's useStartWarmUp, with its toast and
 * plan; this module's own call without it). Otherwise a warm-up or the first message starts as Orbit would start it.
 * No sheet opens.
 */
export async function warmUpFind(
  user: User,
  _m: RoleMatch,
  f: RoleFind,
  oneClick?: (
    personId: string,
  ) => Promise<OneClickResult | { kind: 'starting'; notice: WarmUpNotice } | undefined>,
): Promise<WayInResult> {
  const first = f.name.split(' ')[0];
  const had = await knownFind(user, f);
  const r = await startFromCompanyFind(user, had ? { ...f.find, personId: had } : f.find, 'warm_up');
  if (!r.ok) return { kind: 'failed', text: r.message };
  if (r.oneClick) {
    const o = await (oneClick ?? ((id: string) => startWarmUpOneClick(user, id, 'reach')))(r.personId);
    if (!o) return { kind: 'warmup', text: `Starting a warm-up with ${first}.` };
    if (o.kind === 'refused') return { kind: 'failed', text: o.notice.text };
    return {
      kind: 'warmup',
      text:
        o.kind === 'started' || o.kind === 'starting'
          ? `Warming up ${first}. Orbit writes when it is time.`
          : o.notice.text,
    };
  }
  const draft = r.draftId ? await db.outbound.get(r.draftId) : undefined;
  if (draft) return { kind: 'draft', draft };
  if (r.warming) return { kind: 'warmup', text: `Warming up ${first}. Orbit writes when it is time.` };
  return { kind: 'failed', text: 'Orbit could not start that. Try again from their page.' };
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
