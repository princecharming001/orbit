import type {
  Brief,
  CoffeeChat,
  DraftContext,
  EmailMessage,
  MessageKind,
  OutboundMessage,
  Person,
  PersonFact,
  RecruitingGoals,
  Suggestion,
  SuggestionKind,
  User,
  WarmUpPlan,
} from '@orbit/core';
import {
  buildWarmUpPlan,
  type Candidate,
  cleanName,
  contextText,
  defaultStyleCard,
  differentLinkedInProfiles,
  earliestFor,
  generateCandidates,
  generateDraft,
  isBlocked,
  isColdPitch,
  isQuietDay,
  isRuleSuggestion,
  isScoped,
  liftOdds,
  newId,
  nicheWords,
  normalizeCompany,
  normalizeEmail,
  noteIn,
  ownWordsOf,
  placeholderIn,
  proposeWindows,
  rankScore,
  recommendSteps,
  resumeOneLiner,
  STAGE_LABELS,
  schoolShort,
  scopedNotes,
  scoreCandidate,
  selectForBrief,
  settleIntroAsk,
  shortOrg,
  staleReason,
  stepOf,
  suggestionFromCandidate,
  titleChangedMeaningfully,
  todayKey,
  validateDraft,
  WHY_THEM_GAP,
  warmUpProgress,
  whenLabel,
  whyThemSentence,
  withVoiceNotes,
  zoneFromPlace,
} from '@orbit/core';
import {
  eventsFrom,
  messagesByThread,
  outboundIn,
  pendingSuggestions,
  sentAround,
  suggestionsIn,
  threadsWith,
} from '../db/reads';
import { addTouchpoint, feedback, notify, recomputeAllStrengths } from '../db/repo';
import { peopleNow } from '../db/rows';
import { db } from '../db/schema';
import {
  describeLlmFailure,
  hasLlm,
  llmDraft,
  llmEnabled,
  llmSummary,
  type PartialDraft,
  toLlmError,
} from '../integrations/anthropic';
import { pacer, sliced } from './breathe';
import { briefSummaryText, DRAFT_KIND, isMessageSuggestion } from './cardWords';
import { refreshColdPitches } from './coldPitch';
import { keepFullForAfterAccept, orbitWords } from './connectionNote';
import { conversationWith, latestReply, linkedInRepliesByPerson, newer } from './conversation';
import { researchOpeners } from './deepResearch';
import { draftPlaybookFor } from './draftKnowledge';
import { keepWords, writeLater } from './draftLater';
import { refreshEmptyProfiles } from './emptyProfiles';
import { withKeptResume } from './files';
import { firstStepCount, leadText, withFirstSteps } from './firstStep';
import { goalRegisterDraft } from './goalDrafts';
import { bestPathStrength, buildReachGraph, reachPersonIn } from './graph';
import { DRAFTS_AT_ONCE, limiter } from './instant';
import {
  introductionQuestionCandidate,
  retireIntroductionQuestion,
  staleIntroductionQuestion,
} from './introductions';
import { messageableOnLinkedIn, talkedOnLinkedIn } from './linkedinReach';
import { mailAddress } from './mailAddress';
import { noteMatchCandidate } from './notes';
import { isNonPerson, peopleActedOn } from './people';
import { personSummary } from './prep';
import { markCalls } from './realCalls';
import { loadDiscoverSignals, waitingSet } from './recommend';
import { currentResumeFacets, sharesOrgNow } from './resume';
import { askServer, rowFor, serverCanWrite, writeOnServer } from './serverWords';
import { retireSuggestions, runTimedStageRules } from './stages';
import { inTheirTyping } from './typing';

const DAY = 86_400_000;

const surfacedLlmFailures = new Set<string>();

/**
 * Tell the student, once, that a Claude call failed and why (bad key, network, refusal, daily
 * limit). Orbit keeps working on templates and rules. One notification per user and reason while
 * an unread one exists, so a failing key during a 300-thread sync produces one notice, not 300.
 * Always resolves to undefined so callers can use it as their `.catch` fallback.
 */
export async function surfaceLlmFailure(userId: string, e: unknown): Promise<undefined> {
  const err = toLlmError(e);
  const { title, body } = describeLlmFailure(err);
  const key = `${userId}:${err.reason}`;
  if (surfacedLlmFailures.has(key)) return undefined;
  surfacedLlmFailures.add(key);
  try {
    const open = await db.notifications
      .where('userId')
      .equals(userId)
      .filter((n) => !n.readAt && n.kind === 'integration_problem' && n.title === title)
      .first();
    if (!open) await notify(userId, 'integration_problem', title, body, '/settings/integrations');
  } finally {
    // the in-memory key only serialises concurrent failures; the unread notification is the lasting guard
    surfacedLlmFailures.delete(key);
  }
  return undefined;
}

/**
 * What the card rules read. For the whole network (the day's brief) that is every row the student has. For one chat or
 * one person (`scope`: after a send, a move, a saved note) it is only the rows about the people in it, each through its
 * index: this runs after almost everything the student does, and used to read thirteen whole tables to work out one
 * person's next step. The people themselves come from memory (db/rows.ts).
 */
async function ruleInput(userId: string, now: Date, scope?: { chatId?: string; personId?: string }) {
  const chatsRead = scope?.chatId
    ? db.chats.get(scope.chatId).then((c) => (c?.userId === userId ? [c] : []))
    : scope?.personId
      ? db.chats
          .where('personId')
          .equals(scope.personId)
          .filter((c) => c.userId === userId)
          .toArray()
      : db.chats.where('userId').equals(userId).toArray();
  const chats = await chatsRead;
  // everyone the rules can ask about in this run (undefined: everyone)
  const about = scope
    ? [...new Set([...chats.map((c) => c.personId), ...(scope.personId ? [scope.personId] : [])])]
    : undefined;
  // a talk can only clash with, or be prepared for, an event that is not over: nothing here looks further back
  const comingUp = () => eventsFrom(userId, new Date(now.getTime() - 60 * DAY));
  const [
    user,
    settings,
    { byId: people },
    events,
    actionItems,
    facts,
    targetCompanies,
    recommendations,
    outbound,
    feedbackRows,
    touchpoints,
    goals,
    onLinkedIn,
    onThread,
    calendar,
  ] = await Promise.all([
    db.users.get(userId),
    db.settings.get(userId),
    peopleNow(userId),
    // each marked with whether it is a call Orbit is sure of: only those get a prep card (engine/realCalls.ts)
    (scope ? comingUp() : db.events.where('userId').equals(userId).toArray()).then((all) =>
      markCalls(userId, all),
    ),
    db.actionItems.where('userId').equals(userId).toArray(),
    about
      ? db.facts
          .where('personId')
          .anyOf(about)
          .filter((f) => f.userId === userId)
          .toArray()
      : db.facts.where('userId').equals(userId).toArray(),
    db.targetCompanies.where('userId').equals(userId).toArray(),
    about
      ? db.recommendations
          .where('personId')
          .anyOf(about)
          .filter((r) => r.userId === userId)
          .toArray()
      : db.recommendations.where('userId').equals(userId).toArray(),
    // sent in the last 30 days is as far back as the rules look
    sentAround(userId, new Date(now.getTime() - 30 * DAY)),
    db.feedback.where('userId').equals(userId).toArray(),
    about
      ? db.touchpoints
          .where('personId')
          .anyOf(about)
          .filter((t) => t.userId === userId)
          .toArray()
      : db.touchpoints.where('userId').equals(userId).toArray(),
    db.goals.get(userId),
    linkedInRepliesByPerson(userId, about),
    messagesByThread(chats.map((c) => c.threadId).filter((id): id is string => !!id)),
    calendarKnown(userId),
  ]);
  // the last real conversation per person (not a CC, a connection or a like)
  const lastConversationByPerson = new Map<string, string>();
  for (const t of touchpoints) {
    if (!CONVERSATION_TOUCHPOINTS.has(t.kind)) continue;
    const prev = lastConversationByPerson.get(t.personId);
    if (!prev || prev < t.occurredAt) lastConversationByPerson.set(t.personId, t.occurredAt);
  }
  // a chat's last reply: on its email thread, or on LinkedIn, whichever is newer (plan 25)
  const lastInboundByChat = new Map<string, EmailMessage>();
  for (const c of chats) {
    const last = ((c.threadId && onThread.get(c.threadId)) || [])
      // an auto-reply or an out-of-office note is not the person answering
      .filter((m) => m.direction === 'inbound' && !m.isAutomated && m.signal !== 'out_of_office')
      .sort((a, b) => b.sentAt.localeCompare(a.sentAt))[0];
    const either = newer(last, onLinkedIn.get(c.personId));
    if (either) lastInboundByChat.set(c.id, either);
  }
  const factsByPerson = new Map<string, PersonFact[]>();
  for (const f of facts) {
    if (f.deletedAt) continue;
    const arr = factsByPerson.get(f.personId) ?? [];
    arr.push(f);
    factsByPerson.set(f.personId, arr);
  }
  const dismissCounts = new Map<string, number>();
  const cutoff = now.getTime() - 60 * DAY;
  for (const fb of feedbackRows) {
    if (fb.kind !== 'dismiss' || new Date(fb.createdAt).getTime() < cutoff || !fb.suggestionId) continue;
    const key = (fb.reason ?? '').split('|')[1] ?? '';
    if (key) dismissCounts.set(key, (dismissCounts.get(key) ?? 0) + 1);
  }
  const weekStart = new Date(now);
  weekStart.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  weekStart.setHours(0, 0, 0, 0);
  const firstsThisWeek = outbound.filter(
    (o) => o.status === 'sent' && o.kind === 'outreach' && o.sentAt && new Date(o.sentAt) >= weekStart,
  );
  const outreachSentThisWeek = firstsThisWeek.length;
  const dayKey = todayKey(now, user?.timezone);
  const outreachSentToday = firstsThisWeek.filter(
    (o) => todayKey(new Date(o.sentAt!), user?.timezone) === dayKey,
  ).length;
  const recentlyContacted = new Set(
    outbound
      .filter(
        (o) => o.status === 'sent' && o.sentAt && now.getTime() - new Date(o.sentAt).getTime() < 30 * DAY,
      )
      .map((o) => o.personId),
  );
  const s = settings ?? {
    userId,
    briefTimeLocal: '07:00',
    briefChannels: ['in_app' as const],
    quietDays: [],
    weeklyOutreachTarget: 4,
    dailySendCapGmail: 15,
    dailySendCapLinkedin: 10,
    perPersonCooldownHours: 72,
    maxBumps: 2,
    tonePreset: 'warm' as const,
    warmUpEnabled: true,
  };
  return {
    userId,
    now,
    settings: s,
    people,
    chats,
    lastInboundByChat,
    events: scope
      ? events.filter((e) => !scope.personId || e.attendeePersonIds.includes(scope.personId))
      : events,
    actionItems,
    factsByPerson,
    targetCompanies,
    recommendations,
    dismissCounts,
    outreachSentThisWeek,
    outreachSentToday,
    setupDoneAt: user?.onboardingCompletedAt,
    // free time is only known from a calendar: without one, a scheduling draft asks for the student's times instead
    // of offering slots they never chose
    freeSlotsIso: calendar ? freeSlots(events, now) : [],
    recentlyContacted,
    timezone: user?.timezone,
    lastConversationByPerson,
    // what the first step (firstStep.ts) ranks the student's people against
    goals,
    school: user?.school,
  };
}

const CONVERSATION_TOUCHPOINTS = new Set([
  'meeting',
  'email_in',
  'email_out',
  'linkedin_in',
  'linkedin_out',
  'note',
]);

/**
 * Whether Orbit can see the student's calendar (Google, or the demo's sample calendar). Without it, the few meetings it
 * knows of are the ones typed in, so "free" times would be guesses.
 */
export async function calendarKnown(userId: string): Promise<boolean> {
  const all = await db.integrations.where('userId').equals(userId).toArray();
  return all.some((i) => (i.provider === 'google' || i.provider === 'demo') && i.status === 'active');
}

/** Two free 30-minute windows in the next 5 working days, 10:00–17:00 local, avoiding existing events. */
export function freeSlots(events: { startAt: string; endAt: string; status: string }[], now: Date): string[] {
  const out: string[] = [];
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  for (let i = 0; i < 10 && out.length < 2; i++) {
    if (d.getDay() === 0 || d.getDay() === 6) {
      d.setDate(d.getDate() + 1);
      continue;
    }
    for (const hour of [10, 14, 16]) {
      const s = new Date(d);
      s.setHours(hour, 0, 0, 0);
      const e = new Date(s.getTime() + 30 * 60_000);
      const busy = events.some(
        (ev) => ev.status !== 'cancelled' && new Date(ev.startAt) < e && new Date(ev.endAt) > s,
      );
      if (!busy) {
        out.push(s.toISOString());
        break;
      }
    }
    d.setDate(d.getDate() + 1);
  }
  return out;
}

export async function upsertSuggestions(
  userId: string,
  cands: (Candidate & { priorityScore: number })[],
  now: Date,
  briefId?: string,
  opts: { deferred?: boolean } = {},
): Promise<Suggestion[]> {
  const out: Suggestion[] = [];
  const deferred = opts.deferred ? true : undefined;
  for (const c of cands) {
    // a first message the student already started (or opened to send) answers the "First message" card: it is not
    // raised, or brought back, beside it
    if (
      c.kind === 'new_outreach' &&
      c.personId &&
      (await db.outbound
        .where('personId')
        .equals(c.personId)
        .filter(
          (o) =>
            o.kind === 'outreach' && !o.suggestionId && ['draft', 'queued', 'handed_off'].includes(o.status),
        )
        .count())
    )
      continue;
    const existing = await db.suggestions.where('dedupeKey').equals(c.dedupeKey).first();
    if (existing) {
      // a user decision (dismissed, sent, done, approved, edited) is final; a system expiry is not: the trigger is
      // true again, so the card comes back
      if (!['pending', 'snoozed', 'expired'].includes(existing.status)) continue;
      if (existing.status === 'snoozed' && existing.snoozedUntil && new Date(existing.snoozedUntil) > now)
        continue;
      const revived = existing.status === 'expired';
      let outboundMessageId = existing.outboundMessageId;
      // a cancelled draft (the card was retired) is replaced; one in the student's hands (queued, handed off to
      // the mail app, failed with its error) stays on the card, or "I sent it" and "Undo" would vanish under them
      if (outboundMessageId) {
        const draft = await db.outbound.get(outboundMessageId);
        if (!draft || draft.status === 'cancelled' || draft.status === 'sent') outboundMessageId = undefined;
      }
      const payload = { ...existing.payload, ...c.payload };
      const changes: Partial<Suggestion> = {
        status: 'pending',
        priorityScore: c.priorityScore,
        reasonText: c.reasonText,
        signals: c.signals,
        payload,
        briefId: deferred ? existing.briefId : (briefId ?? existing.briefId),
        deferred,
        outboundMessageId,
        expiredReason: undefined,
        snoozedUntil: undefined,
        decidedAt: undefined,
        carriedOver:
          briefId && !deferred && existing.briefId && existing.briefId !== briefId
            ? existing.carriedOver + 1
            : existing.carriedOver,
        expiresAt: new Date(now.getTime() + 2 * DAY).toISOString(),
      };
      if (revived) changes.createdAt = now.toISOString();
      // only if it is still as it was read: a card the student dismissed or sent in this moment stays that way
      const kept = await db.suggestions
        .where('id')
        .equals(existing.id)
        .filter((s) => s.status === existing.status)
        .modify(changes);
      if (!kept) continue;
      const row = { ...existing, ...changes } as Suggestion;
      // proposed times moved on (windows rolled forward, a different slot): an untouched draft must follow
      if (
        outboundMessageId &&
        TIME_KINDS.has(c.kind) &&
        JSON.stringify(timesOf(existing.payload)) !== JSON.stringify(timesOf(payload))
      )
        await refreshUntouchedDraft(userId, row, now);
      // something new is known about them (notes, a reply, a fact typed in): a thank-you or check-in written
      // before that must use it
      else if (outboundMessageId) await refreshIfFactsNewer(userId, row);
      out.push(row);
      continue;
    }
    const s = suggestionFromCandidate(c, userId, now, newId('s'));
    s.briefId = deferred ? undefined : briefId;
    s.deferred = deferred;
    await db.suggestions.add(s);
    out.push(s);
  }
  return out;
}

