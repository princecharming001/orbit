/**
 * Paste a job link, get the plan (plan 23 §4.1). From a posting (or a company alone), Orbit picks up to three people
 * who can get the student in: the three strongest ways into the company, the same ones in the same order as the Map's
 * "Best ways in" (engine/waysIn.ts), each said as what they are to the posting (someone who recruits for it, someone
 * on the team, someone who leads it). Each comes with the way in the Map shows (the student's own tie, a warm route
 * through someone, or cold), a day (the best path today, the next ones after it, the person who leads the team after
 * the first one replies) and the draft that fits the route. Nothing is drafted until the student says so, and nothing is sent
 * without their approval.
 *
 * The picking is pure (`planPicks`), over the company list the company page shows (engine/graph.ts companyPeople), so
 * the simulation runs it over hundreds of made-up networks. The plan is kept in this browser (db.targetPlans).
 */
import {
  type CoffeeChat,
  functionOf,
  normalizeCompany,
  type PostingInfo,
  type ReachHop,
  seniorityClass,
  type TargetCompany,
  type TargetPlan,
  type TargetPlanStep,
  type User,
} from '@orbit/core';
import { db } from '../db/schema';
import { linkedInProfileLink, linkIn, postingFromText, readPosting } from '../integrations/postings';
import { startWarmUpOrOutreach, upsertSuggestions } from './brief';
import { linkedInPeopleAt } from './companyFinds';
import { requestIntro } from './drafts';
import { type CompanyPerson, type CompanyTeam, reachCompany, teamOf } from './graph';
import { addLinkedInFound, type FoundView, linkedInLookupReady, rememberFound } from './linkedinSearch';
import { addTarget, findTarget, proposedTarget } from './targets';
import { chainWhyFor } from './warmIntros';
import { strongestWaysIn } from './waysIn';

const DAY = 86_400_000;
/** Stages that mean the student is already talking with them: shown as "already in your pipeline", never redrafted. */
const LIVE_STAGES = new Set<CoffeeChat['stage']>([
  'warming',
  'outreach_sent',
  'replied',
  'scheduling',
  'scheduled',
  'completed',
  'followed_up',
  'nurturing',
]);

export interface PlanInput {
  people: CompanyPerson[];
  chats: Pick<CoffeeChat, 'personId' | 'stage' | 'archivedAt' | 'lastInboundAt' | 'updatedAt'>[];
  posting: Pick<PostingInfo, 'role' | 'team' | 'company'> & Partial<Pick<PostingInfo, 'namesOnPage'>>;
  /** people already picked in another plan this week: nobody is picked twice */
  exclude?: ReadonlySet<string>;
  /**
   * With a company and no role: what the student is going for (their target roles and functions, as goals keep them),
   * to tell who is on the team, the way a posting's role does for a job link.
   */
  fitRole?: string | string[];
  now: Date;
  tz?: string;
}

export interface Picks {
  steps: TargetPlanStep[];
  inPipeline: { personId: string; line: string }[];
  /** reachable people left over, for "9 more people you can reach" */
  more: number;
  /** roles nobody in the network fills */
  missing: TargetPlanStep['role'][];
}

/** The function a posting's role works in: "Software Engineer Intern" is engineering. */
export function roleTeam(role: string | undefined): CompanyTeam | undefined {
  const t = teamOf(role);
  return t === 'other' || t === 'leadership' ? (functionOf(role) as CompanyTeam | undefined) : t;
}

const MANAGES = /\b(manager|lead|head|director|vp|vice president)\b/i;
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The shorthand goals keep functions in ("swe", "pm") as the teams a company page groups people by. */
const GOAL_TEAMS: Record<string, CompanyTeam> = {
  swe: 'engineering',
  'software engineering': 'engineering',
  pm: 'product',
  'product management': 'product',
  design: 'design',
  ds: 'data',
  'data science': 'data',
  'machine learning': 'data',
  ml: 'data',
  research: 'research',
  sales: 'sales',
  marketing: 'marketing',
  finance: 'finance',
  banking: 'finance',
  'investment banking': 'finance',
  quant: 'finance',
  consulting: 'consulting',
  operations: 'operations',
};

