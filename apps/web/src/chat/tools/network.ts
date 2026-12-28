/**
 * The networking agent's tools (plan 16): goals, the tie score and the student's own rating of it, research
 * dossiers, finding new people, asking for an introduction, replies and booking, memory, a pause and what is due. Goals, explain_score, rate_closeness and memory work in local mode too (memory is then kept in this
 * browser); the rest need an Orbit account and say so in plain words (never an error) when there is none.
 */
import type {
  ContactFilter,
  Goal,
  GoalKind,
  MemoryKind,
  Person,
  ReplyClass,
  SourcedCandidate,
} from '@orbit/core';
import { GOAL_KINDS, newId, REPLY_CLASSES } from '@orbit/core';
import { notesAbout } from '../../db/reads';
import { allPeople } from '../../db/rows';
import { db } from '../../db/schema';
import { askText } from '../../engine/askText';
import { calendarInvitesAvailable, callLinkName, sendCalendarInvite } from '../../engine/calendarInvite';
import { CLOSENESS_LABELS, type Closeness, explainScore, rateCloseness } from '../../engine/closeness';
import { resolveCompanyRef } from '../../engine/companyRef';
import { allowanceLine, readAllowance, researchMode } from '../../engine/deepResearch';
import { askFriendForIntro, askSaid, type FriendRoute, friendRouteOf } from '../../engine/friends';
import {
  archiveGoal,
  GOAL_KIND_LABELS,
  type GoalInput,
  goalLine,
  listGoals,
  MAX_ACTIVE_GOALS,
  refreshGoals,
  saveGoal,
} from '../../engine/goals';
import { reachCompany } from '../../engine/graph';
import {
  addLinkedInFound,
  LINKEDIN_FOUND_PREFIX,
  linkedInSearchReady,
  rememberFound,
  searchLinkedInLive,
} from '../../engine/linkedinSearch';
import { forget, listMemories, MEMORY_KINDS, remember, searchMemories } from '../../engine/memory';
import { pauseOutreach } from '../../engine/outreach';
import { askForIntro, cachedPath } from '../../engine/paths';
import {
  formIsEmpty,
  interpretAsk,
  type PeopleSearchResult,
  runPeopleSearch,
  type SearchForm,
} from '../../engine/peopleSearch';
import { blockingQuestions, bookCall, draftReply, listReplies } from '../../engine/replies';
import { dossierView, getDossier, localDossier } from '../../engine/research';
import { addSourced, candidateLine, emailNote, tierChip } from '../../engine/sourcing';
import { taglineOf } from '../../engine/tagline';
import type { MockSourced } from '../../integrations/connectorsMock';
import { usesMockConnectors } from '../../integrations/mockFlag';
import { callApi, isAccountMode, isServerUser } from '../../integrations/orbitApi';
import { z } from '../../zod';
import { searchChats } from '../agent/chatContext';
import { clarifyResult } from '../clarify';
import type { ResultEnvelope, ToolContext } from '../types';
import {
  type AnyTool,
  clip,
  defineTool,
  err,
  fmtWhen,
  OPEN_PAUSE_UNTIL,
  ok,
  openEndedPause,
  type Packed,
  plural,
  requirePerson,
  toModel,
  wrapped,
} from './_shared';
import { createDrafts } from './drafts';
import { repliesEnvelope } from './inbox';
import { withoutLeadingThat } from './notes';
import { routesToMany } from './read';

const KINDS = GOAL_KINDS as unknown as [GoalKind, ...GoalKind[]];
const MEM_KINDS = MEMORY_KINDS as unknown as [MemoryKind, ...MemoryKind[]];
const REPLY_KINDS = REPLY_CLASSES as unknown as [ReplyClass, ...ReplyClass[]];

/** A row of a `list` card. */
interface Item {
  /** what a tap on the row's checkbox means: a recommendationId for add_sourced, so the card can pick people */
  id?: string;
  /** the Orbit person this row already is, when the student knows them */
  known?: string;
  text: string;
  sub?: string;
  chip?: string;
  href?: string;
  links?: { label: string; url: string }[];
  /** a person's photo (or initials) at the start of the row */
  avatar?: { name: string; src?: string };
  /** a person found in a search, drawn as a people row (name, role, email and how sure, why they fit) */
  person?: {
    name: string;
    role?: string;
    email?: string;
    emailConfidence?: 'verified' | 'page' | 'pattern' | 'guess';
    why?: string;
    tier?: number;
    linkedinUrl?: string;
    url?: string;
    photo?: string;
  };
}

function list<M>(
  title: string,
  items: Item[],
  forModel: M,
  summary: string,
  href?: string,
  /** what a write just did, said once above the list */
  said?: string,
): ResultEnvelope {
  return ok('list', { title, items, ...(said ? { said } : {}) }, forModel, summary, href);
}

/** People just saved, as rows a person can recognise: their photo, name, and LinkedIn headline (or job) under it. */
async function savedRows(people: { id: string; displayName: string }[]): Promise<Item[]> {
  const rows = await db.people.bulkGet(people.map((p) => p.id));
  return people.map((p, i) => {
    const r = rows[i];
    const sub = r
      ? taglineOf({ headline: r.headline, title: r.currentTitle, company: r.currentOrganizationRaw })
      : undefined;
    return {
      text: p.displayName,
      href: `/people/${p.id}`,
      avatar: { name: p.displayName, ...(r?.photoUrl ? { src: r.photoUrl } : {}) },
      ...(sub ? { sub } : {}),
    };
  });
}

/**
 * What an account-only tool says without an account: a friendly line, never an error. The card always has something
 * to press: Sign in with Google where an account can be made, else `instead` (what works without one), when given.
 */
export function needsAccount(what: string, instead?: { href: string; label: string }): ResultEnvelope {
  const signIn = isAccountMode();
  const summary = signIn
    ? `${what} needs an Orbit account. Sign in with Google first, under Settings, Account, and then ask again.`
    : `${what} needs an Orbit account, and this copy of Orbit runs only on this device, so it is not available here.`;
  const next = signIn ? { href: '/settings/account', label: 'Sign in with Google' } : instead;
  return ok(
    'text',
    { available: false, ...(next ? { next } : {}) },
    { available: false, reason: signIn ? 'sign_in_with_google_first' : 'not_available_in_this_copy' },
    summary,
    next?.href,
  );
}

export function accountReady(ctx: ToolContext): boolean {
  return isServerUser(ctx.user.id);
}

/** The Approve card's reason a risky account tool cannot run yet. */
function accountBlock(ctx: ToolContext): string | undefined {
  if (accountReady(ctx)) return undefined;
  return isAccountMode()
    ? 'This needs an Orbit account. Sign in with Google under Settings, Account first.'
    : 'This needs an Orbit account, which this copy of Orbit does not have.';
}

function goalRef(g: Goal) {
  return {
    id: g.id,
    kind: g.kind,
    kindLabel: GOAL_KIND_LABELS[g.kind],
    title: g.title,
    status: g.status,
    priority: g.priority,
    organizations: g.targets.organizations.slice(0, 8),
    roles: g.targets.roles.slice(0, 8),
    geographies: g.targets.geographies.slice(0, 5),
    dueAt: g.dueAt,
    successMetric: g.successMetric,
  };
}

const goalItem = (g: Goal): Item => ({
  text: g.title,
  chip: GOAL_KIND_LABELS[g.kind],
  sub: [
    [...g.targets.organizations, ...g.targets.roles].slice(0, 4).join(', '),
    g.dueAt ? `by ${g.dueAt}` : '',
    g.status === 'paused' ? 'paused' : '',
  ]
    .filter(Boolean)
    .join(' · '),
  href: '/settings/goals',
});

const listField = (what: string) => z.array(z.string().min(1).max(200)).max(20).optional().describe(what);

const goalFields = {
  title: z
    .string()
    .min(1)
    .max(60)
    .optional()
    .describe("A short name in the student's words, at most 60 characters."),
  organizations: listField('Target companies, funds, labs or schools.'),
  roles: listField('Roles or titles to reach ("PM", "seed investor", "head of operations").'),
  geographies: listField('Places that matter ("New York", "remote").'),
  people: listField('Names of specific people the goal is about.'),
  sector: z
    .string()
    .max(100)
    .optional()
    .describe('The sector or field ("fintech", "climate", "graph learning").'),
  stage: z
    .string()
    .max(60)
    .optional()
    .describe('For fundraising or sales: the stage ("pre-seed", "Series A").'),
  keywords: listField('Other words that describe who fits.'),
  successMetric: z.string().max(200).optional().describe('What done looks like ("8 coffee chats by Dec 1").'),
  dueAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe('A deadline as YYYY-MM-DD (an application deadline, a close date).'),
  priority: z.number().int().min(1).max(3).optional().describe('1 is the top priority, 3 the lowest.'),
  norms: z
    .string()
    .max(700)
    .optional()
    .describe(
      'Only for a field no playbook covers: two or three sentences on how outreach works there, which drafts follow.',
    ),
};

type GoalFields = {
  title?: string;
  organizations?: string[];
  roles?: string[];
  geographies?: string[];
  people?: string[];
  sector?: string;
  stage?: string;
  keywords?: string[];
  successMetric?: string;
  dueAt?: string;
  priority?: number;
  norms?: string;
};