const TIME_KINDS = new Set<SuggestionKind>(['schedule_propose', 'schedule_confirm']);
const timesOf = (p: Record<string, unknown>) => [p.windows ?? null, p.time ?? null];

/**
 * Re-draft a suggestion's message when what it rests on changed (times rolled forward, notes from the chat came
 * in), as long as the student has not touched it: an approved, edited or sent message is never rewritten.
 */
export async function refreshUntouchedDraft(
  userId: string,
  s: Suggestion,
  now = new Date(),
): Promise<boolean> {
  if (!s.outboundMessageId) return false;
  const draft = await db.outbound.get(s.outboundMessageId);
  if (draft?.status !== 'draft' || draft.bodyFinal) return false;
  const user = await db.users.get(userId);
  if (!user) return false;
  return !!(await regenerateDraft(user, draft.id, {}, now, { unattended: true }));
}

/**
 * The validity pass: every pending or snoozed rule card is checked against what is true now. A card whose rule no
 * longer fires (the chat moved on, the time passed, a newer reply arrived, the item was done) is retired as
 * `expired` with a reason. With a scope, only that chat's (or person's) cards are checked, because the rules
 * only ran for them.
 */
export async function revalidateSuggestions(
  userId: string,
  cands: Candidate[],
  now: Date,
  scope?: { chatId?: string; personId?: string },
): Promise<number> {
  const keys = new Set(cands.map((c) => c.dedupeKey));
  const rows = (await suggestionsIn(userId, 'pending', 'snoozed')).filter(isRuleSuggestion);
  let retired = 0;
  for (const s of rows) {
    if (keys.has(s.dedupeKey)) continue;
    if (scope) {
      // a card the rules make from one chat alone (an intro to answer) is judged by a run over that chat
      if (SCOPE_GLOBAL_KINDS.has(s.kind) && !CHAT_RULE_KEYS.some((p) => s.dedupeKey.startsWith(p))) continue;
      const inScope = scope.chatId
        ? s.chatId === scope.chatId
        : !!scope.personId && !!s.chatId && s.personId === scope.personId;
      if (!inScope) continue;
    }
    const chat = s.chatId ? await db.chats.get(s.chatId) : undefined;
    const actionItem =
      s.kind === 'action_item_reminder' && s.payload.actionItemId
        ? await db.actionItems.get(s.payload.actionItemId as string)
        : undefined;
    const reason = staleReason(s, { chat, actionItem, now, stillCandidate: false }) ?? 'superseded';
    await retireSuggestions([s], reason, now);
    retired++;
  }
  return retired;
}

/** Cards of a network-wide kind that one chat's rules decide alone: "write to Sam while the intro is fresh". */
const CHAT_RULE_KEYS = ['intro:', 'introreply:'];

/** Kinds whose rules read the whole network (weekly pacing, cadences); a scoped run cannot judge them. */
const SCOPE_GLOBAL_KINDS = new Set<SuggestionKind>([
  'new_outreach',
  'nurture_checkin',
  'reconnect',
  'action_item_reminder',
]);

/** Re-check everything pending against the current data without building a new brief (Today runs this on open). */
export async function revalidatePending(userId: string, now = new Date()): Promise<number> {
  await refreshColdPitches(userId, now);
  await refreshEmptyProfiles(userId, now);
  const inp = await ruleInput(userId, now);
  const retired = await revalidateSuggestions(userId, withFirstSteps(inp, generateCandidates(inp)), now);
  await retireMovedOnConfirmations(userId, now);
  await refreshFactDrafts(userId);
  return retired;
}

/**
 * Raise the next first message when the student opens Today: the person the rules pick (firstStep.ts), as a "First
 * message" card with its draft, when none is open and the week's target is not met. The brief raises the first one
 * with the day's cards; this one is for after a send (the next person) and for a student who sent or dismissed the
 * brief's. Done on ask, never on opening the app. Returns the cards it raised.
 */
export async function raiseFirstSteps(user: User, now = new Date()): Promise<Suggestion[]> {
  if (!user.onboardingCompletedAt) return [];
  const inp = await ruleInput(user.id, now);
  if (!firstStepCount(inp)) return [];
  const open = (await pendingSuggestions(user.id)).filter(
    (s) => s.kind === 'new_outreach' && !!s.signals.firstStep,
  ).length;
  // one at a time: the next person is offered once the one on screen is dealt with
  if (open) return [];
  const mine = withFirstSteps(inp, []).map((c) => ({
    ...c,
    priorityScore: scoreCandidate(c, inp.dismissCounts),
  }));
  const raised = await upsertSuggestions(user.id, mine, now);
  await ensureDrafts(
    user,
    raised.filter((s) => !s.outboundMessageId).map((s) => s.id),
    now,
  );
  // the cards as they are now, with their drafts
  return (await db.suggestions.bulkGet(raised.map((s) => s.id))).filter((s): s is Suggestion => !!s);
}

/** Bring every pending, untouched fact-led draft up to date with what is now known about the person. */
async function refreshFactDrafts(userId: string): Promise<void> {
  const pending = (await pendingSuggestions(userId)).filter(
    (s) => !!s.outboundMessageId && FACT_DRAFT_KINDS.has(s.kind),
  );
  for (const s of pending) await refreshIfFactsNewer(userId, s);
}

/** Cards whose draft is being written right now: a second ask for the same card waits for the first. */
const drafting = new Map<string, Promise<void>>();

/** True while a card's draft is being written (the card shows "Writing your draft" instead of nothing). */
export function isDrafting(id: string): boolean {
  return drafting.has(id);
}

/**
 * Draft the message for cards that were kept without one (deferred), when the student opens them. One card is
 * drafted once at a time: the Drafts page asks again each time a draft lands, and the card being read asks for its
 * own at once, so without this two passes could write the same card's draft twice.
 */
export async function ensureDrafts(user: User, ids: string[], now = new Date()): Promise<void> {
  const done = await Promise.allSettled(ids.map((id) => drafting.get(id) ?? draftCard(user, id, now)));
  // one that failed does not stop the others; the caller still hears of it
  const failed = done.find((d) => d.status === 'rejected');
  if (failed) throw failed.reason;
}

/** A few cards at a time, whoever asks: the card being read does not wait for the whole list before it. */
const draftSlot = limiter(DRAFTS_AT_ONCE);

function draftCard(user: User, id: string, now: Date): Promise<void> {
  const job = draftSlot(async () => {
    const s = await db.suggestions.get(id);
    if (!s || s.status !== 'pending' || s.outboundMessageId || !DRAFT_KIND[s.kind]) return;
    // nothing is written to someone who only pitched the student
    if (s.personId && isColdPitch(await db.people.get(s.personId))) return;
    await draftForSuggestion(user, s, now);
  }).finally(() => drafting.delete(id));
  drafting.set(id, job);
  return job;
}

/** Kinds that open a new email thread with their own subject instead of replying in the chat's thread. */
const NEW_THREAD_KINDS = new Set<MessageKind>(['outreach', 'intro_request', 'referral_ask']);

/** Extra, user-supplied inputs for a draft (from the needs-input prompt in the editor). */
export interface DraftInputs {
  /** one line only true of the recipient: how the student found them, what they share, what of theirs they read */
  connection?: string;
  /** one real update since the last conversation (nurture) */
  update?: string;
  /** what the student is congratulating them on (congratulate, when no job change is on record) */
  news?: string;
  /** who the student wants an intro to: "Lucas Fischer, Engineering Manager at Ramp" (intro request) */
  target?: string;
  /** the student's answer to a question in the thread (reply) */
  answer?: string;
  /** the role and company for a referral ask: "PM Intern at Notion" */
  role?: string;
  /** one thing they said that stuck with the student (thank-you, when no notes exist yet) */
  takeaway?: string;
  /** the link to the posting, for a referral ask to someone who asked for it */
  posting?: string;
  /** the name of the mutual tie a connection line mentions without one ("my roommate") */
  mutual?: string;
}

/** "Lucas Fischer, Engineering Manager at Ramp" -> name, title, org. */
function parseTargetLine(line: string): { name: string; title?: string; org?: string } {
  const t = line.replace(/\s+/g, ' ').trim();
  const [name, ...restParts] = t.split(/\s*[,(]\s*|\s+-\s+/);
  const rest = restParts.join(', ').replace(/\)$/, '');
  const m = rest.match(/^(.*?)\s+(?:at|@)\s+(.+)$/);
  if (m) return { name: name!.trim(), title: m[1]!.trim() || undefined, org: m[2]!.trim() };
  const only = t.match(/^(.+?)\s+(?:at|@)\s+(.+)$/);
  if (!rest && only) return { name: only[1]!.trim(), org: only[2]!.trim() };
  return { name: name!.trim(), title: rest || undefined };
}

/**
 * The referrer as the recipient can place them, from the data only: someone at the recipient's own firm ("who's also
 * at Evercore"), or the student's tie to them ("a classmate of mine"). Undefined when neither is on record.
 */
function referrerTieFor(referrer: Person, person: Person): string | undefined {
  const org = (person.currentOrganizationRaw ?? '').trim().toLowerCase();
  if (org && (referrer.currentOrganizationRaw ?? '').trim().toLowerCase() === org)
    return `who's also at ${shortOrg(person.currentOrganizationRaw) ?? person.currentOrganizationRaw}`;
  const tie: Partial<Record<string, string>> = {
    peer: 'a classmate of mine',
    professor: 'one of my professors',
    mentor: 'a mentor of mine',
    family_friend: 'a family friend',
    colleague: 'a former colleague of mine',
  };
  return tie[referrer.relationshipType];
}

/** The person who introduced or pointed the student to `person`: an intro request sent to them, or a suggestion from a chat. */
export async function findReferrerFor(
  userId: string,
  person: Pick<Person, 'id' | 'displayName'>,
): Promise<Person | undefined> {
  const intro = (
    await db.suggestions
      .where('kind')
      .equals('intro_request')
      .filter(
        (x) =>
          x.userId === userId &&
          ['sent', 'approved', 'edited'].includes(x.status) &&
          (x.payload.target as { name?: string } | undefined)?.name === person.displayName,
      )
      .toArray()
  ).sort((a, b) => (b.decidedAt ?? b.createdAt).localeCompare(a.decidedAt ?? a.createdAt))[0];
  if (intro?.personId) return db.people.get(intro.personId);
  // someone the student met suggested this person (captured on the prep tab)
  const suggested = await db.facts
    .where('personId')
    .equals(person.id)
    .filter((x) => x.type === 'connection' && x.sourceTable === 'suggested_by' && !x.deletedAt)
    .last();
  if (suggested) return db.people.get(suggested.sourceId);
  // someone told the student, in a chat their notes recorded, to get in touch with this person by full name
  // ("told me to reach out to her colleague Marcus Lee"): they are the referrer, not a cold lead
  const name = person.displayName.trim();
  if (name.split(/\s+/).length < 2) return undefined;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pointer = new RegExp(
    `\\b(reach(ed)? out to|get in touch with|talk to|speak (to|with)|meet|email|contact|connect with|introduce me to|ping|follow up with)\\b[^.]*\\b${esc}\\b`,
    'i',
  );
  const told = await db.facts
    .where('userId')
    .equals(userId)
    .filter(
      (f) => !f.deletedAt && f.personId !== person.id && f.sourceTable === 'notes' && pointer.test(f.text),
    )
    .last();
  return told ? db.people.get(told.personId) : undefined;
}

/** One concrete thing the student has done, from the resume: the strongest project or experience line. */
export function credibilityLine(
  facets: { kind: string; text: string; title?: string; organizationName?: string }[],
): string | undefined {
  const score = (t: string) =>
    (/\b\d[\d,]*\b/.test(t) ? 2 : 0) +
    (/\b(built|shipped|led|grew|raised|published|launched|won)\b/i.test(t) ? 1 : 0);
  const cands = facets
    .filter((f) => f.kind === 'project' || f.kind === 'experience')
    .map((f) => {
      // one clause: the first sentence, cut at a semicolon ("Built X in Go; reduced Y by 30%" -> "Built X in Go")
      const first = (f.text.split(/(?<=[.!?])\s+/)[0] ?? f.text).split(/;\s*/)[0]!;
      const line = first.replace(/\s+/g, ' ').trim().replace(/[.,]$/, '');
      return { line, score: score(line) + (f.kind === 'project' ? 0.5 : 0), len: line.length };
    })
    // it is spliced after the student's name ("Alex built ..."), so it must open with a past-tense verb
    .filter((c) =>
      /^[A-Za-z]+ed\b|^(built|led|ran|won|grew|wrote|made|shipped|taught|drove|began)\b/i.test(c.line),
    )
    .filter((c) => c.len >= 20 && c.len <= 110)
    .sort((a, b) => b.score - a.score || a.len - b.len);
  return cands[0]?.line;
}

/**
 * The "who I am" clause override. The template composes the clean clause from structured fields ("a junior at
 * Cornell studying computer science"), so a resume summary is used only when those fields are missing, and then
 * only as a short "a/an ..." clause (`resumeOneLiner`: no contact details), cut at its first comma so interests and
 * asides stay out, with the school's short name.
 */
