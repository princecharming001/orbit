/**
 * The first step for a student with goals and contacts but no history yet: who to write to first, by rules, from the
 * goals and the people they have (target companies, recruiters, alumni, the function they want). Pure: Today's brief
 * (engine/brief.ts) asks for these candidates beside the ones core's rules make, and the chat's Today answer words
 * them (startWithText, afterSendText).
 *
 * Core's own first messages come from `recommendations`, ranked by a score that knows nothing of a person's job: a
 * Deloitte analyst could lead a student after a Google recruiter. And core plans nothing on the day setup ends (the
 * pace starts on the next working day), so a new student's Today was empty. Here the student's first day has one
 * person to write to, the best fit, and one more after each send, up to the week's target. Nothing is sent: each is a
 * "First message" card with a draft for the student to read and approve.
 */
import {
  BUMP_AFTER_BUSINESS_DAYS,
  type Candidate,
  keptOutOfSuggestions,
  type Person,
  type RuleInput,
  type Suggestion,
  todayKey,
  type WeekPace,
  weekMondayKey,
  weekPace,
} from '@orbit/core';
import { inTouchAt } from './contact';
import { type Fit, type FitGoals, fitFor, type RankContext, rankContext, rankPeople } from './fitRank';
import { lastTouch } from './search';

/** What the first step reads: what core's rules already read, plus the goals and the student's school. */
export type FirstStepInput = Pick<
  RuleInput,
  | 'now'
  | 'settings'
  | 'people'
  | 'chats'
  | 'targetCompanies'
  | 'dismissCounts'
  | 'outreachSentThisWeek'
  | 'outreachSentToday'
  | 'setupDoneAt'
  | 'timezone'
  | 'recentlyContacted'
> & { goals?: FitGoals; school?: string };

/** The same week's plan core makes (pace.ts), from the same numbers. */
function paceOf(inp: FirstStepInput): WeekPace {
  return weekPace({
    target: inp.settings.weeklyOutreachTarget,
    sentThisWeek: inp.outreachSentThisWeek,
    sentToday: inp.outreachSentToday ?? 0,
    now: inp.now,
    tz: inp.timezone,
    quietDays: inp.settings.quietDays,
    dailyCap: inp.settings.dailySendCapGmail + inp.settings.dailySendCapLinkedin,
    startedAt: inp.setupDoneAt,
  });
}

/**
 * How many first messages to raise now. On the day setup ends the pace has nothing planned, but the student is here
 * and ready: one person at a time, up to the week's target. After that the day's plan decides (it holds still while
 * today's messages go out, and rests on a weekend, a holiday or a quiet day).
 */
export function firstStepCount(inp: FirstStepInput): number {
  const target = Math.max(0, inp.settings.weeklyOutreachTarget);
  const quiet = inp.settings.quietDays ?? [];
  const weekday = new Date(`${todayKey(inp.now, inp.timezone)}T00:00:00Z`).getUTCDay();
  if (
    inp.setupDoneAt &&
    todayKey(new Date(inp.setupDoneAt), inp.timezone) === todayKey(inp.now, inp.timezone)
  )
    return !quiet.includes(weekday) && inp.outreachSentThisWeek < target ? 1 : 0;
  const pace = paceOf(inp);
  return pace.status === 'done' || pace.status === 'resting' || pace.status === 'starting'
    ? 0
    : pace.leftToday;
}

/** A company's live threads held back a third note there: core's rule, kept the same. */
const LIVE_THREADS_PER_COMPANY = 2;
const LIVE_STAGES = new Set(['outreach_sent', 'replied', 'scheduling', 'scheduled']);

export interface FirstStepPick {
  person: Person;
  fit: Fit;
}

/**
 * The people to write to first, best fit first: someone with a title, nobody the student already has a chat with or has
 * talked to, kept out of suggestions, dismissed lately or reachable by neither email nor LinkedIn, and only people the
 * goals say something about (a recruiter, a target company, an alum, the function they want). Empty when no one fits:
 * core's own picks stand then.
 */
export function pickFirstSteps(inp: FirstStepInput, ctx: RankContext, count: number): FirstStepPick[] {
  if (count <= 0) return [];
  const chatted = new Set(inp.chats.filter((c) => c.stage !== 'archived').map((c) => c.personId));
  const orgKey = (p?: Person) =>
    p ? (p.currentOrganizationId ?? p.currentOrganizationRaw?.toLowerCase() ?? undefined) : undefined;
  const liveByOrg = new Map<string, number>();
  for (const c of inp.chats) {
    if (!LIVE_STAGES.has(c.stage)) continue;
    const k = orgKey(inp.people.get(c.personId));
    if (k) liveByOrg.set(k, (liveByOrg.get(k) ?? 0) + 1);
  }
  const pool = [...inp.people.values()].filter(
    (p) =>
      p.isHuman &&
      !keptOutOfSuggestions(p) &&
      !chatted.has(p.id) &&
      !inp.recentlyContacted.has(p.id) &&
      // someone the student has talked to is not a first message: the check-in they are owed is core's to suggest
      !inTouchAt(p, lastTouch(p)) &&
      !(inp.dismissCounts.get(`new_outreach:${p.id}`) ?? 0) &&
      !!(p.primaryEmail || p.linkedinSlug || p.linkedinUrl),
  );
  const out: FirstStepPick[] = [];
  for (const person of rankPeople(
    pool.map((person) => ({ person })),
    ctx,
  ).map((x) => x.person)) {
    if (out.length >= count) break;
    const fit = fitFor(person, ctx);
    // the goals must say something about them: otherwise Discover's ranking is the better judge
    if (!fit || fit.kind === 'other' || fit.kind === 'early') continue;
    const k = orgKey(person);
    if (k && (liveByOrg.get(k) ?? 0) >= LIVE_THREADS_PER_COMPANY) continue;
    out.push({ person, fit });
  }
  return out;
}