function goalPatch(i: GoalFields, existing?: Goal): Partial<GoalInput> {
  const criteria = { ...(existing?.criteria ?? {}) };
  if (i.sector) criteria.sector = i.sector;
  if (i.stage) criteria.stage = i.stage;
  if (i.keywords) criteria.keywords = i.keywords;
  // the field's outreach norms when no playbook covers it (plan 30): every draft for the goal carries them
  if (i.norms?.trim()) criteria.playbook = i.norms.trim();
  const t = existing?.targets;
  return {
    title: i.title,
    targets: {
      organizations: i.organizations ?? t?.organizations ?? [],
      roles: i.roles ?? t?.roles ?? [],
      geographies: i.geographies ?? t?.geographies ?? [],
      people: i.people ?? t?.people ?? [],
    },
    criteria,
    successMetric: i.successMetric,
    dueAt: i.dueAt,
    priority: i.priority as Goal['priority'] | undefined,
  };
}

// ---------- goals ----------

/** Changes one goal: the shared body of set_goal with a goalId and the router's update_goal. */
async function changeGoal(
  ctx: ToolContext,
  input: GoalFields & { goalId: string; kind?: Goal['kind']; status?: 'active' | 'paused' },
): Promise<ResultEnvelope> {
  const existing = await db.userGoals.get(input.goalId);
  if (!existing || existing.userId !== ctx.user.id || existing.deletedAt)
    throw new Error('Orbit has no goal with that id. List the goals first.');
  const g = await saveGoal(ctx.user, {
    id: existing.id,
    kind: input.kind ?? existing.kind,
    status: input.status,
    ...goalPatch(input, existing),
  });
  return list(
    'Goal updated',
    [goalItem(g)],
    { goal: goalRef(g) },
    `Updated the goal: ${goalLine(g)}.`,
    '/settings/goals',
  );
}

export const setGoalTool = defineTool({
  name: 'set_goal',
  kind: 'write',
  description:
    'Call this when the student asks to track a goal, or says yes after you asked "Want me to track this as a goal?" (pass their words as evidence), and with goalId (from list_goals) when they ask to change one: its name, targets, deadline or priority, or to pause or restart it. Lists you pass replace the old ones, so include what should stay. Never track a goal you only inferred until the student agreed. At most five goals are active.',
  input: z.object({
    goalId: z.string().optional().describe('The goal to change (from list_goals); leave out for a new goal.'),
    kind: z.enum(KINDS).optional().describe('What the goal is for. Needed for a new goal.'),
    status: z
      .enum(['active', 'paused'])
      .optional()
      .describe('With goalId: pause a goal, or make it active again.'),
    ...goalFields,
    evidence: z
      .string()
      .max(400)
      .optional()
      .describe("For a goal you proposed: the student's own words it came from."),
  }),
  capabilities: ['goal_set', 'goal_update'],
  progress: 'Saving your goal',
  async execute(input, ctx) {
    if (input.goalId) return changeGoal(ctx, { ...input, goalId: input.goalId });
    if (!input.kind)
      return err(
        'Say what the goal is for (recruiting, fundraising, sales, hiring, advice, cofounder, community or collaboration).',
      );
    const g = await saveGoal(ctx.user, {
      kind: input.kind,
      ...goalPatch(input),
      source: input.evidence ? 'inferred' : 'user',
      evidence: input.evidence,
    });
    const active = (await listGoals(ctx.user.id)).filter((x) => x.status === 'active');
    // the goal as the student said it: its title, who it is aimed at, and a date as a day ("by Dec 1")
    const aimed = [...g.targets.organizations, ...g.targets.roles].slice(0, 3);
    const due = g.dueAt ? new Date(`${g.dueAt}T12:00:00`) : undefined;
    const line = `${g.title}${aimed.length ? ` (${aimed.join(', ')})` : ''}${
      due && !Number.isNaN(due.getTime())
        ? `, by ${due.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
        : ''
    }`;
    const said = `Added to your goals: ${line}. You have ${plural(active.length, 'active goal')}.`;
    return list(
      'Your goals',
      active.map(goalItem),
      { goal: goalRef(g), active: active.length, max: MAX_ACTIVE_GOALS },
      said,
      '/settings/goals',
      said,
    );
  },
  toModel,
});

export const listGoalsTool = defineTool({
  name: 'list_goals',
  kind: 'read',
  description:
    'Call this when the student asks what their goals are, what they are working toward, or before you change or archive a goal (to get its id). Returns each goal with its kind, title, targets, deadline and priority.',
  input: z.object({
    includeDone: z.boolean().optional().describe('Also list paused and finished goals.'),
  }),
  capabilities: ['goal_list'],
  progress: 'Reading your goals',
  async execute(input, ctx) {
    await refreshGoals(ctx.user.id).catch(() => undefined);
    const goals = await listGoals(ctx.user.id, { includeDone: input.includeDone });
    if (!goals.length)
      return ok(
        'text',
        { goals: [] },
        { goals: [] },
        "No goals yet. Tell me what you're working toward, like a summer internship in product, and I'll keep track of it.",
        '/settings/goals',
      );
    return list(
      'Your goals',
      goals.map(goalItem),
      { goals: goals.map(goalRef) },
      `${plural(goals.length, 'goal')}: ${goals.map((g) => g.title).join('; ')}.`,
      '/settings/goals',
    );
  },
  toModel,
});

/** The router's name for changing a goal; the model uses set_goal with a goalId (plan 35 A1). */
export const updateGoalTool = defineTool({
  name: 'update_goal',
  kind: 'write',
  description:
    'Call this when the student asks to change a goal from the router (the model uses set_goal with a goalId): its name, targets, deadline or priority, or to pause or restart it. Lists replace the old ones.',
  input: z.object({
    goalId: z.string().describe('The goal to change (from list_goals).'),
    kind: z.enum(KINDS).optional().describe('A different kind, if the goal is really about something else.'),
    status: z.enum(['active', 'paused']).optional().describe('Pause a goal, or make it active again.'),
    ...goalFields,
  }),
  capabilities: ['goal_update'],
  progress: 'Updating your goal',
  execute: (input, ctx) => changeGoal(ctx, input),
  toModel,
});

export const archiveGoalTool = defineTool({
  name: 'archive_goal',
  kind: 'write',
  description:
    'Call this when the student says a goal is done, dropped or no longer wanted (goalId from list_goals). It stops steering drafts and searches; its chats and people stay.',
  input: z.object({ goalId: z.string().describe('The goal to archive (from list_goals).') }),
  capabilities: ['goal_archive'],
  progress: 'Archiving the goal',
  async execute(input, ctx) {
    const g = await archiveGoal(ctx.user, input.goalId);
    return ok(
      'text',
      { goal: goalRef(g) },
      { archived: g.id },
      `Archived "${g.title}". Its chats and people stay.`,
      '/settings/goals',
    );
  },
  toModel,
});

// ---------- the tie score ----------

export const explainScoreTool = defineTool({
  name: 'explain_score',
  kind: 'read',
  description:
    'Call this when the student asks how close they are to someone, why a person scores what they do, or why someone counts as a strong or weak tie (personId from search_people). Returns the 0 to 100 score with its band (Faint, Light, Warm, Strong, Close) and the plain sentences behind it, built only from real history.',
  input: z.object({ personId: z.string().describe('The person (from search_people).') }),
  capabilities: ['score_explain'],
  progress: 'Reading how close you are',
  async execute(input, ctx) {
    const person = await requirePerson(ctx, input.personId);
    const r = await explainScore(ctx.user, person.id);
    if (!r.ok) throw new Error(r.message);
    const v = r.view;
    return list(
      `${person.displayName}: ${v.label}`,
      v.explanation.map((t) => ({ text: t })),
      {
        person: person.displayName,
        score: v.score,
        band: v.bandLabel,
        explanation: v.explanation,
        ratedByStudent: v.labelled ? CLOSENESS_LABELS[v.labelled] : undefined,
        modelScore: v.modelScore,
      },
      `${person.displayName} is ${v.label}${v.explanation[0] ? `. ${v.explanation[0]}` : ''}.`,
      `/people/${person.id}`,
    );
  },
  toModel,
});

export const rateClosenessTool = defineTool({
  name: 'rate_closeness',
  kind: 'write',
  description:
    'Call this when the student says how close they really are to someone, or that a closeness score is wrong ("Maya is a close friend", "I barely know Dan"). closeness is 1 (barely know them) to 5 (very close). Their rating is shown instead of the computed score until there is new contact, and it tunes the scores.',
  input: z.object({
    personId: z.string().describe('The person (from search_people).'),
    closeness: z
      .number()
      .int()
      .min(1)
      .max(5)
      .describe('1 barely know them, 2 a little, 3 friendly, 4 good friends, 5 very close.'),
  }),
  capabilities: ['score_rate'],
  progress: 'Saving your rating',
  async execute(input, ctx) {
    const person = await requirePerson(ctx, input.personId);
    const c = input.closeness as Closeness;
    const r = await rateCloseness(ctx.user, person.id, c);
    if (!r.ok) throw new Error(r.message);
    return ok(
      'text',
      { person: person.displayName, label: r.view.label },
      { person: person.displayName, closeness: c, shownAs: r.view.label },
      `Saved: ${person.displayName} is "${CLOSENESS_LABELS[c].toLowerCase()}", shown as ${r.view.label}.`,
      `/people/${person.id}`,
    );
  },
  toModel,
});

// ---------- research ----------

function dossierEnvelope(
  ctx: ToolContext,
  name: string,
  personId: string,
  d: Parameters<typeof dossierView>[0],
): ResultEnvelope {
  const v = dossierView(d);
  const link = (ns: number[]) =>
    ns
      .map((n) => v.sources.find((s) => s.n === n))
      .filter((s): s is { n: number; url: string } => !!s?.url)
      .map((s) => ({ label: `[${s.n}]`, url: s.url }));
  const items: Item[] = [
    ...(v.who ? [{ text: v.who, chip: 'Who' }] : []),
    ...(v.now ? [{ text: v.now.text, chip: 'Now', links: link(v.now.sources) }] : []),
    ...v.recently.map((c) => ({ text: c.text, sub: c.date, chip: 'Recently', links: link(c.sources) })),
    ...v.inCommon.map((c) => ({ text: c.text, chip: 'In common', links: link(c.sources) })),
    ...(v.history?.summary ? [{ text: v.history.summary, chip: 'History' }] : []),
    ...v.openers.map((c) => ({ text: c.text, chip: 'Opener', links: link(c.sources) })),
    ...v.careful.map((t) => ({ text: t, chip: 'Careful' })),
  ];
  const w = (t: string | undefined) => wrapped(ctx, 'dossier', t, 400);
  return list(
    `Research on ${name}`,
    items,
    {
      status: v.status,
      confidence: v.confidence,
      who: w(v.who),
      now: w(v.now?.text),
      recently: v.recently.map((c) => ({ text: w(c.text), date: c.date, sources: c.sources })),
      inCommon: v.inCommon.map((c) => ({ text: w(c.text), sources: c.sources })),
      openers: v.openers.map((c) => ({ text: w(c.text), sources: c.sources })),
      careful: v.careful.map((t) => w(t)),
      sources: v.sources.length,
    },
    `Research on ${name} is ${v.status === 'partial' ? 'in, though some sources could not be reached' : 'ready'}: ${v.openers.length ? plural(v.openers.length, 'opener') : 'no openers'}, ${plural(v.sources.length, 'source')}.`,
    `/people/${personId}`,
  );
}

function pendingEnvelope(name: string, personId: string, queued: boolean): ResultEnvelope {
  return ok(
    'text',
    { status: 'pending' },
    { status: 'pending' },
    `${queued ? 'Started researching' : 'Still researching'} ${name}. It takes about a minute; the card on their page fills in when it is done.`,
    `/people/${personId}`,
  );
}

function disambiguation(
  name: string,
  personId: string,
  d: Parameters<typeof dossierView>[0],
): ResultEnvelope {
  const v = dossierView(d);
  return ok(
    'text',
    { status: 'needs_disambiguation', href: `/people/${personId}?tab=facts` },
    {
      status: 'needs_disambiguation',
      candidates: v.candidates.map((c) => ({ index: c.index, who: c.label })),
    },
    `More than one ${name} matches. Pick which one on their About tab, under Deep research.`,
    `/people/${personId}?tab=facts`,
  );
}

/** Where research starts: the Deep research button on the person's About tab, never the chat. */
const aboutTab = (personId: string) => `/people/${personId}?tab=facts`;

/** The person's brief: the server's in account mode, this browser's otherwise. */
async function briefOf(
  ctx: ToolContext,
  personId: string,
): Promise<Parameters<typeof dossierView>[0] | null> {
  if (accountReady(ctx)) {
    const r = await getDossier(ctx.user, personId);
    if (!r.ok) throw new Error(r.message);
    return r.dossier ?? null;
  }
  return (await localDossier(personId)) ?? null;
}

export const showResearchTool = defineTool({
  name: 'show_research',
  kind: 'read',
  description:
    "Call this when the student asks to research someone, look them up, or find out what they are up to (personId from search_people). Orbit never starts research from the chat: research starts only when the student presses Deep research on the person's About tab. This returns the brief if one exists, otherwise says where the button is and links the About tab. Never claim research was started.",
  input: z.object({ personId: z.string().describe('The person (from search_people).') }),
  capabilities: ['research_person'],
  progress: 'Checking the research',
  async execute(input, ctx) {
    const person = await requirePerson(ctx, input.personId);
    const d = await briefOf(ctx, person.id);
    if (d && (d.status === 'ready' || d.status === 'partial'))
      return dossierEnvelope(ctx, person.displayName, person.id, d);
    if (d?.status === 'needs_disambiguation') return disambiguation(person.displayName, person.id, d);
    const why = person.doNotContact
      ? ` You marked ${person.firstName || 'them'} do-not-contact, so Orbit does not research them.`
      : '';
    return ok(
      'text',
      { research: 'about_tab', href: aboutTab(person.id) },
      { started: false, where: 'the Deep research button on their About tab', href: aboutTab(person.id) },
      `Research starts from the Deep research button on ${person.displayName}'s About tab, not from the chat. Open their About tab to run it.${why}`,
      aboutTab(person.id),
    );
  },
  toModel,
});