/**
 * The teams a plan is for: the posting's role when there is one, else everything the student is going for (each
 * target role and function in their goals), so a plan for a company alone follows the same goals a job link does.
 */
export function fitTeams(posting: Pick<PostingInfo, 'role'>, fitRole?: string | string[]): Set<CompanyTeam> {
  const goals = posting.role ? [posting.role] : Array.isArray(fitRole) ? fitRole : fitRole ? [fitRole] : [];
  const out = new Set<CompanyTeam>();
  for (const g of goals) {
    const t = roleTeam(g) ?? GOAL_TEAMS[g.trim().toLowerCase()];
    if (t) out.add(t);
  }
  return out;
}

/**
 * Who could fill each role: recruiters; people on the role's team (up to senior), narrowed to the posting's team when
 * a title names it; people who lead it (senior, or a title that says manager, lead or head); alumni.
 */
export function roleOf(
  c: CompanyPerson,
  posting: PlanInput['posting'],
  fitRole?: string | string[],
): TargetPlanStep['role'][] {
  const out: TargetPlanStep['role'][] = [];
  const title = c.person.currentTitle ?? '';
  const fns = fitTeams(posting, fitRole);
  if (c.team === 'recruiting') out.push('recruiter');
  const sameFn = fns.size > 0 && (fns.has(c.team) || fns.has(functionOf(title) as CompanyTeam));
  const cls = seniorityClass(title);
  if (sameFn && (cls === 1 || cls === 2 || MANAGES.test(title))) out.push('manager');
  if (sameFn && (cls === 0 || cls === 1 || cls === undefined) && !MANAGES.test(title)) out.push('team');
  if (c.alum) out.push('alum');
  return out;
}

/** How well someone fits the team the posting names: a title that says the team first. */
function teamFit(c: CompanyPerson, posting: PlanInput['posting']): number {
  const team = posting.team?.trim().toLowerCase();
  if (!team) return 0;
  const words = team.split(/\s+/).filter((w) => w.length > 2);
  const title = `${c.person.currentTitle ?? ''} ${c.teamName ?? ''}`.toLowerCase();
  return words.some((w) => title.includes(w)) ? 1 : 0;
}

/** "Payments" in "Software Engineer, Payments" or a title that names the posting's team. */
function onTheTeam(c: CompanyPerson, posting: PlanInput['posting']): boolean {
  return teamFit(c, posting) > 0;
}

function roleText(
  role: TargetPlanStep['role'],
  c: CompanyPerson,
  posting: PlanInput['posting'],
  named: boolean,
) {
  const company = posting.company;
  switch (role) {
    case 'recruiter':
      return named ? 'recruits for this posting' : `recruits at ${company}`;
    case 'manager':
      return named
        ? 'the hiring manager'
        : posting.team
          ? `leads on the ${posting.team} team`
          : 'leads the team';
    case 'team':
      return onTheTeam(c, posting) && posting.team ? `on the ${posting.team} team` : 'knows the team';
    case 'alum':
      return c.person.school ? `went to ${c.person.school}` : 'went to your school';
  }
}

function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  // a weekend day moves to Monday: nobody plans a first message for Saturday
  while (x.getDay() === 0 || x.getDay() === 6) x.setDate(x.getDate() + 1);
  return x;
}

function stepRoute(c: CompanyPerson): TargetPlanStep['route'] {
  return {
    kind: c.route.kind,
    viaId: c.route.via?.id,
    score: c.route.score,
    band: c.route.band,
    line: c.route.line,
    hops: c.route.path?.hops.map((h: ReachHop) => ({ ...h })),
  };
}

/** "replied Thu", "chat booked", "you wrote Mon": where the student stands with someone already in the pipeline. */
function pipelineLine(chat: PlanInput['chats'][number], now: Date, tz?: string): string {
  const day = (iso: string) =>
    Math.abs(now.getTime() - Date.parse(iso)) < 6 * DAY
      ? new Date(iso).toLocaleDateString('en-US', { weekday: 'short', timeZone: tz })
      : new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: tz });
  const when = chat.lastInboundAt ?? chat.updatedAt;
  const what =
    chat.stage === 'scheduled'
      ? 'chat booked'
      : chat.stage === 'completed' || chat.stage === 'followed_up' || chat.stage === 'nurturing'
        ? 'you talked'
        : chat.lastInboundAt
          ? `replied ${day(when)}`
          : chat.stage === 'warming'
            ? 'warming up'
            : `you wrote ${day(chat.updatedAt)}`;
  return `already in your pipeline · ${what}`;
}