/** The answers a draft reads, in the student's own words (plan 24). */
function pickWords(
  goals: RecruitingGoals | undefined,
): Pick<DraftContext['user'], 'story' | 'aim' | 'proudOf' | 'neverDo'> {
  const w = ownWordsOf(goals);
  return {
    ...(w.story ? { story: w.story } : {}),
    ...(w.aim ? { aim: w.aim } : {}),
    ...(w.proudOf ? { proudOf: w.proudOf } : {}),
    ...(w.neverDo ? { neverDo: w.neverDo } : {}),
  };
}

/** The messages with them a draft reads: the last eight, each cut to 600 characters. */
export const DRAFT_CONVERSATION = { messages: 8, chars: 600 };

/**
 * The last few messages between the student and this person, oldest first, on any channel (email or LinkedIn):
 * only what passed directly between them, never sent-but-pending ones, quoted text and long signatures cut.
 */
/** How much of the student's own notes on a person a draft reads, from the end (the newest call). */
export const NOTES_FOR_DRAFT = 1500;

export async function recentConversation(
  userId: string,
  personId: string,
): Promise<DraftContext['conversation']> {
  const said = (await conversationWith(userId, personId))
    .filter((m) => !m.pending && !m.group && m.text.trim())
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(-DRAFT_CONVERSATION.messages);
  if (!said.length) return undefined;
  return said.map((m) => {
    // a reply's quoted history ("On Mon, ... wrote:") is the message before it, already in the list
    const own = m.text
      .split(/\n\s*On .{4,120} wrote:\s*\n/)[0]!
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return {
      at: m.at,
      from: m.out ? ('student' as const) : ('them' as const),
      channel: m.channel === 'gmail' ? ('email' as const) : m.channel,
      text:
        own.length > DRAFT_CONVERSATION.chars ? `${own.slice(0, DRAFT_CONVERSATION.chars).trimEnd()}…` : own,
    };
  });
}

function oneLinerFor(user: User, summary: string | undefined): string | undefined {
  if (user.school && user.graduationYear) return undefined;
  const clause = resumeOneLiner(summary)?.split(/,\s*/)[0]?.trim();
  if (!clause) return undefined;
  return user.school ? clause.replace(user.school, schoolShort(user.school)) : clause;
}

export async function buildDraftContext(
  user: User,
  person: Person,
  kind: MessageKind,
  channel: 'gmail' | 'linkedin',
  s?: Suggestion,
  inputs: DraftInputs = {},
  chatOverride?: CoffeeChat,
  /** the moment the draft is written for (free windows and relative dates); defaults to now */
  now = new Date(),
): Promise<DraftContext> {
  const [goals, settings, style, facts, resumeFacets, chatFound, affiliations, org, events] =
    await Promise.all([
      db.goals.get(user.id),
      db.settings.get(user.id),
      db.styles.get(user.id),
      db.facts
        .where('personId')
        .equals(person.id)
        .filter((f) => !f.deletedAt)
        .toArray(),
      // only the current resume's facets the student kept
      currentResumeFacets(user.id),
      chatOverride
        ? Promise.resolve(chatOverride)
        : s?.chatId
          ? db.chats.get(s.chatId)
          : db.chats
              .where('personId')
              .equals(person.id)
              .filter((c) => !['archived'].includes(c.stage))
              .first(),
      db.affiliations.where('personId').equals(person.id).toArray(),
      person.currentOrganizationId ? db.organizations.get(person.currentOrganizationId) : undefined,
      db.events.where('userId').equals(user.id).toArray(),
    ]);
  const summary = resumeFacets.find((f) => f.kind === 'summary')?.text;
  // a report-back is addressed to the referrer; the chat on the suggestion is the target's chat
  const chat = kind === 'report_back' ? undefined : chatFound;
  // the goal this message serves (plan 30): the chat's own goal, else the student's top active goal. Its kind and words
  // pick the niche playbook, the same resolver the server uses; before, the kind was guessed from the cycle label.
  const activeGoals = (await db.userGoals.where('userId').equals(user.id).toArray())
    .filter((g) => g.status === 'active' && !g.deletedAt)
    .sort((a, b) => a.priority - b.priority);
  const goal =
    activeGoals.find((g) => g.id === (chat as { goalId?: string } | undefined)?.goalId) ?? activeGoals[0];
  // what the student told the chat to keep (plan 30): about themselves, and about this person
  const memories = (await db.memories.where('userId').equals(user.id).toArray())
    .filter((m) => !m.deletedAt && m.text.trim())
    .sort((a, b) => b.importance - a.importance || b.lastSeenAt.localeCompare(a.lastSeenAt));
  const remembered = memories
    .filter((m) => !m.personId)
    .slice(0, 8)
    .map((m) => m.text);
  const rememberedAboutThem = memories
    .filter((m) => m.personId === person.id)
    .slice(0, 5)
    .map((m) => m.text);
  let thread: DraftContext['thread'];
  // their newest answer on any channel: a LinkedIn reply newer than the email thread is what the draft answers
  const reply = chat ? await latestReply(chat) : undefined;
  if (chat?.threadId) {
    const [msgs, th] = await Promise.all([
      db.messages.where('threadId').equals(chat.threadId).sortBy('sentAt'),
      db.threads.get(chat.threadId),
    ]);
    const lastIn = newer(
      [...msgs].reverse().find((m) => m.direction === 'inbound'),
      reply?.channel === 'linkedin' ? reply : undefined,
    );
    const firstOut = msgs.find((m) => m.direction === 'outbound');
    thread = {
      lastInboundBody: lastIn?.bodyText,
      lastInboundAt: lastIn?.sentAt,
      firstOutboundAt: firstOut?.sentAt ?? chat.firstOutreachAt,
      asksOfUser: lastIn?.extraction?.asksOfUser,
      proposedTimes: lastIn?.extraction?.proposedTimes.map((t) => ({ startIso: t.startIso, raw: t.raw })),
      lastSignal: lastIn?.signal,
      // the first note to someone the student was introduced to is a reply-all on the introduction
      inThread:
        (!NEW_THREAD_KINDS.has(kind) || (kind === 'outreach' && !!chat.introducedAt)) &&
        !!th?.externalThreadId,
      subject: th?.subject,
    };
  } else if (reply)
    thread = {
      lastInboundBody: reply.bodyText,
      lastInboundAt: reply.sentAt,
      firstOutboundAt: chat?.firstOutreachAt,
      asksOfUser: reply.extraction?.asksOfUser,
      proposedTimes: reply.extraction?.proposedTimes.map((t) => ({ startIso: t.startIso, raw: t.raw })),
      lastSignal: reply.signal,
    };
  else if (chat?.firstOutreachAt) thread = { firstOutboundAt: chat.firstOutreachAt };
  // outreach to someone the student has already emailed with picks that exchange back up (and its thread, when the
  // last message is recent enough to reply to) instead of introducing the student as a stranger
  let history: DraftContext['history'];
  if (kind === 'outreach' && !chat?.threadId) {
    const mine = normalizeEmail(user.email);
    const theirThreads = await threadsWith(user.id, [person.id]);
    const msgs = [...(await messagesByThread(theirThreads.map((t) => t.id))).values()]
      .flat()
      // only what passed directly between the student and this person: on a group thread (an intro that CC'd
      // them, a club list) the introducer's note is not something they wrote, and a CC is not a conversation
      .filter((m) => {
        if (m.isAutomated) return false;
        // a LinkedIn chat is one to one: every message in it passed between them
        if (m.channel === 'linkedin') return true;
        // addresses on stored messages are already normalised
        const theirs = (e: string) => person.emails.includes(e);
        const others = [...m.toEmails, ...m.ccEmails].filter((e) => !theirs(e) && e !== mine);
        if (others.length > 1) return false;
        return m.direction === 'inbound'
          ? m.fromPersonId === person.id && !m.ccEmails.includes(mine)
          : m.toEmails.some(theirs);
      })
      .sort((a, b) => a.sentAt.localeCompare(b.sentAt));
    const last = msgs.at(-1);
    if (last) {
      // the thread to pick back up is an email one (a LinkedIn chat has no email thread to reply in)
      const lastEmail = msgs.filter((m) => m.channel !== 'linkedin').at(-1);
      const lastThread = lastEmail && theirThreads.find((t) => t.id === lastEmail.threadId);
      const recent = !!lastEmail && now.getTime() - new Date(lastEmail.sentAt).getTime() <= 180 * DAY;
      history = {
        lastAt: last.sentAt,
        lastInbound: last.direction === 'inbound',
        // a real exchange: they wrote to the student and the student wrote to them, each directly
        // (or, further back than the messages kept here, the whole mailbox says so)
        repliedEver:
          (msgs.some((m) => m.direction === 'inbound') && msgs.some((m) => m.direction === 'outbound')) ||
          (person.contact?.state === 'talked' &&
            (person.contact.via === 'email' || person.contact.via === 'linkedin')),
        threadId: recent && lastThread?.externalThreadId ? lastThread.id : undefined,
        // where it last passed, so the draft says "your message", not "your email", about a LinkedIn chat
        channel: last.channel === 'linkedin' ? 'linkedin' : 'email',
      };
      if (history.repliedEver && history.threadId && channel === 'gmail')
        thread = { inThread: true, subject: lastThread?.subject };
    }
    // a LinkedIn chat filed without this person on the thread still count: the conversation the draft
    // card shows ("Show conversation (49)") is the one the draft picks back up, never a stranger's introduction
    if (!history) {
      const said = (await conversationWith(user.id, person.id)).filter((m) => !m.pending && m.text.trim());
      const lastSaid = said.sort((a, b) => a.at.localeCompare(b.at)).at(-1);
      if (lastSaid) {
        history = {
          lastAt: lastSaid.at,
          lastInbound: !lastSaid.out,
          repliedEver: said.some((m) => !m.out) && said.some((m) => m.out),
          threadId: undefined,
          channel: lastSaid.channel === 'gmail' ? 'email' : lastSaid.channel,
        };
        const lastIn = [...said].reverse().find((m) => !m.out);
        if (!thread && lastIn) thread = { lastInboundBody: lastIn.text, lastInboundAt: lastIn.at };
      }
    }
  }
  // what was said between them so far, on any channel and for every kind of message (a check-in, a follow-up, a
  // referral ask, one of many drafted at once from the chat): the last few messages, so the draft builds on them
  const conversation = await recentConversation(user.id, person.id);
  // promises the student made to this person in the conversation, kept in the thank-you
  const promises =
    kind === 'thank_you'
      ? (await db.actionItems.where('personId').equals(person.id).toArray())
          .filter((a) => a.userId === user.id && a.status === 'open')
          .map((a) => a.text)
      : undefined;
  const tcId = s?.payload.targetCompanyId as string | undefined;
  let tc = tcId
    ? await db.targetCompanies.get(tcId)
    : person.currentOrganizationRaw
      ? await db.targetCompanies
          .where('userId')
          .equals(user.id)
          .filter(
            (t) =>
              (!!person.currentOrganizationId && t.organizationId === person.currentOrganizationId) ||
              t.nameRaw.toLowerCase() === (person.currentOrganizationRaw ?? '').toLowerCase(),
          )
          .first()
      : undefined;
  // the student said which role (referral ask): "PM Intern at Notion"
  let roleInput: { name: string; roleLabel?: string } | undefined;
  if (inputs.role?.trim()) {
    const m = inputs.role.trim().match(/^(.*?)\s+(?:at|@)\s+(.+)$/);
    roleInput = m ? { roleLabel: m[1]!.trim(), name: m[2]!.trim() } : { name: inputs.role.trim() };
    const known = await db.targetCompanies
      .where('userId')
      .equals(user.id)
      .filter((t) => t.nameRaw.toLowerCase() === roleInput!.name.toLowerCase())
      .first();
    if (known) tc = known;
  }
  // the posting link the student pasted (a referral ask to someone who asked for it), or one in the role line
  const postingLink = (inputs.posting ?? inputs.role ?? '')
    .match(/https?:\/\/\S+/)?.[0]
    ?.replace(/[).,]+$/, '');
  if (roleInput && postingLink)
    roleInput = {
      ...roleInput,
      roleLabel: roleInput.roleLabel?.replace(postingLink, '').trim() || undefined,
      name: roleInput.name.replace(postingLink, '').trim(),
    };
  let target = s?.payload.target as DraftContext['target'] | undefined;
  if (!target && inputs.target?.trim()) {
    const parsed = parseTargetLine(inputs.target);
    const known = (await peopleNow(user.id)).list.find(
      (p) => p.displayName.toLowerCase() === parsed.name.toLowerCase(),
    );
    target = known
      ? { name: known.displayName, title: known.currentTitle, org: known.currentOrganizationRaw }
      : parsed;
  }
  if (target && !target.firstName) target = { ...target, firstName: target.name.split(' ')[0] };
  // real free windows from the student's calendar, in their timezone, on different days and times
  const busy = events.map((e) => ({
    startIso: e.startAt,
    endIso: e.endAt,
    status: e.status,
    withPerson: e.attendeePersonIds?.includes(person.id) || undefined,
  }));
  // a meeting with them already on the calendar and still ahead (a reply never proposes new times over it)
  const upcomingAt = events
    .filter(
      (e) =>
        e.status !== 'cancelled' &&
        e.attendeePersonIds?.includes(person.id) &&
        new Date(e.startAt).getTime() > now.getTime(),
    )
    .sort((a, b) => a.startAt.localeCompare(b.startAt))[0]?.startAt;
  // "send me a couple of times next week" is answered with times next week, not tomorrow
  const notBefore = earliestFor(
    thread?.lastInboundBody,
    thread?.lastInboundAt ? new Date(thread.lastInboundAt) : now,
    user.timezone,
  );
  // a bump to someone who has answered is written as the scheduling reply, so it needs the windows too
  const windows =
    (kind === 'schedule' || kind === 'reply' || kind === 'bump') && (await calendarKnown(user.id))
      ? proposeWindows(busy, now, user.timezone, { seed: person.id, notBefore })
      : undefined;
  const warm = chat?.warmUp ? warmUpProgress(chat.warmUp, now, user.timezone) : undefined;
  const warmUpNote = chat?.warmUp?.actions.find((a) => a.doneAt && a.note)?.note;
  const commentedOnPost =
    !warmUpNote && !!chat?.warmUp?.actions.some((a) => a.kind === 'comment_post' && a.doneAt);
  // when the conversation happened: the calendar event if there is one, otherwise when the chat was completed
  const meetingEvent = chat?.scheduledEventId
    ? events.find((e) => e.id === chat.scheduledEventId)
    : undefined;
  const meetingAt =
    meetingEvent && new Date(meetingEvent.startAt) <= now ? meetingEvent.startAt : chat?.completedAt;
  // previous employer: the most recent non-current employment affiliation
  const employment = affiliations.filter((a) => a.kind === 'employment');
  const previous = employment
    .filter((a) => !a.isCurrent && a.nameRaw && a.nameRaw !== person.currentOrganizationRaw)
    .sort((a, b) => (b.endDate ?? b.startDate ?? '').localeCompare(a.endDate ?? a.startDate ?? ''))[0];
  // a job change on record: a current role that started in the last 120 days (a LinkedIn re-import that saw a new
  // company or title records exactly that)
  const latest = employment
    .filter((a) => a.isCurrent && a.startDate)
    .sort((a, b) => (b.startDate ?? '').localeCompare(a.startDate ?? ''))[0];
  // the role it replaced: closed the day the new one opened (a re-import), so a same-company title change is not a "move"
  const replaced = latest?.startDate
    ? employment.find(
        (a) => !a.isCurrent && a.endDate && a.endDate.slice(0, 10) === latest.startDate!.slice(0, 10),
      )
    : undefined;
  // a LinkedIn re-import dates a change by when Orbit saw it, so it is news only if the company changed or the title
  // did in earnest (a new level or function), never for a team added or a title written another way
  const realChange =
    latest?.source !== 'linkedin_csv' ||
    (!!replaced &&
      (normalizeCompany(replaced.nameRaw) !== normalizeCompany(latest.nameRaw) ||
        titleChangedMeaningfully(replaced.title, latest.title)));
  const newAffiliation =
    latest?.startDate && realChange && now.getTime() - new Date(latest.startDate).getTime() <= 120 * DAY
      ? {
          title: latest.title,
          org: latest.nameRaw,
          since: latest.startDate,
          previousOrg: replaced?.nameRaw,
          // a LinkedIn re-import dates the change by when Orbit saw it, not when it happened
          observed: latest.source === 'linkedin_csv' || undefined,
        }
      : undefined;
  // referrer: on the chat, or the person who received an intro request for this person
  let referrerName = chat?.referrerName;
  let referrer = chat?.referrerPersonId ? await db.people.get(chat.referrerPersonId) : undefined;
  if (!referrerName && referrer) referrerName = referrer.firstName;
  if (!referrerName && kind === 'outreach') {
    referrer = await findReferrerFor(user.id, person);
    referrerName = referrer?.firstName;
  }
  // who the referrer is, so the recipient can place them: a colleague at their firm, or the student's own tie
  const referrerTie = referrer ? referrerTieFor(referrer, person) : undefined;
  // openings used for the same company in the last 30 days (avoid repeating ourselves across a team), and the
  // people there the student has already spoken with (a recruiter email names them)
  const sameOrg = person.currentOrganizationRaw
    ? (await peopleNow(user.id)).list.filter(
        (p) =>
          p.id !== person.id &&
          (p.currentOrganizationRaw ?? '').toLowerCase() === person.currentOrganizationRaw!.toLowerCase(),
      )
    : [];
  const recentOpenings: string[] = [];
  const sameOrgContacts: { name: string; title?: string }[] = [];
  for (const p of sameOrg) {
    const rows = await db.outbound.where('personId').equals(p.id).toArray();
    // only sentences the student actually wrote: never a bracketed prompt or a bare sign-off
    for (const r of rows)
      if (
        r.opening &&
        !/\[|\]/.test(r.opening) &&
        r.opening.split(/\s+/).length >= 3 &&
        now.getTime() - new Date(r.sentAt ?? r.createdAt).getTime() < 30 * DAY
      )
        recentOpenings.push(r.opening);
    const spoke = await db.chats
      .where('personId')
      .equals(p.id)
      .filter((c) => !!c.completedAt)
      .first();
    if (spoke) sameOrgContacts.push({ name: p.displayName, title: p.currentTitle });
  }
  const pastOrgs = resumeFacets
    .filter((f) => f.kind === 'experience' && f.organizationName)
    .map((f) => f.organizationName!)
    .filter((v, i, arr) => arr.indexOf(v) === i);
  const orgRoles = resumeFacets
    .filter((f) => f.kind === 'experience' && f.organizationName)
    .map((f) => ({ name: f.organizationName!, title: f.title, current: !f.endDate }));
  const reportBack = s?.payload.reportBack as DraftContext['reportBack'] | undefined;
  const userConnection = inputs.connection?.trim();
  // facts a research brief wrote reach a draft only as its opener chip (researchOpener below), never through the
  // template's own fact picking, which words facts as notes the student took
  const factList: PersonFact[] = facts
    .filter((f) => f.sourceTable !== 'dossiers')
    .sort((a, b) => (b.occurredAt ?? '').localeCompare(a.occurredAt ?? ''))
    .slice(0, 15);
  // the top opener of a brief the student ran on them, fully supported by its source, for a first message
  const researchOpener = kind === 'outreach' ? (await researchOpeners(person.id))[0]?.text : undefined;
  if (userConnection && !factList.some((f) => f.type === 'connection' && f.text === userConnection))
    factList.unshift({
      id: `input-connection`,
      userId: user.id,
      personId: person.id,
      type: 'connection',
      text: userConnection,
      sourceTable: 'input',
      sourceId: 'input',
      confidence: 1,
      createdAt: now.toISOString(),
    });
  return {
    user: {
      firstName: user.firstName,
      lastName: user.lastName,
      fullName: user.fullName,
      school: user.school,
      gradYear: user.graduationYear,
      degree: user.degree,
      majors: user.majors,
      cycleLabel: goals?.cycleLabel ?? '',
      targetFunctions: goals?.targetFunctions ?? [],
      oneLiner: oneLinerFor(user, summary),
      credibility: credibilityLine(resumeFacets),
      // in their own words (plan 24): how to introduce them, what they are going for, their rules
      ...pickWords(goals),
      ...(goal
        ? {
            goal: goal.kind,
            goalText: [goal.title, goal.description].filter(Boolean).join('. '),
            ...(typeof goal.criteria.playbook === 'string' ? { goalBrief: goal.criteria.playbook } : {}),
          }
        : {}),
      ...(remembered.length ? { remembered } : {}),
      ...(rememberedAboutThem.length ? { rememberedAboutThem } : {}),
      // the newest part of the student's own notes on them: what was said on the last call is at the end
      ...(person.notes?.trim() ? { notesAboutThem: person.notes.trim().slice(-NOTES_FOR_DRAFT) } : {}),
      schedulingLink: settings?.schedulingLink,
      timezone: user.timezone,
      pastOrgs,
      orgRoles,
    },
    // plan 29 §B2.4: what Orbit learned from the student's edits, the notes in force, shapes every draft
    styleCard: withVoiceNotes(
      style?.card ?? defaultStyleCard(settings?.tonePreset ?? 'warm', user.firstName),
      // the ones about this person or this channel hold here as much as the ones that hold everywhere
      [
        ...(settings?.voiceNotes ?? []).filter((n) => !isScoped(n)),
        ...scopedNotes(settings?.voiceNotes, { personId: person.id, channel }).map((n) => ({
          ...n,
          scope: undefined,
        })),
      ],
    ),
    person: {
      firstName: person.firstName,
      lastName: person.lastName,
      fullName: person.displayName,
      title: person.currentTitle,
      org: person.currentOrganizationRaw,
      orgIndustry: org?.industry,
      // where they are, when the place they list says so: a time is then said without a zone to someone in the student's
      ...(zoneFromPlace(person.location) ? { timezone: zoneFromPlace(person.location) } : {}),
      isAlumni: person.isAlumni,
      relationshipType: person.relationshipType,
      strength: person.strength,
      // LinkedIn lets the student write to them: a connection, or a conversation already open with them, whatever
      // their degree (the one rule, core linkedin/reach.ts). Only a real connection has a date
      linkedinConnected: await messageableOnLinkedIn(person),
      linkedinConnectedAt: person.linkedinConnectedOn,
      previousOrg: previous?.nameRaw,
      previousTitle: previous?.title,
      headline: person.headline,
    },
    facts: factList,
    kind,
    channel,
    bumpNumber: (chat?.bumpCount ?? 0) + 1,
    proposedWindows: windows,
    missedProposal: s?.payload.missedProposal as DraftContext['missedProposal'],
    busy,
    thread,
    target,
    chat: chat
      ? {
          completedAt: chat.completedAt,
          meetingAt,
          stage: chat.stage,
          referrerName,
          referrerTie,
          introducedAt: chat.introducedAt,
          warmUpNote,
          warmUpDone: warm?.done,
          commentedOnPost: commentedOnPost || undefined,
          upcomingAt,
          awayUntil: chat.outOfOfficeUntil,
        }
      : referrerName
        ? { referrerName, referrerTie }
        : undefined,
    // a status-news card carries the update itself (applied, interviewing, offer); the student's own text wins
    update: inputs.update?.trim() || (s?.payload.update as string | undefined) || undefined,
    news: inputs.news?.trim() || undefined,
    answer: inputs.answer?.trim() || undefined,
    mutualName: inputs.mutual?.trim() || undefined,
    takeaway: inputs.takeaway?.trim() || undefined,
    reengage: s?.payload.reengage as DraftContext['reengage'] | undefined,
    history,
    conversation,
    promises: promises?.length ? promises : undefined,
    newAffiliation,
    researchOpener,
    targetCompany: tc
      ? {
          name: tc.nameRaw,
          // the role a pasted posting named (plan 23 §4.1), else the first role the student is going for
          roleLabel: roleInput?.roleLabel ?? tc.role ?? goals?.targetRoles[0],
          applied: tc.status === 'applied' || tc.status === 'interviewing',
          link: postingLink,
        }
      : roleInput
        ? { name: roleInput.name, roleLabel: roleInput.roleLabel, link: postingLink }
        : undefined,
    reportBack,
    sameOrgContacts,
    recentOpenings,
    seed: person.id,
    now,
  };
}