export const getDossierTool = defineTool({
  name: 'get_dossier',
  kind: 'read',
  description:
    'Call this when the student asks what Orbit found about someone it already researched, what to know before a call with them, or before drafting a first message to use their openers (personId from search_people). Returns the cited brief if there is one. If there is none, say research starts from the Deep research button on their About tab; never start it.',
  input: z.object({ personId: z.string().describe('The person (from search_people).') }),
  capabilities: ['research_read'],
  progress: 'Reading the research',
  async execute(input, ctx) {
    const person = await requirePerson(ctx, input.personId);
    const d = await briefOf(ctx, person.id);
    if (!d)
      return ok(
        'text',
        { dossier: null },
        { dossier: null, where: 'the Deep research button on their About tab' },
        `No research on ${person.displayName} yet. It starts from the Deep research button on their About tab.`,
        aboutTab(person.id),
      );
    if (d.status === 'pending') return pendingEnvelope(person.displayName, person.id, false);
    if (d.status === 'needs_disambiguation') return disambiguation(person.displayName, person.id, d);
    return dossierEnvelope(ctx, person.displayName, person.id, d);
  },
  toModel,
});

export const researchLeftTool = defineTool({
  name: 'research_left',
  kind: 'read',
  description:
    'Call this when the student asks how many research briefs they have left, or whether they can research people (deep research has its own monthly allowance, apart from the chat). Says the count; dollars live in Settings.',
  input: z.object({}),
  capabilities: ['research_allowance'],
  progress: 'Checking research',
  async execute(_input, ctx) {
    const mode = await researchMode(ctx.user);
    if (mode.kind === 'off')
      return ok(
        'text',
        { available: false },
        { available: false, reason: mode.reason },
        mode.reason === 'connect_linkedin'
          ? "Deep research needs your LinkedIn connected to Orbit. Connect it in Settings, then press Deep research on a person's About tab."
          : 'Deep research is not set up in this copy of Orbit.',
        '/settings/integrations',
      );
    if (mode.kind === 'server')
      return ok(
        'text',
        { available: true },
        { available: true, account: true },
        "Research runs on your Orbit account: press Research on a person's page.",
      );
    const a = await readAllowance(ctx.user, ctx.now);
    return ok(
      'text',
      { allowance: a },
      { left: a.left, limit: a.limit, month: a.month },
      `${allowanceLine(a)}. A brief starts when you press the research button on a person's About tab.`,
      '/settings/integrations',
    );
  },
  toModel,
});

// ---------- sourcing ----------

/** Who each search result is ("Maya Chen, Partner at Seed Fund"), so the Approve card for add_sourced names them. */
const sourcedNames = new Map<string, string>();
const rememberSourced = (id: string, line: string) => {
  if (sourcedNames.size > 500) sourcedNames.clear();
  sourcedNames.set(id, line);
};

/**
 * What the student is asked to approve: who joins their People at To contact (one thing: a saved person always has a
 * card there), and what follows.
 */
export function addSourcedIntent(recommendationIds: string[], next?: 'routes' | 'drafts'): string {
  const names = recommendationIds.map((id) => sourcedNames.get(id));
  const who = names.every(Boolean)
    ? joinNames(names as string[])
    : plural(recommendationIds.length, 'person', 'people');
  const then =
    next === 'routes'
      ? ' Then Orbit finds warm routes to each.'
      : next === 'drafts'
        ? ' Then Orbit drafts a message to each for you to review. Nothing is sent.'
        : '';
  return `Add ${who} to To contact.${then}`;
}

const joinNames = (xs: string[]) =>
  xs.length <= 2 ? xs.join(' and ') : `${xs.slice(0, -1).join('; ')} and ${xs[xs.length - 1]}`;