/**
 * The picks: the three strongest ways into the company, in the order the Map's company panel shows them under "Best
 * ways in" (engine/waysIn.ts strongestWaysIn, the one list both read): writing to someone there the student really
 * knows, or an introduction through someone they really know, strongest first. The first step is the best path; the
 * next ones are the fallbacks. Someone the student knows only slightly comes after every warmer way, and only when
 * what they do is what the student is going for. With slots still open, a person there saved to contact (no way to
 * them yet) fills a role nobody above holds: a recruiter, someone on the team, someone who leads it.
 *
 * Never someone who asked not to be contacted, who declined, who is already in the pipeline, or who is in another plan
 * this week. A name the posting itself gives keeps a place in the plan (the last one, unless their own path earns a
 * higher one). Each pick says what they are to the posting (recruiter, team, manager, alum); then the days.
 */
export function planPicks(input: PlanInput): Picks {
  const { posting, now } = input;
  const byPerson = new Map<string, PlanInput['chats'][number]>();
  for (const c of input.chats) if (!c.archivedAt) byPerson.set(c.personId, c);
  const inPipeline: Picks['inPipeline'] = [];
  const free: CompanyPerson[] = [];
  for (const c of input.people) {
    if (c.person.doNotContact || c.person.hiddenAt) continue;
    const chat = byPerson.get(c.person.id);
    if (chat?.stage === 'declined') continue;
    if (chat && LIVE_STAGES.has(chat.stage)) {
      inPipeline.push({ personId: c.person.id, line: pipelineLine(chat, now, input.tz) });
      continue;
    }
    if (input.exclude?.has(c.person.id)) continue;
    free.push(c);
  }
  const fns = fitTeams(posting, input.fitRole);
  // what they do is what the student is going for: the posting's or the goals' function (a recruiter fits any)
  const related = (c: CompanyPerson) =>
    fns.size === 0 ||
    c.team === 'recruiting' ||
    fns.has(c.team) ||
    fns.has(functionOf(c.person.currentTitle) as CompanyTeam);
  const named = (c: CompanyPerson, list: string[] | undefined) =>
    (list ?? []).some((n) => sameName(n, c.person.displayName));
  /** the role the posting itself names them in */
  const namedAs = (c: CompanyPerson): TargetPlanStep['role'] | undefined =>
    named(c, posting.namesOnPage?.recruiters)
      ? 'recruiter'
      : named(c, posting.namesOnPage?.managers)
        ? 'manager'
        : undefined;
  type Chosen = { c: CompanyPerson; role: TargetPlanStep['role']; fits: boolean };
  const chosen: Chosen[] = [];
  const taken = new Set<string>();
  /** What they are to the posting: the role it names them in, a role their title fills (one nobody above holds first). */
  const pick = (c: CompanyPerson, as?: TargetPlanStep['role']) => {
    const roles = roleOf(c, posting, input.fitRole);
    const held = new Set(chosen.map((x) => x.role));
    const role =
      as ??
      namedAs(c) ??
      roles.find((r) => r !== 'alum' && !held.has(r)) ??
      roles.find((r) => r !== 'alum') ??
      (c.alum ? ('alum' as const) : undefined);
    taken.add(c.person.id);
    chosen.push({ c, role: role ?? 'team', fits: !!role });
  };
  // the ways in, strongest first: the same list, in the same order, as the Map's "Best ways in". A slight tie in a
  // function the student is not going for is no step of a plan: a marketing associate they are only connected to is
  // not a message of a software student's week
  const ways = strongestWaysIn(free)
    .ways.filter((w) => !w.slight || related(w.entry) || !!namedAs(w.entry))
    .map((w) => w.entry);
  for (const c of ways.slice(0, 3)) pick(c);
  // slots still open: someone there with no way to them yet (saved to contact) who fills a role nobody above holds
  const teamFirst = (a: CompanyPerson, b: CompanyPerson) =>
    Number(!!namedAs(b)) - Number(!!namedAs(a)) ||
    teamFit(b, posting) - teamFit(a, posting) ||
    Number(b.alum) - Number(a.alum) ||
    a.person.displayName.localeCompare(b.person.displayName);
  for (const role of ['recruiter', 'team', 'manager'] as const) {
    if (chosen.length >= 3) break;
    if (chosen.some((x) => x.role === role)) continue;
    const cold = free
      .filter(
        (c) =>
          c.route.kind === 'cold' &&
          !taken.has(c.person.id) &&
          (namedAs(c) === role || (!namedAs(c) && roleOf(c, posting, input.fitRole).includes(role))),
      )
      .sort(teamFirst)[0];
    if (cold) pick(cold, role);
  }
  // a name the posting itself gives is in the plan: in place of the last pick it does not name, never the first
  for (const c of free) {
    if (!namedAs(c) || taken.has(c.person.id)) continue;
    let at = chosen.length;
    if (at >= 3) for (at = chosen.length - 1; at > 0 && namedAs(chosen[at]!.c); ) at--;
    if (at <= 0 && chosen.length >= 3) continue;
    if (at < chosen.length) taken.delete(chosen.splice(at, 1)[0]!.c.person.id);
    pick(c);
  }
  // the days, in the order of the picks: the best path today, the next ones after it (a note of the student's own the
  // next day, an intro ask two days on, never before the pick above it), the one who leads the team after a reply
  const lead = chosen[0];
  let last = 0;
  const steps: TargetPlanStep[] = chosen.map(({ c, role, fits }, i) => {
    const draft: TargetPlanStep['draft'] =
      c.route.kind === 'warm' ? 'intro_request' : c.route.kind === 'cold' ? 'warm_up' : 'outreach';
    let when: TargetPlanStep['when'];
    if (i === 0) when = { kind: 'today', at: now.toISOString() };
    else if (role === 'manager' && lead)
      when = { kind: 'after_reply', at: addDays(now, 5).toISOString(), afterPersonId: lead.c.person.id };
    else {
      last = Math.max(last, c.route.kind === 'warm' ? 2 : 1);
      when = { kind: 'on', at: addDays(now, last).toISOString() };
    }
    return {
      personId: c.person.id,
      role,
      // someone whose title fills no role of the posting is said as that: they work there
      roleText: fits ? roleText(role, c, posting, !!namedAs(c)) : 'works there',
      route: stepRoute(c),
      when,
      draft,
      status: when.kind === 'after_reply' ? 'held' : 'proposed',
    };
  });
  // in the order they go out: the picks' own order, a step that waits on a reply last
  const order = (s: TargetPlanStep) => (s.when.kind === 'today' ? 0 : s.when.kind === 'on' ? 1 : 2);
  const at = new Map(steps.map((s, i) => [s, i]));
  steps.sort((a, b) => order(a) - order(b) || at.get(a)! - at.get(b)!);
  const reachable = free.filter((c) => c.route.kind !== 'cold' && !taken.has(c.person.id)).length;
  const missing = (['recruiter', 'team', 'manager'] as const).filter(
    (r) => !chosen.some((x) => x.role === r),
  );
  return { steps, inPipeline, more: reachable, missing: steps.length >= 3 ? [] : missing };
}