/** The words of a draft, and where they came from. */
interface Written {
  out: ReturnType<typeof generateDraft>;
  generatedBy: OutboundMessage['generatedBy'];
}

/**
 * Template first; the LLM may improve voice and specificity only if its result passes the same validator,
 * including the check that it mentions nothing (no name, company, post, mutual connection or figure) that is not in
 * the context pack or the template.
 */
async function materializeDraft(
  user: User,
  person: Person,
  kind: MessageKind,
  channel: 'gmail' | 'linkedin',
  s?: Suggestion,
  inputs: DraftInputs = {},
  chat?: CoffeeChat,
  now?: Date,
  /**
   * `model: false`: the template only, never the model (the connect composer's instant prefill). `later`: the template
   * at once, and `improve` to ask the model for its version afterwards (engine/draftLater.ts). `onText`: the model's
   * message so far, while it writes.
   */
  how: { model?: boolean; later?: boolean; onText?: (d: PartialDraft) => void } = {},
): Promise<
  Written & {
    ctx: DraftContext;
    /** only with `later`, when there is a model to ask: its version, or undefined when the template stays */
    improve?: (onText?: (d: PartialDraft) => void) => Promise<Written | undefined>;
  }
> {
  const ctx = await buildDraftContext(user, person, kind, channel, s, inputs, chat, now);
  const template = generateDraft(ctx);
  const playbook = draftPlaybookFor(ctx);
  const opts = (context: string) => ({
    kind,
    ...(stepOf(kind) === 'first' ? { maxWords: nicheWords(playbook.niche)[1] } : {}),
    facts: ctx.facts,
    allowedUrls: [ctx.user.schedulingLink ?? '', user.linkedinUrl ?? ''].filter(Boolean),
    recipientEmail: person.primaryEmail,
    recipientFirstName: person.firstName,
    recipientFullName: person.displayName,
    recentOpenings: ctx.recentOpenings,
    hadConversation: kind === 'referral_ask' ? !!(ctx.chat?.completedAt || ctx.chat?.meetingAt) : undefined,
    channel,
    context,
    asks: kind === 'schedule' || kind === 'reply' ? ctx.thread?.asksOfUser : undefined,
    neverDo: ctx.user.neverDo,
  });
  // one casing start to finish, the way the student types on this channel (engine/typing)
  const typed = async (out: Written['out']): Promise<Written['out']> => {
    if (out.needsInput.length) return out;
    const sendsOn = writtenChannel(out, channel, person);
    return {
      ...out,
      body: await inTheirTyping(user, sendsOn, out.body),
      ...(out.bodyShort ? { bodyShort: await inTheirTyping(user, sendsOn, out.bodyShort) } : {}),
    };
  };
  const improve = async (onText?: (d: PartialDraft) => void): Promise<Written | undefined> => {
    const llm = await llmDraft(ctx, template, onText).catch((e) => surfaceLlmFailure(user.id, e));
    if (!llm) return undefined;
    const grounded = `${contextText(ctx)}\n${template.subject ?? ''}\n${template.body}\n${template.bodyShort ?? ''}`;
    const issues = validateDraft(llm, opts(grounded));
    // a model draft that breaks one of the student's own never rules is not used; the template is
    if (isBlocked(issues) || issues.some((i) => i.code === 'never_do')) return undefined;
    return {
      out: await typed({ ...llm, needsInput: [], sector: template.sector, register: template.register }),
      generatedBy: 'llm',
    };
  };
  // an account's drafts are written on the server (engine/serverWords.ts); the student's own key writes where there
  // is no account
  const asks =
    how.model !== false &&
    llmEnabled('drafts') &&
    !template.needsInput.length &&
    !serverCanWrite(user, person.id);
  if (asks && !how.later) {
    const better = await improve(how.onText);
    if (better) return { ...better, ctx };
  }
  return {
    out: await typed(template),
    generatedBy: 'template',
    ctx,
    ...(asks && how.later ? { improve } : {}),
  };
}

/**
 * Where a draft goes: the chat's thread for replies, nothing for kinds that open a new thread, except outreach that
 * picks an earlier exchange with the person back up (see `history` in buildDraftContext).
 */
async function threadFor(
  kind: MessageKind,
  chat: CoffeeChat | undefined,
  ctx: Pick<DraftContext, 'thread' | 'history'>,
): Promise<{ externalThreadId?: string; inReplyTo?: string }> {
  const threadId = NEW_THREAD_KINDS.has(kind)
    ? kind === 'outreach' && ctx.thread?.inThread
      ? // the introduction thread, or an earlier exchange with them picked back up
        chat?.introducedAt
        ? chat.threadId
        : ctx.history?.threadId
      : undefined
    : chat?.threadId;
  if (!threadId) return {};
  const th = await db.threads.get(threadId);
  if (!th?.externalThreadId) return {};
  const last = (await db.messages.where('threadId').equals(threadId).sortBy('sentAt')).pop();
  return { externalThreadId: th.externalThreadId, inReplyTo: last?.headers?.['message-id'] };
}

/**
 * A reply-all on an introduction moves the introducer to bcc: their address, when Orbit knows who introduced them
 * (the chat's referrer).
 */