export const findPeopleTool = defineTool({
  name: 'find_people',
  kind: 'write',
  description:
    'Call this when the student asks to find or source new people beyond their network for a purpose: investors, customers, candidates, mentors, alumni, a co-founder, research collaborators, or professors at a school ("source professors for biomed research at Berkeley"). Give the purpose (professors and labs are collaboration), what they want, and the school or organization and topic when named: Orbit reads that place\'s faculty or team pages for names, titles, emails and what each person works on. With an Orbit account it also searches LinkedIn, Apollo and Semantic Scholar and ranks by fit, reach and likely reply; without one, LinkedIn from the student\'s own account when connected live. Everyone comes back warmest first in five tiers (1 already talked with, 2 one hop away, 3 shared background, 4 open to students, 5 cold but relevant), each email marked verified, on their page, the company pattern, or an unconfirmed guess. Finding people never adds them.',
  input: z.object({
    purpose: z.enum(KINDS).describe('What the people are for.'),
    query: z
      .string()
      .max(300)
      .optional()
      .describe(
        "Who, in the words of the student's own message. Never add a quality they did not state (stage, sector, level, place).",
      ),
    goalId: z.string().optional().describe('The goal this is for (from list_goals), if there is one.'),
    school: z
      .string()
      .max(120)
      .optional()
      .describe(
        'The school named in the ask ("UC Berkeley"), when there is one; its faculty pages are read.',
      ),
    organization: z
      .string()
      .max(120)
      .optional()
      .describe('The company or organization named in the ask ("Stripe"), when there is one.'),
    topic: z
      .string()
      .max(160)
      .optional()
      .describe('The field, topic or team ("biomedical research", "payments"), when the student names one.'),
  }),
  capabilities: ['source_find'],
  progress: 'Searching for people',
  async execute(input, ctx) {
    // plan 37: "people at Triumph" when the student knows people at two Triumphs asks which one first
    if (input.organization?.trim()) {
      const ref = await resolveCompanyRef(ctx.user.id, input.organization, ctx.conversationId);
      if (ref.kind === 'many')
        return clarifyResult(
          'company',
          ref.term,
          ref.options.map((o) => ({ id: o.id, label: o.label, sub: o.sub })),
        );
      if (ref.kind === 'one') input = { ...input, organization: ref.label };
    }
    if (!accountReady(ctx)) {
      // plan 36: the sample student finds made-up people, like the rest of the demo's connectors; its mock LinkedIn
      // pool holds engineers and PMs, so an ask for investors, professors or a field it lacks goes to the mock sourcing
      const mock = usesMockConnectors(ctx.user.id)
        ? await import('../../integrations/connectorsMock')
        : undefined;
      if (mock?.mockSourcingFits(input))
        return mockSourcing(
          ctx,
          mock.mockSourcedPeople(input, 10),
          input,
          await knownAt(ctx, input.organization),
        );
      if (await linkedInSearchReady(ctx.user)) {
        const env = await findOnLinkedIn(ctx, input.query, input.purpose);
        if ((env.data as Packed<unknown, { results?: unknown[] }>).forModel.results?.length) return env;
      }
      if (mock)
        return mockSourcing(
          ctx,
          mock.mockSourcedPeople(input, 10),
          input,
          await knownAt(ctx, input.organization),
        );
      return webRung(
        input,
        'This copy of Orbit has no people search of its own (that needs an Orbit account), so the next step is the web.',
      );
    }
    // The same search Discover's Find people runs (engine/peopleSearch): the sentence read into filters and
    // criteria, the student's own network and people outside it in one list, people only (a fund is not a person),
    // each with a path, a match and an answer per criterion. The card is the same table.
    const restated = sourcingAsk(input);
    // The model restates the ask, and adds what it knows of the student ("early-stage", "biotech") that they never
    // asked for. The criteria are the student's own: read from the message they typed whenever that message says who
    // they want. A message that only points back ("yes, find them") leaves the restated ask to stand.
    // with a picture, who they want may be in it: the restated ask, which has read it, stands
    const own = ctx.said && !ctx.pictures && ctx.caller === 'llm' ? ctx.said.slice(0, 300) : undefined;
    const [read, mine] = await Promise.all([
      interpretAsk(restated),
      own ? interpretAsk(own) : Promise.resolve(undefined),
    ]);
    const { ask, form: base, named } = statedAsk(read.form, mine?.form, own, restated, input);
    const form = withContact(withNamed(base, named), mine?.form.filters.contact);
    const res = await runPeopleSearch(ctx.user, form, {
      signal: ctx.signal,
      purpose: input.purpose,
      goalId: input.goalId,
    });
    // plan 36: an account search that finds nobody goes on to the web, never ends empty
    if (!res.rows.length)
      return webRung(input, 'The people search found no one for that, so the next step is the web.');
    return peopleTable(ctx, input.purpose, ask, res);
  },
  toModel,
});

const hasWord = (list: string[], word: string) =>
  list.some((x) => x.trim().toLowerCase() === word.trim().toLowerCase());

/** The sentence the search reads: the student's words, with what the model pulled out of them when they are short. */
export function sourcingAsk(input: FindInput): string {
  const q = (input.query ?? '').replace(/\s+/g, ' ').trim();
  const extra = [input.topic, input.organization, input.school]
    .map((x) => x?.trim())
    .filter((x): x is string => !!x && !q.toLowerCase().includes(x.toLowerCase()));
  return [q || GOAL_KIND_LABELS[input.purpose].toLowerCase(), ...extra].join(' ').trim();
}

/**
 * Whose words decide: the student's own message when it says who they want (its criteria, and only the school,
 * company and topic it names), else the ask as the model restated it.
 */
export function statedAsk(
  read: SearchForm,
  mine: SearchForm | undefined,
  own: string | undefined,
  restated: string,
  input: FindInput,
): { ask: string; form: SearchForm; named: FindInput } {
  // "only the ones I haven't talked to" changes the filter, not who: the ask as restated still says who
  if (!own || !mine || formIsEmpty({ ...mine, filters: { ...mine.filters, contact: undefined } }))
    return { ask: restated, form: read, named: input };
  return { ask: own, form: { ...read, ask: own, criteria: mine.criteria }, named: onlySaid(input, own) };
}

/** The school, company and topic the model named, kept only where the student's own message names them too. */
export function onlySaid(input: FindInput, said: string): FindInput {
  const has = (x?: string) => !!x?.trim() && said.toLowerCase().includes(x.trim().toLowerCase());
  return {
    ...input,
    school: has(input.school) ? input.school : undefined,
    organization: has(input.organization) ? input.organization : undefined,
    topic: has(input.topic) ? input.topic : undefined,
  };
}

/** The school, company and topic the chat named go in as filters, unless the sentence already put them there. */
export function withNamed(form: SearchForm, input: FindInput): SearchForm {
  const f = form.filters;
  const school = input.school?.trim();
  const org = input.organization?.trim();
  const topic = input.topic?.trim();
  return {
    ...form,
    filters: {
      ...f,
      reach: 'everyone',
      schools: school && !hasWord(f.schools, school) ? [...f.schools, school] : f.schools,
      companies:
        org && !hasWord(f.companies, org) && !hasWord(f.currentCompanies, org)
          ? [...f.companies, org]
          : f.companies,
      keywords: topic && !hasWord(f.keywords, topic) ? [...f.keywords, topic] : f.keywords,
    },
  };
}

/** What the student has had with them, as a filter: said as the tool's own field, or in the student's own words. */
export function withContact(form: SearchForm, contact: ContactFilter | undefined): SearchForm {
  if (!contact) return form;
  const { contactGroup, ...f } = form.filters;
  return { ...form, filters: { ...f, contact, ...(contactGroup ? { contactGroup } : {}) } };
}

/** The rows the card keeps: enough for the table, not every row the search could list. */
export const TABLE_ROWS = 40;

/** A people search as the table card, and as lines the model can answer from. */
function peopleTable(
  ctx: ToolContext,
  purpose: GoalKind,
  ask: string,
  res: PeopleSearchResult,
): ResultEnvelope {
  const rows = res.rows.slice(0, TABLE_ROWS);
  const line = (r: (typeof rows)[number]) =>
    [r.name, [r.title, r.company].filter(Boolean).join(' at ')].filter(Boolean).join(', ');
  // who they say they are: the line under their name, and what the model names them by
  const tagline = (r: (typeof rows)[number]) =>
    taglineOf({ headline: r.headline, title: r.title, company: r.company });
  for (const r of rows) if (r.recommendationId) rememberSourced(r.recommendationId, line(r));
  const top = rows.slice(0, 10);
  const mine = rows.filter((r) => r.personId).length;
  const fresh = rows.length - mine;
  const said = [
    `Found ${plural(rows.length, 'person', 'people')}`,
    mine && fresh ? `: ${mine} you know and ${fresh} new` : '',
    fresh ? '. None of the new ones are in your People until you add them' : '',
    '.',
  ].join('');
  return ok(
    'list',
    {
      title: `People for ${GOAL_KIND_LABELS[purpose].toLowerCase()}`,
      // the rows as the older card reads them, for anything that still lists them
      items: top.map((r) => ({
        id: r.recommendationId,
        known: r.personId,
        text: line(r),
        sub: [r.path?.label, r.evidence].filter(Boolean).join('. '),
        href: r.personId ? `/people/${r.personId}` : r.url,
        person: {
          name: r.name,
          role: tagline(r),
          email: r.email,
          emailConfidence: r.email ? (r.emailConfidence ?? 'page') : undefined,
          why: r.evidence,
          linkedinUrl: r.linkedinUrl,
          url: r.url,
          photo: r.photoUrl,
        },
      })),
      table: { query: ask, result: { ...res, rows, setId: undefined } },
    },
    {
      results: top.map((r) => ({
        ...(r.personId ? { knownPersonId: r.personId } : { recommendationId: r.recommendationId }),
        who: wrapped(ctx, 'sourced', [r.name, tagline(r)].filter(Boolean).join(', '), 200),
        location: r.location,
        match: r.match,
        ...(r.contact ? { contactWithStudent: r.contact } : {}),
        path: r.path ? wrapped(ctx, 'sourced', r.path.note ?? r.path.label, 160) : undefined,
        introVia:
          r.path?.kind === 'intro' && r.path.personId
            ? { personId: r.path.personId, name: r.path.label }
            : undefined,
        criteria: r.checks.map((c, i) => ({ asked: res.form.criteria[i]?.text, answer: c.answer })),
        email: r.email ? wrapped(ctx, 'sourced', r.email, 120) : undefined,
        emailConfidence: r.email ? (r.emailConfidence ?? 'page') : undefined,
      })),
      more: Math.max(0, res.rows.length - top.length),
      notes: res.notes.slice(0, 3),
      howToAnswer:
        'The student sees these people in a table with the path to each, how well they match and an answer for each criterion, so do not list them again. Someone with a knownPersonId is someone the student knows; everyone else is new to them: say how many of each in one clause, then name the top two or three, each with what their line in who says they do. Never repeat for each person what all of them share (the school, company, place or kind of work the student asked for). A criterion answered "likely" or "unknown" is not confirmed: never state it as fact.',
    },
    `${said}${res.outsideMessage ? ` ${res.outsideMessage}` : ''}`,
    '/discover?tab=find',
  );
}