/** "today", "Wed", "after Dana replies": when a step goes, in the plan's words. */
export function whenText(s: TargetPlanStep, nameOf: (id: string) => string, now: Date, tz?: string): string {
  if (s.when.kind === 'today') return 'today';
  if (s.when.kind === 'after_reply') return `after ${nameOf(s.when.afterPersonId ?? '')} replies`;
  const d = new Date(s.when.at);
  const days = Math.round((d.getTime() - now.getTime()) / DAY);
  if (days <= 0) return 'today';
  if (days === 1) return 'tomorrow';
  return d.toLocaleDateString('en-US', { weekday: 'short', timeZone: tz });
}

/** The posting in one line, as the plan's header and the drafts' reason name it. */
export function postingLine(p: Pick<PostingInfo, 'role' | 'team' | 'company' | 'location'>): string {
  return [p.role, p.team, p.company, p.location].filter(Boolean).join(' · ');
}

const planId = (targetId: string, role: string | undefined) =>
  `tp:${targetId}:${normalizeCompany(role ?? '') || (role ?? 'company').toLowerCase().replace(/\s+/g, '-')}`;

/** People picked in plans built this week (other than this one): nobody is picked twice. */
async function pickedThisWeek(userId: string, exceptId: string, now: Date): Promise<Set<string>> {
  const plans = await db.targetPlans.where('userId').equals(userId).toArray();
  return new Set(
    plans
      .filter((p) => p.id !== exceptId && now.getTime() - Date.parse(p.builtAt) < 7 * DAY)
      .flatMap((p) => p.steps.map((s) => s.personId)),
  );
}