async function bccFor(
  out: ReturnType<typeof generateDraft>,
  chat: CoffeeChat | undefined,
): Promise<string[] | undefined> {
  if (!out.introReply || !chat?.referrerPersonId) return undefined;
  const ref = await db.people.get(chat.referrerPersonId);
  return ref?.primaryEmail ? [mailAddress(ref)!] : undefined;
}

/** The channel a draft goes out on: the one the thread called for (an email introduction is answered by email) when the person has an address for it. */
function writtenChannel(
  out: ReturnType<typeof generateDraft>,
  asked: 'gmail' | 'linkedin',
  person: Person,
): 'gmail' | 'linkedin' {
  return out.channel === 'gmail' && person.primaryEmail ? 'gmail' : asked;
}

function bodyFor(
  out: ReturnType<typeof generateDraft>,
  channel: 'gmail' | 'linkedin',
  kind: MessageKind,
  /** LinkedIn lets the student write to them (`messageableOnLinkedIn`): a connection, or an open conversation */
  connected: boolean,
): string {
  // LinkedIn: the short version for someone the student cannot write to yet; a message otherwise. What is saved then
  // goes through orbitWords (connectionNote.ts): a draft that goes as a connection note is at most 200 characters
  if (channel === 'linkedin' && kind === 'outreach' && out.bodyShort && !connected) return out.bodyShort;
  return out.body;
}

/**
 * The connection note Orbit writes to them, the same words a first LinkedIn draft to them would start with: the
 * template at once (`model: false`), or the model's version when there is a model and it passes the same checks.
 * `person` may be someone not saved yet (a search row): nothing is written to the database. Undefined when the note
 * still needs a line only the student can give.
 */
export async function connectionNoteDraft(
  user: User,
  person: Person,
  opts: { model?: boolean; inputs?: DraftInputs } = {},
): Promise<{ note: string; generatedBy: OutboundMessage['generatedBy'] } | undefined> {
  const { out, generatedBy } = await materializeDraft(
    user,
    person,
    'outreach',
    'linkedin',
    undefined,
    opts.inputs ?? {},
    undefined,
    undefined,
    { model: opts.model },
  );
  if (out.needsInput.length) return undefined;
  return { note: bodyFor(out, 'linkedin', 'outreach', false), generatedBy };
}

export async function draftForSuggestion(
  user: User,
  s: Suggestion,
  now = new Date(),
  /** the last touch on the words before they are saved, the template's and the model's alike (an intro ask's note) */
  shape?: (body: string, draft: OutboundMessage) => Promise<string>,
): Promise<OutboundMessage | undefined> {
  const asked = DRAFT_KIND[s.kind];
  if (!asked || !s.personId) return undefined;
  const person = await db.people.get(s.personId);
  if (!person) return undefined;
  // an answer to a LinkedIn message goes back on LinkedIn, where they wrote
  const answering = s.payload.inReplyTo ? await db.messages.get(s.payload.inReplyTo as string) : undefined;
  const onLinkedIn = answering?.channel === 'linkedin';
  const asked0Channel: 'gmail' | 'linkedin' = onLinkedIn
    ? 'linkedin'
    : ((s.payload.channel as 'gmail' | 'linkedin' | undefined) ??
      (person.primaryEmail ? 'gmail' : 'linkedin'));
  const { out, generatedBy, ctx, improve } = await materializeDraft(
    user,
    person,
    asked,
    asked0Channel,
    s,
    {},
    undefined,
    now,
    { later: true },
  );
  // the kind the thread called for (a bump to someone who answered is the scheduling reply), and the channel (an
  // introduction made by email is answered on it)
  const kind = out.kind ?? asked;
  const channel = onLinkedIn ? 'linkedin' : writtenChannel(out, asked0Channel, person);
  const chat = s.chatId && kind !== 'report_back' ? await db.chats.get(s.chatId) : undefined;
  const { externalThreadId, inReplyTo } = channel === 'linkedin' ? {} : await threadFor(kind, chat, ctx);
  const connected = await messageableOnLinkedIn(person);
  const wordsOf = async (w: Written) =>
    orbitWords(bodyFor(w.out, channel, kind, connected), { channel }, person, kind);
  const words = await wordsOf({ out, generatedBy });
  // a reply in an existing thread keeps the thread's subject; anything else carries the subject the template
  // wrote for its kind (never a generic "Quick question" on a check-in or a thank-you)
  const ownSubject = !(externalThreadId && kind !== 'outreach');
  const msg: OutboundMessage = {
    id: newId('out'),
    userId: user.id,
    personId: person.id,
    chatId: chat?.id,
    suggestionId: s.id,
    channel,
    kind,
    bccEmails: await bccFor(out, chat),
    externalThreadId,
    inReplyToMessageId: inReplyTo,
    toEmail: mailAddress(person),
    toLinkedinUrl: person.linkedinUrl,
    subject: ownSubject ? out.subject : undefined,
    bodyDraft: words.body,
    status: 'draft',
    generatedBy,
    claims: out.claims,
    needsInput: out.needsInput.length ? out.needsInput : undefined,
    opening: out.opening,
    holdUntil: out.holdUntil,
    ...standIn(user, person.id),
    createdAt: now.toISOString(),
  };
  // an intro ask never points to a note that is not in it, whoever wrote the words (core drafts/introAsk.ts): the
  // template's own note is kept through the model's version, and a pointer with no note to follow is taken out
  const templateNote = kind === 'intro_request' ? noteIn(msg.bodyDraft) : undefined;
  const settle =
    shape ?? (kind === 'intro_request' ? async (b: string) => settleIntroAsk(b, templateNote) : undefined);
  if (settle) msg.bodyDraft = await settle(msg.bodyDraft, msg);
  const withFile = await withKeptResume(user.id, msg);
  await db.outbound.add(withFile);
  await keepFullForAfterAccept(person.id, msg.id, words.full);
  await db.suggestions.update(s.id, { outboundMessageId: msg.id });
  // the request a warm-up ends with: its follow-up is kept with it by default, naming what the warm-up learned
  const keepFollowUp = async (body: string) => {
    if (channel === 'linkedin' && kind === 'outreach' && chat?.warmUp && !person.linkedinConnectedOn)
      await (await import('./warmupSend'))
        .keepWarmUpFollowUp(person, chat, { id: msg.id, body })
        .catch(() => undefined);
  };
  await keepFollowUp(msg.bodyDraft);
  // the card has its draft now; the model's version takes its place when it is written
  if (improve)
    improveSaved(user, withFile, improve, connected, async (w) => {
      const better = await wordsOf(w);
      const bodyDraft = settle ? await settle(better.body, msg) : better.body;
      return { bodyDraft, full: better.full, ...(ownSubject ? { subject: w.out.subject } : {}) };
    });
  return withFile;
}

/**
 * A message the student typed themselves in a person's Messages tab (plan 25): a draft of kind `reply` in their
 * chat, threaded like any reply (an email answers the chat's thread), with the student's words as they are. It goes
 * out through the usual approval (undo window, hand-off when Orbit cannot send it itself).
 */
export async function draftTypedMessage(
  user: User,
  personId: string,
  channel: 'gmail' | 'linkedin',
  body: string,
  now = new Date(),
): Promise<OutboundMessage | undefined> {
  const person = await db.people.get(personId);
  if (!person || person.userId !== user.id) return undefined;
  const chat = (await db.chats.where('personId').equals(personId).toArray()).find(
    (c) => c.stage !== 'archived',
  );
  const where = channel === 'gmail' ? await threadFor('reply', chat, {}) : {};
  // email with no thread to answer: a subject from their last email with the student, else a plain one
  const subject =
    channel === 'gmail' && !where.externalThreadId
      ? ((await lastSubjectWith(user.id, personId)) ?? `Following up`)
      : undefined;
  const msg: OutboundMessage = {
    id: newId('out'),
    userId: user.id,
    personId,
    chatId: chat?.id,
    channel,
    kind: 'reply',
    externalThreadId: where.externalThreadId,
    inReplyToMessageId: where.inReplyTo,
    toEmail: mailAddress(person),
    toLinkedinUrl: person.linkedinUrl,
    subject,
    bodyDraft: body,
    status: 'draft',
    generatedBy: 'template',
    createdAt: now.toISOString(),
  };
  await db.outbound.add(msg);
  return msg;
}

async function lastSubjectWith(userId: string, personId: string): Promise<string | undefined> {
  const threads = (await threadsWith(userId, [personId])).filter(
    (t) => t.channel !== 'linkedin' && !!t.subject,
  );
  const last = threads.sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''))[0]
    ?.subject;
  return last ? `Re: ${last.replace(/^\s*(re|fwd?)\s*:\s*/i, '')}` : undefined;
}

export async function draftMessage(
  user: User,
  personId: string,
  asked: MessageKind,
  channel: 'gmail' | 'linkedin',
  /** the chat to write in; undefined finds the person's chat; null drafts outside any chat (a fresh first message) */
  chatId?: string | null,
  inputs: DraftInputs = {},
  /** `unattended`: nobody is looking, so the words are written when it is opened */
  how: { unattended?: boolean } = {},
): Promise<OutboundMessage> {
  const person = (await db.people.get(personId))!;
  const chat = chatId
    ? await db.chats.get(chatId)
    : chatId === null
      ? undefined
      : await db.chats
          .where('personId')
          .equals(personId)
          .filter((c) => c.stage !== 'archived')
          .first();
  const { out, generatedBy, ctx, improve } = await materializeDraft(
    user,
    person,
    asked,
    channel,
    undefined,
    inputs,
    chat,
    undefined,
    { later: true },
  );
  const kind = out.kind ?? asked;
  const written = writtenChannel(out, channel, person);
  const where = await threadFor(kind, chat, ctx);
  // a goal other than recruiting writes in its own register (plan 16 §7.3)
  const forGoal = await goalRegisterDraft(user, person, kind, written, chat?.goalId);
  // plan 38 §G: the person's group may have its own words for this (an interested reply, a follow-up)
  const grouped =
    written === 'gmail'
      ? await import('./funnels').then((f) => f.funnelWordsForDraft(user, person, kind, chat))
      : undefined;
  const connected = await messageableOnLinkedIn(person);
  const words = grouped
    ? { body: grouped }
    : await orbitWords(
        forGoal ? forGoal.body : bodyFor(out, written, kind, connected),
        { channel: written },
        person,
        kind,
      );
  // an intro ask never points to a note that is not in it, whoever wrote the words (core drafts/introAsk.ts)
  const templateNote = kind === 'intro_request' ? noteIn(words.body) : undefined;
  const settle = (b: string) => (kind === 'intro_request' ? settleIntroAsk(b, templateNote) : b);
  const msg: OutboundMessage = {
    id: newId('out'),
    userId: user.id,
    personId,
    chatId: chat?.id,
    ...(forGoal || chat?.goalId ? { goalId: forGoal?.goalId ?? chat?.goalId } : {}),
    channel: written,
    kind,
    bccEmails: await bccFor(out, chat),
    externalThreadId: where.externalThreadId,
    inReplyToMessageId: where.inReplyTo,
    toEmail: mailAddress(person),
    toLinkedinUrl: person.linkedinUrl,
    subject: forGoal ? (written === 'gmail' ? forGoal.subject : undefined) : out.subject,
    bodyDraft: settle(words.body),
    status: 'draft',
    generatedBy: grouped || forGoal ? 'template' : generatedBy,
    claims: forGoal || grouped ? undefined : out.claims,
    needsInput: !forGoal && !grouped && out.needsInput.length ? out.needsInput : undefined,
    opening: out.opening,
    holdUntil: out.holdUntil,
    // the group's own words are never the writer's to change
    ...(grouped ? {} : standIn(user, personId)),
    createdAt: new Date().toISOString(),
  };
  const withFile = await withKeptResume(user.id, msg);
  await db.outbound.add(withFile);
  await keepFullForAfterAccept(personId, msg.id, 'full' in words ? words.full : undefined);
  // the editor opens on this now; the model's version takes its place when it is written (words of the group's or the
  // goal's own are never the model's to change)
  if (improve && !grouped && !forGoal)
    improveSaved(user, withFile, improve, connected, async (w) => {
      const better = await orbitWords(
        bodyFor(w.out, written, kind, connected),
        { channel: written },
        person,
        kind,
      );
      return { bodyDraft: settle(better.body), full: better.full, subject: w.out.subject };
    });
  // the student asked for this one: the server starts on it now
  if (!how.unattended && withFile.placeholder) writeOnServer(user, withFile, { inputs });
  return withFile;
}

/** An account's draft holds the template until it is opened (engine/serverWords.ts). */
const standIn = (user: User, personId: string): Pick<OutboundMessage, 'placeholder'> =>
  serverCanWrite(user, personId) ? { placeholder: true } : {};

/** Written on the server already: a loop that wants newer words marks it, and it is written again when opened. */
const writtenOnServer = (d: OutboundMessage): boolean => !!d.briefVersion;

/** Words that go wrong the next day. */
const DAY_WORDS =
  /\b(today|tonight|yesterday|tomorrow|this (morning|afternoon|evening|week)|last night|(on|this|next|last) (mon|tues|wednes|thurs|fri|satur|sun)day)\b/i;

/**
 * The model's version of a draft that is already saved with the template (engine/draftLater.ts). `wordsOf` turns it
 * into what this draft would hold: the short note or the message, cut to size, with the subject when it has its own.
 */
function improveSaved(
  user: User,
  saved: OutboundMessage,
  improve: NonNullable<Awaited<ReturnType<typeof materializeDraft>>['improve']>,
  connected: boolean,
  wordsOf: (w: Written) => Promise<{ bodyDraft: string; full?: string; subject?: string }>,
): void {
  let full: string | undefined;
  writeLater(
    saved,
    async (onText) => {
      const better = await improve((d) => onText(partialBody(d, saved, connected)));
      if (!better) return undefined;
      const { full: whole, ...words } = await wordsOf(better);
      full = whole;
      const next = {
        ...words,
        generatedBy: better.generatedBy,
        claims: better.out.claims,
        opening: better.out.opening,
      };
      // the new words may now say a file is attached: the kept resume goes with them
      const withFile = await withKeptResume(user.id, { ...saved, ...next });
      return withFile.attachments === saved.attachments
        ? next
        : { ...next, attachments: withFile.attachments };
    },
    () => keepFullForAfterAccept(saved.personId, saved.id, full),
  );
}

/** What the box shows while the model writes: the note for someone they cannot write to yet, else the message. */
function partialBody(
  d: PartialDraft,
  msg: Pick<OutboundMessage, 'channel' | 'kind'>,
  connected: boolean,
): string {
  if (msg.channel === 'linkedin' && msg.kind === 'outreach' && !connected) return d.bodyShort ?? '';
  return d.body ?? '';
}