export type FindInput = {
  purpose: GoalKind;
  query?: string;
  goalId?: string;
  school?: string;
  organization?: string;
  topic?: string;
};

/** Sourced candidates as the found-people card and the model read them, warmest tier first. */
function sourcedList(
  ctx: ToolContext,
  purpose: GoalKind,
  results: SourcedCandidate[],
  quiet: string,
  note = '',
) {
  const top = results.slice(0, 10);
  for (const c of top) rememberSourced(c.id, candidateLine(c));
  return list(
    `People for ${GOAL_KIND_LABELS[purpose].toLowerCase()}`,
    top.map((c) => ({
      id: c.id,
      known: c.knownPersonId,
      text: candidateLine(c),
      chip: tierChip(c),
      // the tier's reason first, then what the page said they work on, then the email and how sure it is
      sub: [c.why ?? c.reasons[0], ...(c.evidence ?? []).slice(0, 1), emailNote(c)]
        .filter(Boolean)
        .join('. '),
      href: c.knownPersonId ? `/people/${c.knownPersonId}` : c.url,
      person: {
        name: c.name,
        role: taglineOf({ headline: c.headline, title: c.title, company: c.org }),
        email: c.email,
        emailConfidence: c.email ? (c.emailConfidence ?? 'page') : undefined,
        why: c.why ?? c.evidence?.[0] ?? c.reasons[0],
        tier: c.tier,
        linkedinUrl: c.linkedinUrl,
        url: c.url,
      },
    })),
    {
      results: top.map((c) => ({
        recommendationId: c.id,
        who: wrapped(ctx, 'sourced', candidateLine(c), 200),
        headline: wrapped(ctx, 'sourced', c.headline, 160),
        location: c.location,
        tier: c.tier,
        why: c.why ? wrapped(ctx, 'sourced', c.why, 200) : undefined,
        introVia: c.bridge ? { personId: c.bridge.personId, name: c.bridge.name } : undefined,
        email: c.email ? wrapped(ctx, 'sourced', c.email, 120) : undefined,
        emailConfidence: c.email ? (c.emailConfidence ?? 'page') : undefined,
        context: (c.evidence ?? []).slice(0, 2).map((t) => wrapped(ctx, 'sourced', t, 200)),
        reasons: c.reasons.slice(0, 2).map((t) => wrapped(ctx, 'sourced', t, 160)),
        knownPersonId: c.knownPersonId,
        rank: Math.round(c.rank * 100) / 100,
      })),
      more: Math.max(0, results.length - top.length),
      howToAnswer:
        'Someone with a knownPersonId is someone the student knows; everyone else is new to them: say so in one clause, then name the top two or three with their firm and what sets each apart. Never repeat for each person a reason all of them share (the school, company, place or kind of work the student asked for).',
    },
    `${foundLine(results)}.${note ? ` ${note}` : ''}${quiet ? ` ${quiet}` : ''}`,
    '/discover?tab=find',
  );
}

/** "Found 10 people. None are in your People until you pick them", or with some the student knows: "4 you know, 6 new". */
function foundLine(results: SourcedCandidate[]): string {
  if (!results.length) return 'No one matched yet';
  const known = results.filter((c) => c.knownPersonId).length;
  if (!known)
    return `Found ${plural(results.length, 'person', 'people')}. None are in your People until you pick them`;
  const fresh = results.length - known;
  return fresh
    ? `${known} you know, then ${fresh} new`
    : `${plural(known, 'person', 'people')} you already know`;
}

/** The people the student already knows at the company the ask names, closest first: they lead the list. */
async function knownAt(ctx: ToolContext, organization?: string): Promise<SourcedCandidate[]> {
  const org = organization?.trim();
  if (!org) return [];
  const reach = await reachCompany(ctx.user.id, org, ctx.now).catch(() => undefined);
  return (reach?.direct ?? []).slice(0, 5).map(({ person: p, strength }) => ({
    id: `known-${p.id}`,
    name: p.displayName,
    title: p.currentTitle ?? undefined,
    org: p.currentOrganizationRaw ?? reach?.org?.name ?? org,
    tier: 1 as const,
    why: 'You know them',
    source: 'web' as const,
    rank: 1 + strength,
    fit: 1,
    reach: 1,
    responsiveness: 0.5,
    reasons: ['You know them'],
    knownPersonId: p.id,
  }));
}

/** find_people on the sample student (plan 36): made-up candidates shaped like the server's, addable like LinkedIn finds. */
function mockSourcing(
  ctx: ToolContext,
  found: MockSourced[],
  input: FindInput,
  known: SourcedCandidate[] = [],
): ResultEnvelope {
  const results: SourcedCandidate[] = found.map((m, i) => ({
    id: rememberFound(m.found),
    name: m.found.name,
    title: m.title,
    org: m.org,
    location: m.location,
    tier: m.tier,
    why: m.why,
    evidence: m.evidence,
    source: 'unipile',
    rank: 1 - i / 20,
    fit: 0.8,
    reach: m.tier === 4 ? 0.5 : 0.3,
    responsiveness: 0.5,
    reasons: [m.why],
  }));
  return sourcedList(
    ctx,
    input.purpose,
    [...known, ...results],
    '',
    known.length
      ? 'The new ones are sample people, made up like the rest of the demo, and are not in your People until you pick them.'
      : 'They are new people you do not know yet: sample people, made up like the rest of the demo.',
  );
}

/**
 * The last rung (plan 36): no people search ran or it found nobody, so the model searches the web and lists named
 * people and firms as rows, never a refusal.
 */
function webRung(input: FindInput, summary: string): ResultEnvelope {
  const what = [input.query, input.topic, input.organization, input.school].filter(Boolean).join(', ');
  return ok(
    'text',
    { available: false, next: 'web' },
    {
      found: 0,
      nextStep: `In this same turn, use web_search for ${what || 'the people asked for'} (for a named person: how others have reached them, and who works with them). Then list up to ten named people or firms from the results, one per line, each with their role, firm and the source in words, labelled as found on the web and not people the student knows. Never refuse, and never name anyone the search did not return.`,
    },
    summary,
  );
}

/** find_people without an account: the student's own LinkedIn, beyond their connections. */
async function findOnLinkedIn(
  ctx: ToolContext,
  query: string | undefined,
  purpose: GoalKind,
): Promise<ResultEnvelope> {
  const r = await searchLinkedInLive(ctx.user, query || GOAL_KIND_LABELS[purpose]);
  if (!r.ok) throw new Error(r.message);
  const top = r.people.slice(0, 10);
  for (const p of top) rememberSourced(p.id, [p.name, p.headline].filter(Boolean).join(', '));
  const degree = (d?: number) => (d === 2 ? '2nd' : d === 3 ? '3rd' : undefined);
  return list(
    `On LinkedIn: ${GOAL_KIND_LABELS[purpose].toLowerCase()}`,
    top.map((p) => ({
      id: p.id,
      known: p.knownPersonId,
      text: p.name,
      chip: p.knownPersonId ? 'You know them' : degree(p.distance),
      sub: [p.headline, p.location].filter(Boolean).join(' · '),
      href: p.knownPersonId ? `/people/${p.knownPersonId}` : undefined,
      links: p.profileUrl ? [{ label: 'LinkedIn', url: p.profileUrl }] : undefined,
      avatar: { name: p.name, src: p.pictureUrl },
      person: {
        name: p.name,
        role: p.headline,
        why: p.location,
        linkedinUrl: p.profileUrl,
        photo: p.pictureUrl,
      },
    })),
    {
      results: top.map((p) => ({
        recommendationId: p.id,
        who: wrapped(ctx, 'sourced', [p.name, p.headline].filter(Boolean).join(', '), 200),
        location: p.location,
        degree: p.distance,
        knownPersonId: p.knownPersonId,
      })),
      source: 'linkedin',
    },
    top.length
      ? `Found ${plural(top.length, 'person', 'people')} on LinkedIn outside your connections. None are in your People until you pick them.`
      : 'LinkedIn found no one for that. Try other words: a role, a company or a school.',
  );
}