/** The first-step cards as core's candidates: the same key a week's first message to that person has. */
export function firstStepCandidates(inp: FirstStepInput): Candidate[] {
  const ctx = rankContext({ goals: inp.goals, targets: inp.targetCompanies, school: inp.school });
  return pickFirstSteps(inp, ctx, firstStepCount(inp)).map(({ person, fit }, place) => ({
    kind: 'new_outreach',
    personId: person.id,
    dedupeKey: `new:${person.id}:${weekMondayKey(inp.now)}`,
    reasonText: fit.why,
    // `paced`: one of today's planned first messages, drafted with the brief even past its few cards
    signals: { score: Math.min(1, fit.score / 100), paced: true, firstStep: true, fit: fit.kind },
    payload: { channel: person.primaryEmail ? 'gmail' : 'linkedin', firstStep: true },
    // what core gives a planned first message when the student is behind: below a warm-up, a referral ask or a
    // follow-up that is already under way, so a student with a season in progress still sees those first
    urgency: 0.5,
    // each place down the pick order is a little less: Today sorts by this, and equal scores fell to the card's id,
    // which named a Stripe recruiter ahead of the Google one the rules picked first
    goalRelevance: 0.9 - place * 0.01,
    confidence: 1,
  }));
}

/**
 * Core's candidates with the first steps in place of its recommendation-ranked first messages, when the rules found
 * people the goals fit: the same count, a better order. Nothing found leaves core's candidates as they were.
 */
export function withFirstSteps(inp: FirstStepInput, cands: Candidate[]): Candidate[] {
  const mine = firstStepCandidates(inp);
  if (!mine.length) return cands;
  const isPaced = (c: Candidate) => c.kind === 'new_outreach' && c.signals.paced === true;
  const taken = new Set(mine.map((c) => c.personId));
  // core's own picks fill what the rules did not find people for
  const fill = cands
    .filter((c) => isPaced(c) && !taken.has(c.personId))
    .slice(0, firstStepCount(inp) - mine.length);
  return [...cands.filter((c) => !isPaced(c)), ...mine, ...fill];
}

// ---- Words ------------------------------------------------------------------------------------------------------

type Named = Pick<Person, 'displayName' | 'currentTitle' | 'currentOrganizationRaw'>;

/** "Chloe Muller, University Recruiter at Google": who they are, from what is known about them. */
export function describePerson(p: Named): string {
  const title = p.currentTitle?.trim();
  const company = p.currentOrganizationRaw?.trim();
  return [
    p.displayName,
    title && company ? `${title} at ${company}` : (title ?? (company ? `at ${company}` : '')),
  ]
    .filter(Boolean)
    .join(', ')
    .replace(', at ', ' at ');
}

/** "Start with Chloe Muller, University Recruiter at Google." ("Next: ..." once a first message has gone out.) */
export function startWithText(p: Named, next = false): string {
  return next ? `Next: ${describePerson(p)}.` : `Start with ${describePerson(p)}.`;
}

/**
 * The line that leads Today when its cards are first messages: who to start with, and how many more wait behind them.
 * Undefined when anything else is on Today (the count of things for today is the better line) or the person is not known.
 */
export function leadText(
  cards: (Pick<Suggestion, 'kind'> & Partial<Pick<Suggestion, 'personId' | 'signals'>>)[],
  people: ReadonlyMap<string, Named>,
  next = false,
): string | undefined {
  const first = cards.find((c) => c.kind === 'new_outreach' && c.signals?.firstStep && c.personId);
  if (!first || cards.some((c) => c.kind !== 'new_outreach')) return undefined;
  const person = people.get(first.personId!);
  if (!person) return undefined;
  const more = cards.length - 1;
  return `${startWithText(person, next)}${more > 0 ? ` ${more} more ${more === 1 ? 'is' : 'are'} ready after that.` : ''}`;
}

/** What happens after a first message goes out: the follow-up Orbit drafts for the student to approve. */
export function afterSendText(name: string, channel: 'gmail' | 'linkedin' = 'gmail'): string {
  const days = BUMP_AFTER_BUSINESS_DAYS[channel === 'linkedin' ? 'linkedin' : 'gmail'][0];
  return `Sent to ${name}. If there is no reply in ${days} business days, Orbit drafts a short follow-up for you to approve.`;
}