/**
 * Build (or rebuild) the plan for a target and a posting, and keep it. Steps the student already drafted keep their
 * state when the same person is picked again; a pick who left the company drops out with the rebuild.
 */
export async function buildTargetPlan(
  user: User,
  target: TargetCompany,
  posting: PostingInfo,
  opts: { now?: Date } = {},
): Promise<TargetPlan> {
  const now = opts.now ?? new Date();
  const id = planId(target.id, posting.role);
  const [reach, chats, previous, exclude] = await Promise.all([
    reachCompany(user.id, target.organizationId ?? target.nameRaw, now),
    db.chats.where('userId').equals(user.id).toArray(),
    db.targetPlans.get(id),
    pickedThisWeek(user.id, id, now),
  ]);
  const goals = await db.goals.get(user.id);
  const picks = planPicks({
    people: reach.people,
    chats,
    posting,
    exclude,
    now,
    tz: user.timezone,
    // a plan for a company alone follows every role and function the student is going for, as a job link follows its role
    fitRole: [...(goals?.targetRoles ?? []), ...(goals?.targetFunctions ?? [])],
  });
  const kept = new Map(
    (previous?.steps ?? []).filter((s) => s.status !== 'proposed').map((s) => [s.personId, s]),
  );
  const plan: TargetPlan = {
    id,
    userId: user.id,
    targetCompanyId: target.id,
    builtAt: now.toISOString(),
    posting,
    steps: picks.steps.map((s) => {
      const had = kept.get(s.personId);
      return had ? { ...s, status: had.status, suggestionId: had.suggestionId } : s;
    }),
    inPipeline: picks.inPipeline,
    more: picks.more,
    cold: reach.people.length === 0,
    suggestionIds: previous?.suggestionIds ?? [],
  };
  await db.targetPlans.put(plan);
  return plan;
}

/** LinkedIn people for the roles the network does not fill: three searches at most, under Discover's daily budget. */
export async function linkedInFinds(
  user: User,
  plan: TargetPlan,
  opts: { now?: Date } = {},
): Promise<{ role: TargetPlanStep['role']; found: FoundView }[]> {
  if (plan.steps.length >= 3 || !(await linkedInLookupReady(user))) return [];
  // one person a search, for the kinds of people the plan does not have yet (engine/companyFinds.ts)
  const { finds } = await linkedInPeopleAt(user, plan.posting.company, {
    role: plan.posting.role,
    max: 3 - plan.steps.length,
    skip: new Set(plan.steps.map((s) => s.role)),
    seen: plan.steps.map((s) => s.personId),
    now: opts.now,
  });
  return finds;
}

const FIND_ROLE_TEXT: Record<TargetPlanStep['role'], (company: string, school?: string) => string> = {
  recruiter: (c) => `recruits at ${c}`,
  team: (c) => `works at ${c}`,
  manager: (c) => `leads a team at ${c}`,
  alum: (c, school) => (school ? `went to ${school} and works at ${c}` : `works at ${c}`),
};

/**
 * Find people at X (the card's button when nobody in the network is there): look on LinkedIn for a recruiter, someone
 * on the team and an alum, and add them to the plan as cold steps (a warm-up first). They join Orbit only when the
 * student drafts for them. Returns how many it added, or why it could not look.
 */