export const addSourcedTool = defineTool({
  name: 'add_sourced',
  kind: 'risky',
  runsOnStudentWords: true,
  description:
    'Call this only when the student\'s own latest message asks to add or save people from find_people ("add Dana", "add the first two", "save them", "add Dana to my pipeline"; pass their recommendationIds): each joins their People with a card at To contact on the pipeline (saving someone, adding them to People and adding them to the pipeline are one thing), and nothing is sent to them (no message, no LinkedIn connection request). Never call it on your own after a search, a second-degree or mutuals look, research, routes or a draft: end with one short question instead ("Want me to add them?") and wait. The student approves the add before it happens. With next: "routes" it goes straight on to warm routes to each of them in one card; with next: "drafts" it drafts a message to each. Someone added this way is not someone the student knows: say "Added to To contact", never that they were contacted or connected with.',
  input: z.object({
    recommendationIds: z
      .array(z.string().min(1))
      .min(1)
      .max(20)
      .describe('The recommendationIds from find_people the student chose.'),
    next: z
      .enum(['routes', 'drafts'])
      .optional()
      .describe(
        'What to do right after adding them: "routes" finds warm routes to each, "drafts" drafts a message to each.',
      ),
  }),
  capabilities: ['source_add', 'source_add_then'],
  progress: 'Adding them',
  async summarizeIntent(input) {
    return { text: addSourcedIntent(input.recommendationIds, input.next) };
  },
  async execute(input, ctx) {
    // a saved person is in People with a card at To contact: one add, never two
    const title = 'Added to To contact';
    const fromLinkedIn = input.recommendationIds.every((id) => id.startsWith(LINKEDIN_FOUND_PREFIX));
    if (fromLinkedIn) {
      const r = await addLinkedInFound(ctx.user, input.recommendationIds, ctx.now);
      if (!r.ok) throw new Error(r.message);
      if (input.next) return andThen(ctx, input.next, r.people);
      return list(
        title,
        await savedRows(r.people),
        { added: r.people.map((p) => ({ personId: p.id, name: p.displayName, chatId: p.chatId })) },
        `Added ${r.people.map((p) => p.displayName).join(', ')} to To contact, ready to write to on LinkedIn.`,
        r.people.length === 1 ? `/people/${r.people[0]!.id}` : '/people',
      );
    }
    if (!accountReady(ctx)) return needsAccount('Adding people from a search');
    const r = await addSourced(ctx.user, input.recommendationIds);
    if (!r.ok) throw new Error(r.message);
    if (input.next) return andThen(ctx, input.next, r.people);
    return list(
      title,
      await savedRows(r.people),
      { added: r.people.map((p) => ({ personId: p.id, name: p.displayName, chatId: p.chatId })) },
      `Added ${r.people.map((p) => p.displayName).join(', ')} to To contact. Nothing was sent to them. Deep research starts only when you press it on their page.`,
      r.people.length === 1 ? `/people/${r.people[0]!.id}` : '/people',
    );
  },
  toModel,
});

/**
 * The step after adding people from a search, in the same turn: warm routes to each of them in one card, or a draft
 * to each. The card says who was added first, so the add is never silent.
 */
async function andThen(
  ctx: ToolContext,
  next: 'routes' | 'drafts',
  people: { id: string; displayName: string }[],
): Promise<ResultEnvelope> {
  const ids = people.map((p) => p.id);
  const added = `Added ${people.map((p) => p.displayName).join(', ')} to To contact.`;
  const env =
    next === 'routes' ? await routesToMany(ctx, ids) : await createDrafts.execute({ personIds: ids }, ctx);
  return { ...env, summary: `${added} ${env.summary}` };
}

// ---------- introductions ----------

/** The message an ask through a friend's route sends, shown whole in the approval and sent word for word. */
const routeAsk = (r: FriendRoute) =>
  askText(r.friend.first, {
    personId: r.target.sharedPersonId ?? r.target.nodeId,
    displayName: r.target.name,
    company: null,
  });

export const askForIntroTool = defineTool({
  name: 'ask_for_intro',
  kind: 'risky',
  description:
    "Call this when the student wants to ask someone on a route for an introduction (pathId from find_routes, which lists each route's id). Orbit drafts the request to the first person on the route and a short note about the student they can forward unchanged. A route through a friend on Orbit (viaFriend) is asked of the friend instead, with a short message shown in full before it goes; to send the student's own words use ask_friend_for_intro. A route through anyone else only drafts: nothing is sent. Needs the student's approval and an Orbit account.",
  input: z.object({
    pathId: z.string().describe('The route to use (an id from find_routes).'),
    targetPersonId: z
      .string()
      .optional()
      .describe('The person the route leads to, so the route can be found again.'),
  }),
  capabilities: ['intro_ask'],
  progress: 'Drafting the intro request',
  async summarizeIntent(input, ctx) {
    const blocked = accountBlock(ctx);
    const c = cachedPath(input.pathId);
    const introducer = c?.path.names?.[c.path.firstHopId];
    const target = c ? c.path.names?.[c.targetPersonId ?? c.path.nodes.at(-1)!] : undefined;
    // plan 29 §A5: a route through a friend on Orbit is asked of the friend, with the student's own note
    const friend = c ? friendRouteOf(c.path) : undefined;
    if (friend) {
      return {
        text: `Ask ${friend.friend.first}, your friend on Orbit, to introduce you to ${friend.target.name}, with this message, sent exactly as written: "${routeAsk(friend)}". It goes to ${friend.friend.first} in Orbit, and as your LinkedIn message if you two are connected there; never to ${friend.target.first}, who gets nothing until ${friend.friend.first} introduces you.`,
        blockedReason: blocked,
      };
    }
    return {
      text: `Draft a message asking ${introducer ?? 'the first person on that route'} to introduce you to ${target ?? 'them'}, with a short note they can forward. Nothing is sent; the drafts wait in Drafts.`,
      blockedReason: blocked,
    };
  },
  async execute(input, ctx) {
    if (!accountReady(ctx)) return needsAccount('Asking for an introduction');
    const cached = cachedPath(input.pathId);
    const friend = cached ? friendRouteOf(cached.path) : undefined;
    if (friend) {
      const a = await askFriendForIntro(
        ctx.user,
        friend.friend.userId,
        friend.target.sharedPersonId ?? '',
        routeAsk(friend),
        // the approval said it goes to the friend on LinkedIn when the two are connected there
        { linkedin: true },
      );
      if (!a.ok) throw new Error(a.message);
      return ok(
        'text',
        { ask: a.value },
        {
          askId: a.value.id,
          friend: a.value.friendName,
          target: a.value.targetName,
          sentToFriend: a.value.sent ? 'linkedin' : 'orbit_only',
          sentToTarget: false,
          status: 'asked',
        },
        askSaid(a.value, a.notSent),
        '/friends',
      );
    }
    const r = await askForIntro(ctx.user, input.pathId, input.targetPersonId);
    if (!r.ok) throw new Error(r.message);
    return ok(
      'text',
      r,
      { introRequestId: r.introRequestId, draftIds: r.draftIds, sent: false },
      r.draftIds.length > 1
        ? `Drafted the intro request to ${r.introducer} about ${r.target}, and a note they can forward once they say yes. Nothing was sent; read them in Drafts.`
        : `Drafted the intro request to ${r.introducer} about ${r.target}, with the note they can forward in it. Nothing was sent; read it in Drafts.`,
      r.draftIds[0] ? `/inbox?draft=${r.draftIds[0]}` : '/inbox',
    );
  },
  toModel,
});

// ---------- replies ----------

export const listRepliesTool = defineTool({
  name: 'list_replies',
  kind: 'read',
  description:
    'Call this when the student asks who replied to their outreach, what people said back, or which replies need an answer. Lists replies in conversations the student started, from the last 30 days, one row a person, newest first, each with what it means (interested, picking a time, a question, a referral, not now, declined and so on). For the whole inbox (any email or LinkedIn message, "list my recent emails") use list_inbox instead. Needs an Orbit account.',
  input: z.object({
    replyClass: z.enum(REPLY_KINDS).optional().describe('Only replies of this kind.'),
  }),
  capabilities: ['replies_list'],
  progress: 'Reading your replies',
  async execute(input, ctx) {
    if (!accountReady(ctx)) return needsAccount('Reading replies');
    const r = await listReplies(ctx.user);
    if (!r.ok) throw new Error(r.message);
    return repliesEnvelope(
      ctx,
      input.replyClass ? r.replies.filter((x) => x.replyClass === input.replyClass) : r.replies,
    );
  },
  toModel,
});