/** Kinds whose draft leans on what the student knows about the person (what was said, their news). */
export const FACT_DRAFT_KINDS = new Set<SuggestionKind>(['thank_you', 'nurture_checkin', 'ask_referral']);

/**
 * Re-draft an untouched thank-you, check-in or referral ask when the person has facts newer than the draft (the
 * notes landed after the calendar event ended, the student typed a fact in). The newest fact seen is stored on the
 * suggestion (`payload.factsAsOf`), so the same facts never cause a second re-draft. Facts the drafting itself
 * stored (a connection line, source `outbound`) do not count.
 */
export async function refreshIfFactsNewer(
  userId: string,
  s: Suggestion,
  opts: { factsJustAdded?: boolean } = {},
): Promise<boolean> {
  if (!s.personId || !s.outboundMessageId || !FACT_DRAFT_KINDS.has(s.kind)) return false;
  const draft = await db.outbound.get(s.outboundMessageId);
  if (draft?.status !== 'draft' || draft.bodyFinal) return false;
  const facts = await db.facts
    .where('personId')
    .equals(s.personId)
    .filter((f) => !f.deletedAt && f.sourceTable !== 'outbound')
    .toArray();
  const newest = facts.reduce((m, f) => (f.createdAt > m ? f.createdAt : m), '');
  // a caller that just wrote facts knows they are new even when the clock has not moved since the draft
  const seen =
    typeof s.payload?.factsAsOf === 'string'
      ? s.payload.factsAsOf
      : opts.factsJustAdded
        ? ''
        : draft.createdAt;
  if (!newest || newest <= seen) return false;
  const changed = await refreshUntouchedDraft(userId, s);
  await db.suggestions.update(s.id, { payload: { ...s.payload, factsAsOf: newest } });
  return changed;
}

/** A draft's words written again for what is known now: what `regenerateDraft` saves, and what a late read brings. */
async function wordsAgain(
  user: User,
  msg: OutboundMessage,
  person: Person,
  inputs: DraftInputs,
  now: Date,
  opts: { mine?: string; onText?: (text: string) => void } = {},
): Promise<Partial<OutboundMessage> & { bodyDraft: string }> {
  const s = msg.suggestionId ? await db.suggestions.get(msg.suggestionId) : undefined;
  const chat = msg.chatId ? await db.chats.get(msg.chatId) : undefined;
  const connected = await messageableOnLinkedIn(person);
  const { onText } = opts;
  const { out, generatedBy } = await materializeDraft(
    user,
    person,
    msg.kind,
    msg.channel as 'gmail' | 'linkedin',
    s,
    inputs,
    chat,
    now,
    onText ? { onText: (d) => onText(partialBody(d, msg, connected)) } : {},
  );
  const merged =
    opts.mine && inputs.connection?.trim() && WHY_THEM_GAP.test(opts.mine)
      ? opts.mine.replace(WHY_THEM_GAP, whyThemSentence(inputs.connection))
      : undefined;
  return {
    // the student's own subject stays when their text is kept
    subject: msg.externalThreadId || merged ? msg.subject : (out.subject ?? msg.subject),
    bodyDraft: (
      await orbitWords(
        bodyFor(out, msg.channel as 'gmail' | 'linkedin', msg.kind, connected),
        msg,
        person,
        msg.kind,
      )
    ).body,
    bodyFinal: merged,
    bodyFinalHash: undefined,
    generatedBy,
    claims: out.claims,
    needsInput: out.needsInput.length ? out.needsInput : undefined,
    opening: out.opening,
    ...(merged ? { placeholder: false } : standIn(user, person.id)),
    briefVersion: undefined,
    plan: undefined,
  };
}

/**
 * A draft that opened before Orbit knew what the person does: once the read of their profile is in (`known`), it is
 * written again from it, unless the student has typed or sent by then. It takes the place of a version already being
 * written without that, so the words on screen change once.
 */
export function redraftOnceKnown(user: User, draft: OutboundMessage, known: Promise<unknown>): void {
  if (draft.status !== 'draft' || draft.bodyFinal !== undefined) return;
  keepWords(draft.id);
  if (writeOnServer(user, draft, { after: known, again: true })) return;
  writeLater(draft, async (onText) => {
    await known;
    const [msg, person] = await Promise.all([db.outbound.get(draft.id), db.people.get(draft.personId)]);
    if (!msg || !person) return undefined;
    const words = await wordsAgain(user, msg, person, {}, new Date(), { onText });
    return words.bodyDraft === msg.bodyDraft ? undefined : words;
  });
}

/**
 * Re-draft an existing message with what the student supplied (a connection line, an update). The connection line
 * is kept as a fact on the person so later drafts (bumps, LinkedIn note) can reuse it.
 */
export async function regenerateDraft(
  user: User,
  messageId: string,
  inputs: DraftInputs,
  now = new Date(),
  /**
   * The text the student has edited. When it still holds the bracketed "Why them" gap, only that gap is filled with
   * their line and the rest of their words stay; the fresh draft becomes what "Reset to suggested" goes back to.
   */
  opts: {
    mine?: string;
    onText?: (text: string) => void;
    /** a loop asks, not the student: an account's draft is written again when it is opened */
    unattended?: boolean;
  } = {},
): Promise<OutboundMessage | undefined> {
  // a redraft takes the place of whatever is still being written for it
  keepWords(messageId);
  const msg = await db.outbound.get(messageId);
  if (!msg || msg.userId !== user.id || msg.status !== 'draft') return undefined;
  const person = await db.people.get(msg.personId);
  if (!person) return undefined;
  if (inputs.connection?.trim()) {
    const text = inputs.connection.trim().replace(/\s+/g, ' ');
    const dup = await db.facts
      .where('personId')
      .equals(person.id)
      .filter((f) => f.type === 'connection' && !f.deletedAt && f.text === text)
      .first();
    if (!dup)
      await db.facts.add({
        id: newId('f'),
        userId: user.id,
        personId: person.id,
        type: 'connection',
        text,
        sourceTable: 'outbound',
        sourceId: msg.id,
        occurredAt: now.toISOString(),
        confidence: 1,
        createdAt: now.toISOString(),
      });
  }
  if (opts.unattended && writtenOnServer(msg)) {
    await db.outbound.update(messageId, { placeholder: true });
    return { ...msg, placeholder: true };
  }
  const fromServer = async () => {
    if (opts.unattended || opts.mine || !serverCanWrite(user, person.id)) return undefined;
    const r = await askServer(user, msg, person, { inputs }, opts.onText).catch(() => undefined);
    return r?.ok
      ? { ...(await rowFor(msg, person, r.words)), bodyFinal: undefined, bodyFinalHash: undefined }
      : undefined;
  };
  const changes: Partial<OutboundMessage> & { bodyDraft: string } =
    (await fromServer()) ?? (await wordsAgain(user, msg, person, inputs, now, opts));
  // the new words may now say a file is attached: the kept resume goes with them
  const withFile = await withKeptResume(user.id, { ...msg, ...changes } as OutboundMessage);
  if (withFile.attachments !== msg.attachments) changes.attachments = withFile.attachments;
  // drafting takes a while: if the student approved it in the meantime, the approved text is theirs to keep
  const applied = await db.transaction('rw', db.outbound, async () => {
    const cur = await db.outbound.get(messageId);
    if (cur?.status !== 'draft' || cur.bodyFinal !== msg.bodyFinal) return false;
    await db.outbound.update(messageId, changes);
    return true;
  });
  if (!applied) return undefined;
  await feedback(user.id, 'edit', {
    outboundMessageId: messageId,
    reason: `input:${Object.keys(inputs).join(',')}`,
  } as never);
  return { ...msg, ...changes };
}

/**
 * Two LinkedIn profiles are two people: a "Possible duplicate" question about them, saved before both profiles were
 * known (or by an older version), is closed and its pair is never asked about again. Runs as the app opens, so what is
 * already in the student's lists is fixed too, not only what is made from now on. A second question about the same
 * pair, or one about a record already merged away, is closed the same way. So is a question about something that is
 * not a person (an organisation, an event, a system: "are National Parliamentary Debate Invitational and National
 * Parliamentary Debate Invitational the same person?"). Returns how many were closed.
 */
export async function retireTwoProfileMerges(userId: string, now = new Date()): Promise<number> {
  const open = await db.merges
    .where('userId')
    .equals(userId)
    .filter((m) => m.status === 'pending')
    .toArray();
  let closed = 0;
  // read only when a question is open: it is three whole tables, and this runs every time the app opens
  const acted = open.length ? await peopleActedOn(userId) : new Set<string>();
  // one question per pair: older versions (or two imports at once) could ask about the same two people twice
  const firstFor = new Map<string, string>();
  for (const m of [...open].sort((x, y) => x.createdAt.localeCompare(y.createdAt))) {
    const key = [m.personAId, m.personBId].sort().join('|');
    const [a, b] = await Promise.all([db.people.get(m.personAId), db.people.get(m.personBId)]);
    const repeat = firstFor.has(key);
    if (!repeat) firstFor.set(key, m.id);
    // a pair that is now one record, or a record that is gone, has nothing left to ask
    const settled = m.personAId === m.personBId || !a || !b;
    const notPeople = !settled && (isNonPerson(a, acted) || isNonPerson(b, acted));
    if (!repeat && !settled && !notPeople && !differentLinkedInProfiles(a, b)) continue;
    await db.merges.update(m.id, { status: 'stale' });
    closed++;
  }
  // a card can outlive its merge row (or point at one already closed): any open question about two profiles goes
  const cards = (await suggestionsIn(userId, 'pending', 'snoozed')).filter((s) => s.kind === 'confirm_merge');
  const stale: Suggestion[] = [];
  for (const s of cards) {
    const m = typeof s.payload.mergeId === 'string' ? await db.merges.get(s.payload.mergeId) : undefined;
    const [a, b] = await Promise.all([
      s.personId ? db.people.get(s.personId) : undefined,
      db.people.get((s.payload.otherPersonId as string | undefined) ?? m?.personBId ?? ''),
    ]);
    if (
      (a && b && differentLinkedInProfiles(a, b)) ||
      (a && isNonPerson(a, acted)) ||
      (b && isNonPerson(b, acted)) ||
      (m && m.status !== 'pending')
    )
      stale.push(s);
  }
  await retireSuggestions(stale, 'different_linkedin_profiles', now);
  // a question that is still open is not a card any more either: it waits on People, not in the brief
  const quiet = cards.filter((s) => !stale.includes(s));
  await retireSuggestions(quiet, 'duplicates_on_people_page', now);
  return closed + stale.length;
}

/**
 * Drafts saved by older versions with a blank for the student (a bracketed "Why them" or any other gap, or a line
 * Orbit asked for) are redrafted whole, so every draft is ready to send as it is. A draft the student edited keeps
 * their words unless a blank is still in them (a message with a blank can never go, so it is written again). A
 * redraft that would still have a blank is left as it was.
 */
export async function fillWhyThemGaps(user: User, now = new Date()): Promise<number> {
  const asks = (d: OutboundMessage) => (d.needsInput ?? []).some((n) => n !== 'resume' && n !== 'post');
  const gapped = (await outboundIn(user.id, 'draft')).filter((d) =>
    d.bodyFinal === undefined || d.bodyFinal === d.bodyDraft
      ? !!placeholderIn(d.bodyDraft) || asks(d)
      : !!placeholderIn(d.bodyFinal),
  );
  let changed = 0;
  for (const d of gapped) {
    const person = await db.people.get(d.personId);
    if (!person) continue;
    const s = d.suggestionId ? await db.suggestions.get(d.suggestionId) : undefined;
    const chat = d.chatId ? await db.chats.get(d.chatId) : undefined;
    const { out, generatedBy } = await materializeDraft(
      user,
      person,
      d.kind,
      d.channel as 'gmail' | 'linkedin',
      s,
      {},
      chat,
      now,
    );
    if (placeholderIn(out.body) || out.needsInput.some((n) => n !== 'resume' && n !== 'post')) continue;
    await db.outbound.update(d.id, {
      subject: d.externalThreadId ? d.subject : (out.subject ?? d.subject),
      bodyDraft: (
        await orbitWords(
          bodyFor(out, d.channel as 'gmail' | 'linkedin', d.kind, await messageableOnLinkedIn(person)),
          d,
          person,
          d.kind,
        )
      ).body,
      bodyFinal: undefined,
      bodyFinalHash: undefined,
      generatedBy,
      claims: out.claims,
      needsInput: out.needsInput.length ? out.needsInput : undefined,
      opening: out.opening,
      ...standIn(user, person.id),
    });
    changed++;
  }
  return changed;
}

/**
 * Redraft pending suggestion drafts the student has not touched when what they were drafted from has changed: notes
 * with new facts arrived after a thank-you was drafted, or the calendar changed under proposed windows. The draft
 * keeps its id; a redraft that would ask the student for something the current draft already has is not applied.
 */
export async function refreshPendingDrafts(
  user: User,
  scope: { personId?: string; kinds?: MessageKind[] } = {},
): Promise<number> {
  const pending = (await pendingSuggestions(user.id)).filter(
    (s) => !!s.outboundMessageId && (!scope.personId || s.personId === scope.personId),
  );
  let changed = 0;
  for (const s of pending) {
    const d = await db.outbound.get(s.outboundMessageId!);
    if (d?.status !== 'draft' || d.bodyFinal !== undefined) continue;
    if (scope.kinds && !scope.kinds.includes(d.kind)) continue;
    if (writtenOnServer(d)) {
      if (d.placeholder) continue;
      await db.outbound.update(d.id, { placeholder: true });
      changed++;
      continue;
    }
    const person = await db.people.get(d.personId);
    if (!person) continue;
    const chat = d.chatId ? await db.chats.get(d.chatId) : undefined;
    const { out, generatedBy } = await materializeDraft(
      user,
      person,
      d.kind,
      d.channel as 'gmail' | 'linkedin',
      s,
      {},
      chat,
    );
    const { body } = await orbitWords(
      bodyFor(out, d.channel as 'gmail' | 'linkedin', d.kind, await messageableOnLinkedIn(person)),
      d,
      person,
      d.kind,
    );
    if (body === d.bodyDraft) continue;
    if (out.needsInput.length > (d.needsInput?.length ?? 0)) continue;
    await db.outbound.update(d.id, {
      subject: d.externalThreadId ? d.subject : (out.subject ?? d.subject),
      bodyDraft: body,
      generatedBy,
      claims: out.claims,
      needsInput: out.needsInput.length ? out.needsInput : undefined,
      opening: out.opening,
    });
    changed++;
  }
  return changed;
}

/**
 * A draft says when things happened in words that depend on the day ("Thank you for making time yesterday"). On a
 * new day, a draft written on an earlier one is rewritten with today's words; a draft the student edited keeps their
 * text and only has the old day word swapped for the new one ("yesterday" becomes "on Monday").
 */