export async function findPlanPeopleOnLinkedIn(
  user: User,
  planId: string,
  opts: { now?: Date } = {},
): Promise<{ ok: true; added: number } | { ok: false; reason: 'linkedin' | 'gone' }> {
  const now = opts.now ?? new Date();
  const plan = await db.targetPlans.get(planId);
  if (!plan) return { ok: false, reason: 'gone' };
  if (!(await linkedInLookupReady(user))) return { ok: false, reason: 'linkedin' };
  const finds = await linkedInFinds(user, plan, { now });
  const fresh = (await db.targetPlans.get(planId)) ?? plan;
  const have = new Set(fresh.steps.map((s) => s.personId));
  const steps: TargetPlanStep[] = finds
    .filter(({ found }) => !have.has(`li:${found.id}`))
    .map(({ role, found }, i) => ({
      personId: `li:${found.id}`,
      role,
      roleText: FIND_ROLE_TEXT[role](fresh.posting.company, user.school),
      route: { kind: 'cold', score: 0, line: 'on LinkedIn, a warm-up first' },
      when:
        i === 0
          ? { kind: 'today', at: now.toISOString() }
          : { kind: 'on', at: addDays(now, i).toISOString() },
      draft: 'warm_up',
      status: 'proposed',
      found: {
        id: found.id,
        name: found.name,
        headline: found.headline,
        pictureUrl: found.pictureUrl,
        raw: { ...found, id: undefined, knownPersonId: undefined },
      },
    }));
  await db.targetPlans.put({
    ...fresh,
    steps: [...fresh.steps, ...steps],
    linkedInSearchedAt: now.toISOString(),
  });
  return { ok: true, added: steps.length };
}

/** Why this person, for the intro ask: "I'm applying for the Software Engineer Intern role at Stripe, and Priya recruits for it." */
export function whyLine(
  first: string,
  step: TargetPlanStep,
  posting: Pick<PostingInfo, 'role' | 'company'>,
): string {
  const clause = /^(the |on the )/.test(step.roleText)
    ? `is ${step.roleText}`
    : step.roleText === 'recruits for this posting'
      ? 'recruits for it'
      : step.roleText;
  return posting.role
    ? `I'm applying for the ${posting.role} role at ${posting.company}, and ${first} ${clause}.`
    : `I'm hoping to work at ${posting.company}, and ${first} ${clause}.`;
}

/** The suggestion card for a plan's first message to someone the student knows: the posting named in its reason. */
async function outreachCard(
  user: User,
  plan: TargetPlan,
  step: TargetPlanStep,
  now: Date,
  /** `draft: false`: only the card, for someone a first message starts with a warm-up choice */
  opts: { draft?: boolean } = {},
) {
  const person = await db.people.get(step.personId);
  if (!person) return undefined;
  const dedupeKey = `plan:${plan.id}:${person.id}`;
  await upsertSuggestions(
    user.id,
    [
      {
        kind: 'new_outreach',
        personId: person.id,
        dedupeKey,
        reasonText: plan.posting.role
          ? `${person.firstName} ${step.roleText}: your plan for the ${plan.posting.role} role at ${plan.posting.company}`
          : `${person.firstName} ${step.roleText}: your plan for ${plan.posting.company}`,
        signals: { plan: 1 },
        payload: { targetCompanyId: plan.targetCompanyId, planId: plan.id },
        urgency: 0.7,
        goalRelevance: 0.9,
        confidence: 0.9,
        priorityScore: 0.75,
      },
    ],
    now,
  );
  const s = await db.suggestions.where('dedupeKey').equals(dedupeKey).first();
  if (!s) return undefined;
  if (!s.outboundMessageId && opts.draft !== false) {
    const { draftForSuggestion } = await import('./brief');
    await draftForSuggestion(user, s, now);
  }
  return (await db.suggestions.get(s.id)) ?? s;
}

/**
 * Draft the steps (all of them, or the people picked): a first message for a direct tie, the intro ask with the note
 * to forward for a warm route, a warm-up for a cold one. A held step ("after Dana replies") is not drafted yet: the
 * reply check drafts it when the reply comes. Nothing is sent.
 */