export const draftReplyTool = defineTool({
  name: 'draft_reply',
  kind: 'write',
  description:
    'Call this when the student asks to answer a reply (messageId from list_replies). Orbit drafts the answer in their voice from the whole thread; when they want to talk it offers free times from their calendar. If a fact is missing the draft asks for it, and it cannot be approved until the student answers. It only drafts. Needs an Orbit account.',
  input: z.object({ messageId: z.string().describe('The reply to answer (from list_replies).') }),
  capabilities: ['replies_draft'],
  progress: 'Drafting a reply',
  async execute(input, ctx) {
    if (!accountReady(ctx)) return needsAccount('Drafting replies');
    // the class table (plan 29 §B2.3): a question waits for the student's answer, a closed thread gets no reply
    const known = await listReplies(ctx.user);
    const item = known.ok ? known.replies.find((x) => x.messageId === input.messageId) : undefined;
    if (item && (item.replyClass === 'decline' || item.replyClass === 'unsubscribe'))
      return ok(
        'text',
        { closed: true },
        { closed: true, replyClass: item.replyClass },
        `${item.personName} ${item.replyClass === 'unsubscribe' ? 'asked to stop' : 'declined'}: the thread is closed and Orbit will not write to them again, so there is nothing to draft.`,
        '/inbox',
      );
    const r = await draftReply(ctx.user, input.messageId);
    if (!r.ok) throw new Error(r.message);
    const d = r.draft;
    const open = blockingQuestions(d);
    return ok(
      'text',
      { textToPaste: d.body },
      {
        draftId: d.id,
        channel: d.channel,
        body: wrapped(ctx, 'draft', d.body, 1500),
        needsInput: open,
        status: d.status,
        sent: false,
      },
      open.length
        ? `Drafted a reply, but it needs one answer from you first: ${open[0]}`
        : `Drafted a reply${d.channel === 'linkedin' ? ' for LinkedIn' : ''}. Nothing is sent until you approve it in Drafts, Replies.`,
      '/inbox',
    );
  },
  toModel,
});

export const bookCallTool = defineTool({
  name: 'book_call',
  kind: 'risky',
  description:
    "Call this when the student has agreed a time with someone and wants it on their Google Calendar with an invite sent to the other person (with the call link the student picked: Google Meet, Zoom or none). Give personId (from search_people) and the start time; with an Orbit account, a reply's draftId works too. Orbit creates the calendar event and Google emails the invite. The first time, Google asks the student for calendar access. Needs the student's approval.",
  input: z.object({
    personId: z.string().optional().describe('Who the call is with (from search_people).'),
    draftId: z.string().optional().describe('With an Orbit account: the reply draft the time belongs to.'),
    slotStart: z.string().describe('The start time as an ISO date-time.'),
    minutes: z.number().int().min(10).max(120).optional().describe('How long, in minutes (default 30).'),
    label: z
      .string()
      .max(80)
      .optional()
      .describe('The time as the student reads it ("Tue Oct 21, 10:00 ET").'),
  }),
  capabilities: ['calendar_book'],
  progress: 'Booking the call',
  async summarizeIntent(input, ctx) {
    const when =
      input.label ??
      new Date(input.slotStart).toLocaleString('en-US', { timeZone: ctx.user.timezone || undefined });
    const person = input.personId ? await db.people.get(input.personId) : undefined;
    const minutes = input.minutes ?? 30;
    return {
      text: `Put a ${minutes} minute call${person ? ` with ${person.displayName}` : ''} on your calendar for ${when} and send the invite.`,
      blockedReason: Number.isNaN(Date.parse(input.slotStart))
        ? 'That time is not a date.'
        : accountReady(ctx)
          ? undefined
          : !person
            ? 'Say who the call is with.'
            : !person.primaryEmail
              ? `Orbit has no email address for ${person.firstName}, so Google cannot send them an invite.`
              : !calendarInvitesAvailable(ctx.user)
                ? 'Calendar invites need Google sign-in, which this copy of Orbit does not have.'
                : undefined,
    };
  },
  async execute(input, ctx) {
    if (accountReady(ctx) && input.draftId) {
      const r = await bookCall(ctx.user, input.draftId, input.slotStart);
      if (!r.ok) throw new Error(r.message);
      if (r.consentUrl)
        return ok(
          'text',
          { consentUrl: r.consentUrl },
          { booked: false, needsCalendarPermission: true },
          'Google needs one more permission to add events to your calendar. Open Settings, Account to give it, then ask again.',
          '/settings/account',
        );
      return ok(
        'text',
        { eventId: r.eventId },
        { booked: true, eventId: r.eventId },
        `Booked ${input.label ?? 'the call'} and sent the invite.`,
        '/inbox',
      );
    }
    // this browser: the chat's time is saved, then Google adds the event and emails the invite
    const person = await requirePerson(ctx, input.personId ?? '');
    let chat = await db.chats
      .where('personId')
      .equals(person.id)
      .filter((c) => !['declined', 'archived'].includes(c.stage))
      .first();
    if (!chat) {
      const now = new Date().toISOString();
      chat = {
        id: newId('c'),
        userId: ctx.user.id,
        personId: person.id,
        organizationId: person.currentOrganizationId,
        stage: 'scheduling',
        stageEnteredAt: now,
        source: 'manual',
        goalTags: [],
        bumpCount: 0,
        priority: 2,
        createdAt: now,
        updatedAt: now,
      };
      await db.chats.add(chat);
    }
    const r = await sendCalendarInvite(ctx.user, chat, {
      at: new Date(input.slotStart),
      minutes: input.minutes ?? 30,
    });
    if (!r.ok) throw new Error(r.message);
    return ok(
      'text',
      { eventId: r.event.id, meetUrl: r.meetUrl },
      { booked: true, eventId: r.event.id, meetUrl: r.meetUrl, demo: r.demo },
      `Booked ${input.label ?? 'the call'} with ${person.firstName}: it is on your calendar and Google sent the invite${r.meetUrl ? ` with a ${callLinkName(r.meetUrl)}` : ''}.${r.linkNote ? ` ${r.linkNote}` : ''}`,
      `/people/${person.id}`,
    );
  },
  toModel,
});

// ---------- pause, due ----------

export const pauseOutreachTool = defineTool({
  name: 'pause_outreach',
  kind: 'write',
  description:
    'Call this when the student asks to pause outreach, go quiet for a while (exams, vacation), or to resume. Until the date Orbit drafts nothing for them. With no date they gave ("until I say", "for now"), set untilResumed instead of picking one. Leave both out to resume now. Needs an Orbit account.',
  input: z.object({
    until: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe('The last day of the pause as YYYY-MM-DD, only a day the student said; leave out to resume.'),
    untilResumed: z.boolean().optional().describe('Pause with no end date, until the student says resume.'),
  }),
  capabilities: ['outreach_pause'],
  progress: 'Pausing outreach',
  async execute(input, ctx) {
    if (!accountReady(ctx)) return needsAccount('Pausing outreach');
    const r = await pauseOutreach(
      ctx.user,
      input.until ?? (input.untilResumed ? OPEN_PAUSE_UNTIL.slice(0, 10) : null),
    );
    if (!r.ok) throw new Error(r.message);
    // a pause with no end the student chose is said as theirs to lift, never as its record date
    const open = openEndedPause(r.until, ctx.now);
    const shown = open ? 'you say resume' : r.until;
    return ok(
      'settings',
      { changes: [{ label: 'Outreach paused until', to: shown ?? 'resumed' }] },
      { quietUntil: open ? 'until the student says resume' : r.until },
      r.until
        ? `Outreach is paused until ${shown}. Orbit drafts nothing until then.`
        : 'Outreach is back on.',
      '/inbox',
    );
  },
  toModel,
});

const DUE_LABELS: Record<string, string> = {
  bump: 'Follow-up',
  went_quiet: 'Went quiet',
  thank_you: 'Thank-you',
  stage_timer: 'Closing out',
  nurture: 'Keep in touch',
  send_due: 'Approved to send',
};

export const listDueTool = defineTool({
  name: 'list_due',
  kind: 'read',
  description:
    'Call this when the student asks what is coming up, which follow-ups are due, who to check in with, or what Orbit plans to send. Lists the follow-ups, thank-yous, check-ins and approved sends that are due, each with its reason. Needs an Orbit account; without one, get_today_brief covers it.',
  input: z.object({}),
  capabilities: ['cadence_due'],
  progress: 'Checking what is due',
  async execute(_input, ctx) {
    if (!accountReady(ctx)) return needsAccount('The follow-up schedule');
    const r = await callApi('/cadence/due', {});
    if (!r.ok) throw new Error(r.message);
    const items = r.value.items.slice(0, 15);
    const names = new Map(
      (await db.people.bulkGet(items.map((i) => i.personId).filter((x): x is string => !!x)))
        .filter((p) => !!p)
        .map((p) => [p!.id, p!.displayName]),
    );
    return list(
      'Due',
      items.map((i) => ({
        text: i.personId ? (names.get(i.personId) ?? 'Someone') : (DUE_LABELS[i.kind] ?? 'Due'),
        chip: DUE_LABELS[i.kind] ?? 'Due',
        sub: clip(i.reason, 140),
        href: i.draftId ? `/inbox?draft=${i.draftId}` : i.personId ? `/people/${i.personId}` : undefined,
      })),
      {
        items: items.map((i) => ({
          kind: i.kind,
          personId: i.personId,
          person: i.personId ? names.get(i.personId) : undefined,
          draftId: i.draftId,
          reason: wrapped(ctx, 'due', i.reason, 200),
          due: i.dueAt.slice(0, 10),
        })),
      },
      items.length ? `${plural(items.length, 'thing')} due.` : 'Nothing is due right now.',
      '/inbox',
    );
  },
  toModel,
});