export async function refreshDatedDrafts(user: User, now = new Date()): Promise<number> {
  const tz = user.timezone || 'UTC';
  const today = todayKey(now, tz);
  const drafts = (await outboundIn(user.id, 'draft')).filter((o) => !!o.suggestionId);
  let changed = 0;
  for (const d of drafts) {
    const since = new Date(d.draftedAt ?? d.createdAt);
    if (todayKey(since, tz) === today) continue;
    const s = await db.suggestions.get(d.suggestionId!);
    if (s?.status !== 'pending') continue;
    const person = await db.people.get(d.personId);
    if (!person) continue;
    const chat = d.chatId ? await db.chats.get(d.chatId) : undefined;
    // words the server wrote hold until they name a day
    if (d.bodyFinal === undefined && writtenOnServer(d) && !DAY_WORDS.test(d.bodyDraft)) continue;
    if (d.bodyFinal === undefined) {
      const { out, generatedBy } = await materializeDraft(
        user,
        person,
        d.kind,
        d.channel as 'gmail' | 'linkedin',
        s,
        {},
        chat,
        now,
      );
      if (out.needsInput.length > (d.needsInput?.length ?? 0)) continue;
      const { body } = await orbitWords(
        bodyFor(out, d.channel as 'gmail' | 'linkedin', d.kind, await messageableOnLinkedIn(person)),
        d,
        person,
        d.kind,
      );
      await db.outbound.update(d.id, {
        draftedAt: now.toISOString(),
        ...(body === d.bodyDraft
          ? {}
          : {
              bodyDraft: body,
              subject: d.externalThreadId ? d.subject : (out.subject ?? d.subject),
              generatedBy,
              claims: out.claims,
              opening: out.opening,
              ...standIn(user, person.id),
              briefVersion: undefined,
              plan: undefined,
            }),
      });
      if (body !== d.bodyDraft) changed++;
      continue;
    }
    // edited: swap only the day word of the meeting it thanks them for
    const event = chat?.scheduledEventId ? await db.events.get(chat.scheduledEventId) : undefined;
    const meetingAt = event && new Date(event.startAt) <= now ? event.startAt : chat?.completedAt;
    const before = whenLabel(meetingAt, since, tz);
    const after = whenLabel(meetingAt, now, tz);
    let bodyFinal = d.bodyFinal;
    if (before && after && before !== after && (d.kind === 'thank_you' || d.kind === 'referral_ask')) {
      const re = new RegExp(`\\b${before.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
      bodyFinal = bodyFinal.replace(re, after);
    }
    await db.outbound.update(d.id, { draftedAt: now.toISOString(), bodyFinal });
    if (bodyFinal !== d.bodyFinal) changed++;
  }
  return changed;
}

/** How many callers have switched the immediate rule pass off (see `withoutImmediateSuggestions`). */
let immediateOff = 0;

/**
 * Runs `work` with the immediate rule pass switched off, for work whose cards are thrown away: the demo's replay of a
 * season of mail (engine/demo.ts) deletes every card it raised and writes the day's from the final state, so asking the
 * rules after each of its 200-odd steps was most of what "Try the demo" cost (SH-03).
 */
export async function withoutImmediateSuggestions<T>(work: () => Promise<T>): Promise<T> {
  immediateOff++;
  try {
    return await work();
  } finally {
    immediateOff--;
  }
}

/** ⚡ rules: run the rule engine for one chat/person right away (reply received, note ingested, event changed). */
export async function evaluateImmediateSuggestions(
  userId: string,
  scope: { chatId?: string; personId?: string },
  now = new Date(),
): Promise<void> {
  if (immediateOff) return;
  const user = await db.users.get(userId);
  if (!user?.onboardingCompletedAt) return;
  const inp = await ruleInput(userId, now, scope);
  const all = generateCandidates(inp);
  // whatever this chat's rules no longer produce is no longer true
  await revalidateSuggestions(userId, all, now, scope);
  const cands = all.filter(
    (c) =>
      [
        'thank_you',
        'schedule_propose',
        'schedule_confirm',
        'prep_brief',
        'warm_up_engage',
        'ask_referral',
        'report_back',
      ].includes(c.kind) ||
      // the reply to an email introduction is due now, not in the next morning's batch
      !!c.signals.introducedBy ||
      // and so is the first message once Orbit has finished a warm-up: it is offered when the last step has run
      !!c.signals.warmUpByOrbit ||
      // and the last step of a by-hand warm-up (the request, or the message) once its day has come, or the student
      // skipped ahead to it ("Send the request now")
      !!c.signals.warmUpSend,
  );
  const scored = selectForBrief(cands, inp.dismissCounts, 5);
  const created = await upsertSuggestions(userId, scored, now);
  for (const s of created)
    if (!s.outboundMessageId && DRAFT_KIND[s.kind]) await draftForSuggestion(user, s, now);
  await addConfirmationCards(userId, now);
}

/**
 * A proposed stage change is only a question while the chat is still where it was when Orbit proposed it, and "Did
 * Lena introduce you to Sam?" only while no introduction is recorded on the thread and Sam has no card yet.
 */
async function retireMovedOnConfirmations(userId: string, now: Date): Promise<void> {
  for (const t of await openIntroductionQuestions(userId)) {
    const reason = await staleIntroductionQuestion(t);
    if (reason) await retireIntroductionQuestion(t, reason, now);
  }
  const proposed = await db.stageEvents
    .where('userId')
    .equals(userId)
    .filter((e) => e.status === 'proposed')
    .toArray();
  for (const e of proposed) {
    const chat = await db.chats.get(e.chatId);
    if (chat && (!e.fromStage || chat.stage === e.fromStage) && chat.stage !== e.toStage) continue;
    const reason = `superseded:${chat?.stage ?? 'gone'}`;
    await db.stageEvents.update(e.id, {
      status: 'rejected',
      reason: `${e.reason}|${reason}`,
      decidedAt: now.toISOString(),
    });
    await retireSuggestions(
      await db.suggestions.where('dedupeKey').equals(`stage:${e.id}`).toArray(),
      reason,
      now,
    );
  }
}

async function addConfirmationCards(userId: string, now: Date): Promise<void> {
  await retireMovedOnConfirmations(userId, now);
  const proposed = await db.stageEvents
    .where('userId')
    .equals(userId)
    .filter((e) => e.status === 'proposed')
    .toArray();
  for (const e of proposed) {
    const chat = await db.chats.get(e.chatId);
    const person = chat ? await db.people.get(chat.personId) : undefined;
    if (!chat || !person) continue;
    await upsertSuggestions(
      userId,
      [
        {
          kind: 'confirm_stage',
          personId: person.id,
          chatId: chat.id,
          dedupeKey: `stage:${e.id}`,
          reasonText: `Looks like ${person.firstName} ${describeStage(e.toStage)}. Mark this chat as ${STAGE_LABELS[e.toStage].toLowerCase()}?`,
          signals: { confidence: e.confidence },
          payload: { stageEventId: e.id, toStage: e.toStage },
          urgency: 0.85,
          goalRelevance: 0.5,
          confidence: e.confidence ?? 0.7,
          priorityScore: 0.6,
        },
      ],
      now,
    );
  }
  for (const t of await openIntroductionQuestions(userId)) {
    const c = await introductionQuestionCandidate(t);
    if (c) await upsertSuggestions(userId, [c], now);
  }
  const merges = await db.merges
    .where('userId')
    .equals(userId)
    .filter((m) => m.status === 'pending')
    .toArray();
  const actedOn = merges.length ? await peopleActedOn(userId) : new Set<string>();
  for (const m of merges) {
    const [a, b] = await Promise.all([db.people.get(m.personAId), db.people.get(m.personBId)]);
    if (!a || !b) continue;
    // "the same person?" is never asked about something that is not a person: an organisation, an event, a system
    if (isNonPerson(a, actedOn) || isNonPerson(b, actedOn)) {
      await db.merges.update(m.id, { status: 'stale' });
      const shown = await db.suggestions.where('dedupeKey').equals(`merge:${m.id}`).toArray();
      await retireSuggestions(shown, 'not_a_person', now);
      continue;
    }
    // two LinkedIn profiles are two people: a pair asked before both profiles were known is never asked
    if (differentLinkedInProfiles(a, b)) {
      await db.merges.update(m.id, { status: 'stale' });
      const shown = await db.suggestions.where('dedupeKey').equals(`merge:${m.id}`).toArray();
      await retireSuggestions(shown, 'different_linkedin_profiles', now);
      continue;
    }
    // the question itself is never a card (not in the morning deck, not in Today, not counted): the few Orbit cannot
    // decide wait quietly on People (engine/people.ts `openDuplicateQuestions`). A card older versions made is closed.
    const shown = await db.suggestions.where('dedupeKey').equals(`merge:${m.id}`).toArray();
    await retireSuggestions(shown, 'duplicates_on_people_page', now);
  }
  const unmatched = await db.notes
    .where('userId')
    .equals(userId)
    .filter((n) => n.matchStatus === 'unmatched')
    .toArray();
  if (unmatched.length) {
    const user = await db.users.get(userId);
    for (const n of unmatched)
      await upsertSuggestions(
        userId,
        [await noteMatchCandidate({ id: userId, timezone: user?.timezone ?? 'UTC' }, n)],
        now,
      );
  }
}

/** Threads with an open "Did Lena introduce you to Sam?" question. */
function openIntroductionQuestions(userId: string) {
  return db.threads
    .where('userId')
    .equals(userId)
    .filter((t) => t.possibleIntroduction?.status === 'open')
    .toArray();
}

function describeStage(stage: string): string {
  return (
    {
      replied: 'replied',
      scheduling: 'wants to schedule',
      scheduled: 'is booked',
      completed: 'met with you',
      declined: 'declined',
      no_response: 'went quiet',
    }[stage] ?? `moved to ${stage}`
  );
}

export { briefSummaryText, isMessageSuggestion };

export async function generateBrief(user: User, kind: Brief['kind'], now = new Date()): Promise<Brief> {
  // plan 23 §4.8: the weekly recap is the week's review, kept as a brief
  if (kind === 'recap') return (await import('./weekReview')).storeWeekReview(user, now);
  const briefDate = todayKey(now, user.timezone);
  const existing = await db.briefs
    .where('[userId+kind+briefDate]')
    .equals([user.id, kind, briefDate])
    .first();
  const settings = await db.settings.get(user.id);
  await runTimedStageRules(user.id, settings?.maxBumps ?? 2, now);
  await recomputeAllStrengths(user.id, now);
  // people who only pitched the student are marked first: the rules below skip them, and their cards are put away
  await refreshColdPitches(user.id, now);
  await refreshEmptyProfiles(user.id, now);
  const inp = await ruleInput(user.id, now);
  const cands = withFirstSteps(inp, generateCandidates(inp));
  // validity pass first: nothing stale survives into (or next to) the new brief
  await revalidateSuggestions(user.id, cands, now);
  const people = inp.people;
  const selected = selectForBrief(cands, inp.dismissCounts, 7, {
    orgOf: (pid) => {
      const p = people.get(pid);
      return p?.currentOrganizationId ?? p?.currentOrganizationRaw;
    },
    quiet: isQuietDay(now, inp.settings, user.timezone),
  });
  const briefId = existing?.id ?? newId('b');
  const sugg = await upsertSuggestions(user.id, selected, now, briefId);
  // everything still true that did not make the cut is kept for the next brief instead of being lost
  const chosen = new Set(selected.map((c) => c.dedupeKey));
  const rest = cands
    .filter((c) => !chosen.has(c.dedupeKey))
    .map((c) => ({ ...c, priorityScore: scoreCandidate(c, inp.dismissCounts) }));
  // today's planned first messages beyond the brief's few cards are today's work too: listed for today and drafted,
  // so the weekly target is ready to send, not a number on a bar
  const paced = rest.filter((c) => c.kind === 'new_outreach' && c.signals.paced === true);
  const todaysFirsts = await upsertSuggestions(user.id, paced, now, briefId);
  await upsertSuggestions(
    user.id,
    rest.filter((c) => !paced.includes(c)),
    now,
    briefId,
    { deferred: true },
  );
  await addConfirmationCards(user.id, now);
  for (const s of [...sugg, ...todaysFirsts])
    if (!s.outboundMessageId && DRAFT_KIND[s.kind]) await draftForSuggestion(user, s, now);
  await refreshDatedDrafts(user, now);
  const upcoming = inp.events.filter(
    (e) =>
      e.status !== 'cancelled' &&
      e.isCoffeeChat &&
      new Date(e.startAt) > now &&
      new Date(e.startAt).getTime() - now.getTime() < 7 * DAY,
  );
  const counts = new Map<string, number>();
  for (const s of sugg) counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1);
  const peopleCount = [...inp.people.values()].filter((p) => p.isHuman && !p.hiddenAt).length;
  const summaryText =
    leadText([...sugg, ...todaysFirsts], inp.people, inp.outreachSentThisWeek > 0) ??
    briefSummaryText(counts, upcoming.length, peopleCount);
  const brief: Brief = {
    id: briefId,
    userId: user.id,
    kind,
    briefDate,
    generatedAt: now.toISOString(),
    suggestionIds: sugg.map((s) => s.id),
    summaryText,
    stats: { candidates: cands.length, shown: sugg.length, upcoming: upcoming.length },
  };
  await db.briefs.put(brief);
  if (!existing)
    await notify(
      user.id,
      'brief',
      kind === 'welcome' ? 'Your first brief is ready' : `Today: ${summaryText}`,
      undefined,
      '/inbox',
    );
  return brief;
}

export async function refreshPersonSummary(user: User, personId: string): Promise<void> {
  const person = await db.people.get(personId);
  if (!person) return;
  const facts = (await db.facts.where('personId').equals(personId).toArray()).filter((f) => !f.deletedAt);
  const allTps = (await db.touchpoints.where('personId').equals(personId).toArray()).sort((a, b) =>
    b.occurredAt.localeCompare(a.occurredAt),
  );
  const tps = allTps.slice(0, 10);
  const goals = await db.goals.get(user.id);
  let summary: string | undefined;
  let talkingPoints: string[] | undefined;
  if (hasLlm() && (facts.length || tps.length)) {
    const r = await llmSummary(
      person.displayName,
      facts.map((f) => ({ type: f.type, text: f.text })),
      tps.map((t) => `${t.occurredAt.slice(0, 10)}: ${t.summary ?? t.kind}`),
      goals?.cycleLabel ?? '',
    ).catch((e) => surfaceLlmFailure(user.id, e));
    if (r) {
      summary = r.summary;
      talkingPoints = r.talkingPoints;
    }
  }
  if (!summary) {
    const t = personSummary({ user, person, facts, touchpoints: allTps, now: new Date() });
    summary = t.summary;
    talkingPoints = t.talkingPoints;
  }
  await db.people.update(personId, { summary, summaryUpdatedAt: new Date().toISOString(), talkingPoints });
}

/** A cold LinkedIn-only contact gets a warm-up, two days at most, before the connection request (docs/pacing.md). */
export function needsWarmUp(
  person: Pick<Person, 'strength' | 'linkedinSlug'>,
  channel: 'gmail' | 'linkedin',
  warmUpEnabled: boolean,
  /** they are in the student's own club or at their job now (`sharesOrgNow`): no warm-up for someone you see */
  sharedOrgNow = false,
): boolean {
  return (
    person.strength < 0.2 && channel === 'linkedin' && !!person.linkedinSlug && warmUpEnabled && !sharedOrgNow
  );
}

/**
 * Whether a first message to this person starts with a warm-up: a stranger known only from LinkedIn, with warm-ups
 * on, who is not at the student's own club or job and whom nobody pointed the student to.
 */
export async function startsWithWarmUp(
  user: Pick<User, 'id'>,
  personId: string,
  channel: 'gmail' | 'linkedin' = 'linkedin',
): Promise<boolean> {
  const person = await db.people.get(personId);
  if (!person) return false;
  const settings = await db.settings.get(user.id);
  return (
    needsWarmUp(
      person,
      channel,
      settings?.warmUpEnabled ?? true,
      sharesOrgNow(person, await currentResumeFacets(user.id)),
    ) &&
    !(await talkedOnLinkedIn(person)) &&
    !(await findReferrerFor(user.id, person))
  );
}

export async function startWarmUpOrOutreach(
  user: User,
  personId: string,
  channel: 'gmail' | 'linkedin',
  source: CoffeeChat['source'] = 'manual',
  opts: {
    skipWarmUp?: boolean;
    /**
     * the plan of a warm-up Orbit runs (engine/warmupAuto.ts): the chat goes to Warming up with this plan, whoever
     * the person is, and a manual plan already under way is replaced by it
     */
    plan?: WarmUpPlan;
  } = {},
): Promise<{ chat?: CoffeeChat; draft?: OutboundMessage }> {
  const person = (await db.people.get(personId))!;
  const now = new Date();
  let chat = await db.chats
    .where('personId')
    .equals(personId)
    .filter((c) => !['declined', 'no_response', 'archived'].includes(c.stage))
    .first();
  // a person someone pointed the student to is written to now, naming who suggested it: no warm-up
  const cold = !!opts.plan || (!opts.skipWarmUp && (await startsWithWarmUp(user, personId, channel)));
  // how a by-hand warm-up ends: the connection request, or a message to someone they can already write to
  const needsRequest =
    cold && !opts.plan ? await (await import('./warmupSend')).personNeedsRequest(personId) : true;
  const planFor = () =>
    opts.plan ?? buildWarmUpPlan(person.linkedinSlug!, now, user.timezone, { needsRequest });
  // a first message the student already started for this person is the one they continue: a second click (or a page
  // that asks again while the first draft is still being written) never makes a second copy
  const started = await unsentDraftOf(personId, 'outreach');
  // Looking at a first draft is not starting a chat: the chat (and its Pipeline card) is opened when the message is
  // approved and sent (openChatForOutreach). Only a warm-up, which has steps to track, opens one right away.
  if (!chat && !cold) {
    await retireFirstMessageCards(user.id, personId, now, true);
    if (started) return { draft: started };
    // null: an old declined or silent chat is not the context for a fresh first message
    const draft = await draftMessage(user, personId, 'outreach', channel, null);
    return { draft };
  }
  // a card at To contact (Add a person) that a warm-up now starts on: the same card moves to Warming up
  if (chat && chat.stage === 'warming' && opts.plan) {
    // a manual warm-up handed to Orbit: the same card, with Orbit's plan in place of the reminders
    await db.chats.update(chat.id, { warmUp: opts.plan, updatedAt: now.toISOString() });
    chat = { ...chat, warmUp: opts.plan };
  }
  if (chat && chat.stage === 'identified' && cold) {
    const warmUp = planFor();
    await db.chats.update(chat.id, {
      stage: 'warming',
      stageEnteredAt: now.toISOString(),
      warmUp,
      outreachChannel: channel,
      updatedAt: now.toISOString(),
    });
    await db.stageEvents.add({
      id: newId('se'),
      userId: user.id,
      chatId: chat.id,
      fromStage: 'identified',
      toStage: 'warming',
      status: 'applied',
      actor: 'user',
      reason: 'warmup:started',
      createdAt: now.toISOString(),
      decidedAt: now.toISOString(),
    });
    chat = { ...chat, stage: 'warming', warmUp };
  }
  if (!chat) {
    const referrer = await findReferrerFor(user.id, person);
    chat = {
      id: newId('c'),
      userId: user.id,
      personId,
      organizationId: person.currentOrganizationId,
      stage: cold ? 'warming' : 'identified',
      stageEnteredAt: now.toISOString(),
      source,
      goalTags: [],
      outreachChannel: channel,
      bumpCount: 0,
      priority: 2,
      warmUp: cold ? planFor() : undefined,
      referrerPersonId: referrer?.id,
      referrerName: referrer?.firstName,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    await db.chats.add(chat);
    await db.stageEvents.add({
      id: newId('se'),
      userId: user.id,
      chatId: chat.id,
      toStage: chat.stage,
      status: 'applied',
      actor: 'user',
      reason: cold ? 'warmup:started' : 'user:start',
      createdAt: now.toISOString(),
      decidedAt: now.toISOString(),
    });
  }
  await db.recommendations.where('personId').equals(personId).modify({ status: 'converted' });
  await retireFirstMessageCards(user.id, personId, now, !(chat.stage === 'warming' && !opts.skipWarmUp));
  if (chat.stage === 'warming' && !opts.skipWarmUp) {
    await evaluateImmediateSuggestions(user.id, { chatId: chat.id, personId }, now);
    return { chat };
  }
  if (started) return { chat, draft: started };
  const draft = await draftMessage(user, personId, 'outreach', channel, chat.id);
  return { chat, draft };
}

/** The newest message of this kind the student started for a person and has not sent or discarded. */
export async function unsentDraftOf(
  personId: string,
  kind: MessageKind,
): Promise<OutboundMessage | undefined> {
  const all = await db.outbound
    .where('personId')
    .equals(personId)
    .filter((m) => m.kind === kind && m.status === 'draft')
    .toArray();
  return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}

/** A "First message" card for this person is answered by what was just started (a warm-up or the draft). */
async function retireFirstMessageCards(
  userId: string,
  personId: string,
  now: Date,
  /** a first message is being opened now: the card's draft is the one it continues */
  keepDraft: boolean,
): Promise<void> {
  const cards = await db.suggestions
    .where('personId')
    .equals(personId)
    .filter((x) => x.userId === userId && x.kind === 'new_outreach' && x.status === 'pending')
    .toArray();
  // the card's draft becomes a started draft (edits and all) instead of being cancelled with the card when it is the
  // message being opened, or when the student already wrote in it; an untouched one goes with the card (a warm-up)
  for (const c of cards) {
    if (!c.outboundMessageId) continue;
    const draft = await db.outbound.get(c.outboundMessageId);
    if (draft?.status !== 'draft' || (!keepDraft && !draft.bodyFinal)) continue;
    await db.outbound.update(draft.id, { suggestionId: undefined });
    await db.suggestions.update(c.id, { outboundMessageId: undefined });
    c.outboundMessageId = undefined;
  }
  if (cards.length) await retireSuggestions(cards, 'superseded:started', now);
}

export async function markWarmUpAction(
  userId: string,
  chatId: string,
  actionId: string,
  done: boolean,
  note?: string,
): Promise<void> {
  const chat = await db.chats.get(chatId);
  if (!chat?.warmUp) return;
  // a warm-up Orbit is running: its steps are marked by the run (engine/warmupMirror.ts), never by hand
  if (chat.warmUp.auto?.status === 'running') return;
  const current = chat.warmUp.actions.find((a) => a.id === actionId);
  if (!current) return;
  // a second click on Done (or Skip) changes nothing: no duplicate touchpoint, no second feedback row
  if (done ? !!current.doneAt : !!current.skippedAt || !!current.doneAt) return;
  const now = new Date().toISOString();
  const actions = chat.warmUp.actions.map((a) =>
    a.id === actionId
      ? {
          ...a,
          doneAt: done ? now : a.doneAt,
          skippedAt: done ? a.skippedAt : now,
          note: note?.trim() ? note.trim() : a.note,
        }
      : a,
  );
  await db.chats.update(chatId, { warmUp: { ...chat.warmUp, actions }, updatedAt: now });
  if (done) {
    await addTouchpoint({
      userId,
      personId: chat.personId,
      kind: 'linkedin_engaged',
      occurredAt: now,
      refTable: 'warmup',
      refId: `${chatId}:${actionId}`,
      summary: note?.trim()
        ? `Engaged with their post: ${note.trim().slice(0, 80)}`
        : 'Engaged with their LinkedIn activity',
      weight: 0.15,
    });
  }
  await feedback(userId, done ? 'warmup_done' : 'warmup_skip', {
    refTable: 'chats',
    refId: chatId,
    reason: actionId,
  });
  await db.suggestions
    .where('dedupeKey')
    .equals(`warm:${chatId}:${actionId}`)
    .modify({ status: 'done', decidedAt: now });
  const user = await db.users.get(userId);
  if (user) await evaluateImmediateSuggestions(userId, { chatId, personId: chat.personId });
}

/**
 * Rank the student's own network for Discover and the first-message cards: continuous fit and reach (core
 * recommendPeople), learning from who they wrote to (people who replied count double) and from the cards they turned
 * down. `batchSize` people are added per run (10 by default; Discover asks for more, since its feed mixes them in).
 *
 * Discover's Refresh passes `exclude` (the people on screen, who are about to move out) and `floor` (the Match and
 * rank a network card needs to be shown, DISCOVER_MIN_MATCH and DISCOVER_MIN_SCORE): the batch is then drawn from
 * people who clear it. Without the floor the batch was the next best by rank, often all below it: written as new,
 * shown to nobody, and kept out of every Refresh for two weeks, so Refresh said "nobody new" with plenty left.
 */
export async function recommendationsRefresh(
  user: User,
  now = new Date(),
  opts: { batchSize?: number; exclude?: Iterable<string>; floor?: { match: number; score: number } } = {},
): Promise<number> {
  const [goals, targetCompanies, resumeFacets, people, chats, existing, signals, touches] = await Promise.all(
    [
      db.goals.get(user.id),
      db.targetCompanies.where('userId').equals(user.id).toArray(),
      currentResumeFacets(user.id),
      peopleNow(user.id).then((x) => x.list),
      db.chats.where('userId').equals(user.id).toArray(),
      db.recommendations.where('userId').equals(user.id).toArray(),
      loadDiscoverSignals(user.id),
      db.touchpoints.where('userId').equals(user.id).toArray(),
    ],
  );
  if (!goals) return 0;
  const { g } = await buildReachGraph(user.id);
  const recent = new Set(
    existing
      .filter(
        (r) =>
          r.status === 'dismissed' ||
          (r.status === 'new' && now.getTime() - new Date(r.batchDate).getTime() < 14 * DAY) ||
          // moved out by a Refresh: a new set means new people, so these wait two weeks
          (!!r.rotatedAt && now.getTime() - new Date(r.rotatedAt).getTime() < 14 * DAY),
      )
      .map((r) => r.personId),
  );
  for (const id of opts.exclude ?? []) recent.add(id);
  // everyone in the network is scored: a stretch at a time, so Discover answers while it runs
  const ranked = await sliced(
    recommendSteps({
      userId: user.id,
      user: {
        school: user.school,
        majors: user.majors,
        gradYear: user.graduationYear,
        currentCity: user.currentCity,
        homeCity: user.homeCity,
      },
      goals,
      targetCompanies,
      resumeFacets,
      people,
      chats,
      pathStrength: (id) => bestPathStrength(g, id),
      recentlyRecommended: recent,
      now,
      // with a floor, everyone is ranked and the batch is cut after it (the order, alumni and per-company caps kept)
      batchSize: opts.floor ? Number.MAX_SAFE_INTEGER : opts.batchSize,
      outreach: signals.outreach,
      dismissed: signals.dismissed,
      // written to lately with no answer yet: not suggested again
      contacted: waitingSet(touches, now),
    }),
  );
  const floor = opts.floor;
  const recs = floor
    ? ranked.filter((r) => r.fitScore >= floor.match && r.score >= floor.score).slice(0, opts.batchSize ?? 10)
    : ranked;
  const named = new Map(people.map((p) => [p.id, p]));
  // a way in found after ranking raises the reply odds, and the rank with them
  const lift = (r: (typeof recs)[number], by: number) => {
    r.responsePrior = liftOdds(r.responsePrior, by);
    r.score = rankScore({
      match: r.fitScore,
      reach: r.reachScore,
      odds: r.responsePrior,
      initialName: cleanName(named.get(r.personId)?.displayName).quality === 'initial',
    });
  };
  const fresh: typeof recs = [];
  const pace = pacer();
  for (const r of recs) {
    if (pace.due()) await pace.rest();
    r.bestPath = undefined;
    // someone the student met pointed them at this person: that comes first, and no warm-up is needed
    const person = named.get(r.personId);
    const referrer = person ? await findReferrerFor(user.id, person) : undefined;
    if (referrer && !r.reasons.some((x) => x.code === 'referred')) {
      r.reasons.unshift({ code: 'referred', text: `${referrer.firstName} suggested you get in touch` });
      lift(r, 1.5);
    }
    // "Reachable through someone you know" names who: the first person on the best route, who could introduce them
    const via = r.reasons.find((x) => x.code === 'path');
    if (via) {
      const route = reachPersonIn(g, r.personId, 1)[0];
      const introducer = route && route.hops.length >= 2 ? named.get(route.hops[0]!.toId) : undefined;
      if (introducer) {
        r.bestPath = route;
        via.text = `${introducer.firstName} knows them and could introduce you`;
        lift(r, 1.0);
      }
    }
    const prev = existing.find((e) => e.personId === r.personId && e.status === 'saved');
    if (prev) continue;
    fresh.push(r);
  }
  // one write for the whole list: written one person at a time (each removed, then put back), the list changed
  // dozens of times while Discover was open, and every change restarted what the page reads for its network cards,
  // so the network section stayed empty until the refresh ended
  if (fresh.length)
    await db.transaction('rw', db.recommendations, async () => {
      const ids = new Set(fresh.map((r) => r.personId));
      await db.recommendations
        .where('personId')
        .anyOf([...ids])
        .filter((e) => e.status === 'new')
        .delete();
      await db.recommendations.bulkPut(fresh);
    });
  return recs.length;
}