export async function draftPlan(
  user: User,
  planIdOrPlan: string | TargetPlan,
  which?: string[],
  now = new Date(),
): Promise<{ drafted: number; held: number; plan: TargetPlan }> {
  const plan = typeof planIdOrPlan === 'string' ? await db.targetPlans.get(planIdOrPlan) : planIdOrPlan;
  if (!plan) throw new Error('No such plan');
  let drafted = 0;
  let held = 0;
  const ids = new Set(plan.suggestionIds);
  for (const step of plan.steps) {
    if (which && !which.includes(step.personId)) continue;
    if (step.status === 'held') {
      held++;
      continue;
    }
    if (step.status !== 'proposed') continue;
    const sId = await draftStep(user, plan, step, now);
    if (sId) ids.add(sId);
    step.suggestionId = sId ?? step.suggestionId;
    step.status = step.draft === 'warm_up' ? 'done' : 'drafted';
    drafted++;
  }
  plan.suggestionIds = [...ids];
  await db.targetPlans.put(plan);
  return { drafted, held, plan };
}

async function draftStep(
  user: User,
  plan: TargetPlan,
  step: TargetPlanStep,
  now: Date,
  /** released by the reply check, not by a click: it may draft, and never starts a warm-up on its own */
  opts: { released?: boolean } = {},
): Promise<string | undefined> {
  if (step.found) {
    // a LinkedIn find joins Orbit only now, when the student picked them (after a reload, from what was kept). They
    // are a person with no pipeline card: a first draft opens none, and a warm-up opens its own when it starts
    if (step.found.raw) rememberFound(step.found.raw as Parameters<typeof rememberFound>[0]);
    const added = await addLinkedInFound(user, [step.found.id], now, { pipeline: false, saved: true });
    if (!added.ok) return undefined;
    step.personId = added.people[0]!.id;
  }
  if (step.draft === 'intro_request' && step.route.viaId) {
    const target = await db.people.get(step.personId);
    // a route of three hops: the person asked does not know them, so the ask says who does
    const chain = await chainWhyFor(step.route.hops, step.personId);
    const why = target
      ? [whyLine(target.firstName, step, plan.posting), chain].filter(Boolean).join(' ')
      : chain;
    const r = await requestIntro(user, step.route.viaId, step.personId, {
      path: { score: step.route.score, hops: step.route.hops },
      now,
      posting: plan.posting.role ? { role: plan.posting.role, team: plan.posting.team } : undefined,
      why: why || undefined,
      targetCompanyId: plan.targetCompanyId,
    });
    return r?.suggestion.id;
  }
  if (step.draft === 'warm_up') {
    // a held step whose day came while nobody clicked: a warm-up (a Warming up card and days of LinkedIn steps) is
    // the student's to start, so this raises the card that offers it ("Start warm-up" or "Write now") instead
    if (opts.released) return (await outreachCard(user, plan, step, now, { draft: false }))?.id;
    await startWarmUpOrOutreach(user, step.personId, 'linkedin', 'reach');
    return undefined;
  }
  return (await outreachCard(user, plan, step, now))?.id;
}

/**
 * The reply check's hook (plan 23 §4.6): a held step is drafted once the person it waits on has replied, or on its
 * day when nobody has. Returns how many steps it released.
 */
export async function releaseHeldSteps(user: User, now = new Date()): Promise<number> {
  const plans = await db.targetPlans.where('userId').equals(user.id).toArray();
  let released = 0;
  for (const plan of plans) {
    let changed = false;
    for (const step of plan.steps) {
      if (step.status !== 'held') continue;
      const after = step.when.afterPersonId;
      const chat = after
        ? await db.chats
            .where('personId')
            .equals(after)
            .filter((c) => !c.archivedAt)
            .first()
        : undefined;
      const replied = !!chat?.lastInboundAt && chat.lastInboundAt >= plan.builtAt;
      if (!replied && Date.parse(step.when.at) > now.getTime()) continue;
      // only a plan the student already started drafting goes on by itself
      if (!plan.steps.some((s) => s.status === 'drafted' || s.status === 'done')) continue;
      step.status = 'proposed';
      const sId = await draftStep(user, plan, step, now, { released: true });
      step.suggestionId = sId;
      // a warm-up step is not started here: its card waits in Drafts like any other
      step.status = 'drafted';
      if (sId) plan.suggestionIds = [...new Set([...plan.suggestionIds, sId])];
      released++;
      changed = true;
    }
    if (changed) await db.targetPlans.put(plan);
  }
  return released;
}