// ---------- memory ----------

/** What is left of "remember that ..." when nothing follows the "that": there is nothing to keep. */
const EMPTY_MEMORY = /^(?:that|this|it|something|stuff|things?|please|pls|ok|okay)\s*[.!?]*$/i;

export const rememberTool = defineTool({
  name: 'remember',
  kind: 'write',
  description:
    'Call this when the student states a durable preference, constraint, goal detail or outcome worth keeping for later chats ("I prefer morning calls", "our traction is 40 paying clinics", "Maya offered to refer me in March"), or asks you to remember something. Write it in third person about the student, at most 200 characters. Never save health, religion, politics, sexuality, family or other sensitive details unless the student explicitly asked you to remember that. Kept on their Orbit account when signed in, else in this browser.',
  input: z.object({
    text: z.string().min(1).max(300).describe('What to remember, in third person ("Prefers morning calls").'),
    kind: z.enum(MEM_KINDS).describe('preference, constraint, goal_detail, outcome, person_fact or note.'),
    personId: z.string().optional().describe('The person it is about, if any (from search_people).'),
  }),
  capabilities: ['memory_remember'],
  progress: 'Saving to memory',
  async execute(input, ctx) {
    if (input.personId) await requirePerson(ctx, input.personId);
    // "remember that" with nothing after it saves nothing; "remember that I hate Monday meetings" keeps what follows
    if (EMPTY_MEMORY.test(input.text.trim()))
      return ok(
        'text',
        { saved: false },
        { saved: false },
        'What should I remember? Say it like: remember that I prefer morning calls.',
      );
    const r = await remember(ctx.user, { ...input, text: withoutLeadingThat(input.text) });
    if (!r.ok) throw new Error(r.message);
    return ok(
      'text',
      { memory: r.memory },
      { memoryId: r.memory.id, deduped: r.deduped },
      r.deduped ? 'Already in memory; refreshed it.' : 'Saved to memory.',
    );
  },
  toModel,
});

/** The facts and notes saved on a person's page: the person asked about by id, or named in the question. */
async function aboutPerson(
  ctx: ToolContext,
  input: { query: string; personId?: string },
): Promise<{
  person?: Person;
  facts: { id: string; type: string; text: string }[];
  notes: { when?: string; text: string }[];
}> {
  let person = input.personId ? await db.people.get(input.personId) : undefined;
  if (!person) {
    const q = ` ${input.query.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ')} `;
    const hits = (await allPeople(ctx.user.id)).filter(
      (p) =>
        p.isHuman &&
        !p.hiddenAt &&
        p.displayName.includes(' ') &&
        q.includes(` ${p.displayName.toLowerCase()} `),
    );
    if (hits.length === 1) person = hits[0];
  }
  if (!person || person.userId !== ctx.user.id) return { facts: [], notes: [] };
  const [facts, notes] = await Promise.all([
    db.facts
      .where('personId')
      .equals(person.id)
      .filter((f) => !f.deletedAt)
      .toArray(),
    notesAbout(ctx.user.id, person.id),
  ]);
  const byNewest = <T extends { createdAt: string }>(a: T, b: T) => b.createdAt.localeCompare(a.createdAt);
  return {
    person,
    facts: facts
      .sort(byNewest)
      .slice(0, 8)
      .map((f) => ({ id: f.id, type: f.type, text: f.text })),
    notes: notes
      .sort(byNewest)
      .slice(0, 3)
      .map((n) => ({
        when: fmtWhen(n.occurredAt, ctx),
        text: clip(n.summary ?? n.rawText, 240) ?? '',
      })),
  };
}

export const recallTool = defineTool({
  name: 'recall',
  kind: 'read',
  description:
    'Call this when you need what the student told Orbit before and it is not in the Remembered context: their preferences, constraints, goal details, or what they said about a person. Search with a few words; optionally for one person.',
  input: z.object({
    query: z.string().min(1).max(300).describe('What to look for, in a few words.'),
    personId: z.string().optional().describe('Only memories about this person.'),
  }),
  capabilities: ['memory_recall'],
  progress: 'Checking memory',
  async execute(input, ctx) {
    const r = await searchMemories(ctx.user, input.query, { personId: input.personId, limit: 8 });
    if (!r.ok) throw new Error(r.message);
    // what Orbit knows about a person is more than the memories kept about them: the facts and notes on their page too
    const about = await aboutPerson(ctx, input);
    const total = r.memories.length + about.facts.length + about.notes.length;
    return list(
      about.person ? `What you know about ${about.person.firstName}` : 'From memory',
      [
        ...r.memories.map((m) => ({ text: m.text })),
        ...about.facts.map((f) => ({
          text: f.text,
          chip: f.type.replace(/_/g, ' '),
          href: about.person ? `/people/${about.person.id}?tab=facts` : undefined,
        })),
        ...about.notes.map((n) => ({
          text: n.text,
          chip: 'Note',
          sub: n.when,
          href: about.person ? `/people/${about.person.id}` : undefined,
        })),
      ],
      {
        memories: r.memories.map((m) => ({ id: m.id, kind: m.kind, text: m.text, personId: m.personId })),
        facts: about.facts.map((f) => ({ id: f.id, type: f.type, text: wrapped(ctx, 'fact', f.text, 200) })),
        notes: about.notes.map((n) => ({ when: n.when, text: wrapped(ctx, 'note', n.text, 240) })),
      },
      total
        ? about.person
          ? `Here is what you know about ${about.person.firstName}.`
          : `${plural(total, 'memory', 'memories')} found.`
        : about.person
          ? `Nothing saved about ${about.person.firstName} yet. Tell me something, like: note about ${about.person.firstName}: likes jazz.`
          : 'Nothing in memory about that.',
    );
  },
  toModel,
});

export const searchChatsTool = defineTool({
  name: 'search_chats',
  kind: 'read',
  description:
    'Call this when the student refers to an earlier conversation with Orbit that is not in this chat or the Earlier chats context ("what were we talking about", "that list from last week", "pick up where we left off"). Searches every past chat by words; an empty query gives the latest ones.',
  input: z.object({
    query: z.string().max(200).optional().describe('A name, company or topic. Empty for the latest chats.'),
  }),
  capabilities: ['chat_recall'],
  progress: 'Looking through earlier chats',
  async execute(input, ctx) {
    const hits = await searchChats(ctx.user.id, input.query ?? '', { except: ctx.conversationId });
    const chats = new Set(hits.map((h) => h.conversationId)).size;
    return list(
      'From earlier chats',
      hits.map((h) => ({ text: `${h.who === 'student' ? 'You' : 'Orbit'}: ${h.text}` })),
      {
        hits: hits.map((h) => ({
          conversationId: h.conversationId,
          title: h.title,
          at: h.at,
          who: h.who,
          text: h.text,
        })),
      },
      hits.length
        ? `${plural(hits.length, 'line')} from ${plural(chats, 'earlier chat')}.`
        : 'Nothing in earlier chats about that.',
    );
  },
  toModel,
});

export const forgetTool = defineTool({
  name: 'forget',
  kind: 'risky',
  description:
    "Call this when the student asks Orbit to forget something it remembered (memoryId from recall), or everything it remembers about a person (personId). Deleted memories are gone for good. Needs the student's approval.",
  input: z.object({
    memoryId: z.string().optional().describe('One memory to delete (from recall).'),
    personId: z.string().optional().describe('Delete every memory about this person.'),
  }),
  capabilities: ['memory_forget'],
  progress: 'Deleting from memory',
  async summarizeIntent(input) {
    const who = input.personId ? (await db.people.get(input.personId))?.displayName : undefined;
    return {
      text: input.personId
        ? `Delete everything Orbit remembers about ${who ?? 'that person'}. This cannot be undone.`
        : 'Delete that memory. This cannot be undone.',
      blockedReason: !input.memoryId && !input.personId ? 'Say which memory or which person.' : undefined,
    };
  },
  async execute(input, ctx) {
    let ids: string[] = [];
    if (input.memoryId) ids = [input.memoryId];
    else if (input.personId) {
      const all = await listMemories(ctx.user);
      if (!all.ok) throw new Error(all.message);
      ids = all.memories.filter((m) => m.personId === input.personId).map((m) => m.id);
    } else throw new Error('Say which memory or which person to forget.');
    let n = 0;
    for (const id of ids) {
      const r = await forget(ctx.user, id);
      if (!r.ok) throw new Error(r.message);
      n++;
    }
    return ok(
      'text',
      { deleted: n },
      { deleted: n },
      n ? `Deleted ${plural(n, 'memory', 'memories')}.` : 'There was nothing in memory about that.',
    );
  },
  toModel,
});

export const networkTools: AnyTool[] = [
  setGoalTool,
  listGoalsTool,
  updateGoalTool,
  archiveGoalTool,
  explainScoreTool,
  rateClosenessTool,
  showResearchTool,
  researchLeftTool,
  getDossierTool,
  findPeopleTool,
  addSourcedTool,
  askForIntroTool,
  listRepliesTool,
  draftReplyTool,
  bookCallTool,
  pauseOutreachTool,
  listDueTool,
  rememberTool,
  recallTool,
  searchChatsTool,
  forgetTool,
];