/** The plans a person is part of, for "In your plan for Stripe" on their page. */
export async function plansFor(userId: string, personId: string): Promise<TargetPlan[]> {
  return (await db.targetPlans.where('userId').equals(userId).toArray()).filter((p) =>
    p.steps.some((s) => s.personId === personId),
  );
}

const targetFields = (posting: PostingInfo, now: Date) => ({
  role: posting.role,
  team: posting.team,
  postingUrl: posting.url,
  postingSeenAt: posting.url ? now.toISOString() : undefined,
  deadline: posting.deadline,
});

/**
 * A target from a posting (or a company alone), its organization tied, then the plan. With `addTarget: false` the
 * company is not made a target: the plan is built for it as it would be (`proposedTarget`) and the plan's card
 * offers "Make Stripe a target" (`makePlanTarget`). A company that is a target already is used as it is.
 */
export async function planForPosting(
  user: User,
  posting: PostingInfo,
  now = new Date(),
  opts: { addTarget?: boolean } = {},
): Promise<TargetPlan> {
  if (opts.addTarget === false) {
    const key = normalizeCompany(posting.company);
    // the plan built for this company on an earlier look keeps its id, so a second look rebuilds it
    const earlier = (await db.targetPlans.where('userId').equals(user.id).toArray()).find(
      (p) => !!key && normalizeCompany(p.posting.company) === key,
    );
    const target =
      (await findTarget(user.id, posting.company)) ??
      (await proposedTarget(user.id, posting.company, targetFields(posting, now), earlier?.targetCompanyId));
    if (!target) throw new Error('No company');
    return buildTargetPlan(user, target, posting, { now });
  }
  const { target } = await addTarget(user.id, posting.company, targetFields(posting, now));
  if (!target) throw new Error('No company');
  return buildTargetPlan(user, target, posting, { now });
}

/**
 * "Make Stripe a target" on a plan built for a company that is not one yet: the company goes on the targets with what
 * the posting said (the role, the link, a deadline), under the id the plan already uses.
 */
export async function makePlanTarget(
  user: Pick<User, 'id'>,
  planId: string,
  now = new Date(),
): Promise<TargetCompany | undefined> {
  const plan = await db.targetPlans.get(planId);
  if (!plan || plan.userId !== user.id) return undefined;
  const { target } = await addTarget(user.id, plan.posting.company, targetFields(plan.posting, now), {
    id: plan.targetCompanyId,
  });
  // a target made elsewhere meanwhile is the plan's target now
  if (target && target.id !== plan.targetCompanyId)
    await db.targetPlans.update(plan.id, { targetCompanyId: target.id });
  return target;
}

/**
 * What the student pasted (a job link, or a line like "Software Engineer Intern at Stripe") to the plan: the posting
 * read, the target added with its organization, the three picked. The honest states come back as a message.
 */
export async function planFromInput(
  user: User,
  input: string,
  now = new Date(),
  /** `addTarget: false`: show the plan without making the company a target (the plan's card offers that) */
  opts: { addTarget?: boolean } = {},
): Promise<{ ok: true; plan: TargetPlan } | { ok: false; message: string }> {
  const link = linkIn(input);
  // a LinkedIn profile is a person, not a posting: never read as a job page
  if (link && linkedInProfileLink(link))
    return {
      ok: false,
      message:
        "That's a LinkedIn profile, not a job posting. Paste it in the Map's search to see how to reach them.",
    };
  // a company name or "Role at Company" needs no server; a pasted posting's text does
  const typed = link ? undefined : postingFromText(input);
  const read = link
    ? await readPosting(user.id, { url: link }, { now })
    : typed
      ? ({ ok: true, posting: typed, source: 'typed' } as const)
      : await readPosting(user.id, { text: input }, { now });
  if (!read.ok) return { ok: false, message: read.message };
  if (!read.posting.company)
    return { ok: false, message: "That page doesn't look like a job posting. Try the company name." };
  const plan = await planForPosting(user, { ...read.posting, url: read.posting.url ?? link }, now, opts);
  return { ok: true, plan };
}
