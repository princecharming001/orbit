import type {
  Brief,
  CalendarEvent,
  CoffeeChat,
  EmailMessage,
  OutboundMessage,
  Person,
  Suggestion,
} from '@orbit/core';
import { FIRST_TOUCH_KINDS, keptOutOfSuggestions } from '@orbit/core';
import { db } from '../db/schema';
import { briefSummaryText, isMessageSuggestion } from './cardWords';
import { leadText } from './firstStep';

const DAY = 86_400_000;

/**
 * The kinds of card autopilot raised (an offer to send a kind on its own, the breaker, tomorrow's batch, the plan's
 * ask to a friend), plus the old question about a social account. None is raised any more, one an older build stored
 * is never shown, and the daily upkeep puts the ones still open away.
 */
export const RETIRED_CARD_KINDS: ReadonlySet<Suggestion['kind']> = new Set<Suggestion['kind']>([
  'trust_offer',
  'breaker',
  'batch_ready',
  'friend_ask_ready',
  'confirm_social_match',
]);

/** Put away the retired cards still open in this browser. */
export async function retireOldCards(userId: string, now = new Date()): Promise<number> {
  return db.suggestions
    .where('kind')
    .anyOf([...RETIRED_CARD_KINDS])
    .filter((s) => s.userId === userId && (s.status === 'pending' || s.status === 'snoozed'))
    .modify({ status: 'dismissed', decidedAt: now.toISOString() });
}

/** The chip label and tone for each kind of card, as Today, Drafts and the Pipeline show them. */
export const SUGGESTION_KIND_LABELS: Record<
  Suggestion['kind'],
  { label: string; tone: 'neutral' | 'accent' | 'good' | 'warn' | 'bad' }
> = {
  new_outreach: { label: 'First message', tone: 'accent' },
  warm_up_engage: { label: 'LinkedIn warm-up', tone: 'neutral' },
  follow_up_bump: { label: 'Follow-up', tone: 'warn' },
  schedule_propose: { label: 'Find a time', tone: 'accent' },
  schedule_confirm: { label: 'Confirm time', tone: 'accent' },
  prep_brief: { label: 'Prep', tone: 'good' },
  thank_you: { label: 'Thank-you', tone: 'good' },
  action_item_reminder: { label: 'Promise to keep', tone: 'warn' },
  nurture_checkin: { label: 'Check-in', tone: 'neutral' },
  reconnect: { label: 'Reconnect', tone: 'neutral' },
  congratulate: { label: 'Congratulate', tone: 'good' },
  ask_referral: { label: 'Referral ask', tone: 'accent' },
  intro_request: { label: 'Intro ask', tone: 'accent' },
  report_back: { label: 'Close the loop', tone: 'good' },
  confirm_stage: { label: 'Did this change?', tone: 'neutral' },
  confirm_merge: { label: 'Possible duplicate', tone: 'neutral' },
  confirm_note_match: { label: 'Match note', tone: 'neutral' },
  confirm_intro: { label: 'Introduction?', tone: 'neutral' },
  needs_you: { label: 'Needs you', tone: 'accent' },
  // retired (RETIRED_CARD_KINDS): never shown
  trust_offer: { label: 'Card', tone: 'neutral' },
  breaker: { label: 'Card', tone: 'neutral' },
  batch_ready: { label: 'Card', tone: 'neutral' },
  friend_ask_ready: { label: 'Card', tone: 'neutral' },
  confirm_social_match: { label: 'Card', tone: 'neutral' },
  book_call: { label: 'Picked a time', tone: 'accent' },
};

/**
 * A next step said as a title, with the person in it: "Find a time with Maya". `{name}` marks where the name goes,
 * so a page can make it a link. A kind without its own phrase reads "Label: Maya".
 */
const NEXT_STEP_PHRASES: Partial<Record<Suggestion['kind'], string>> = {
  new_outreach: 'First message to {name}',
  warm_up_engage: 'LinkedIn warm-up for {name}',
  follow_up_bump: 'Follow up with {name}',
  schedule_propose: 'Find a time with {name}',
  schedule_confirm: 'Confirm a time with {name}',
  prep_brief: 'Prep for {name}',
  thank_you: 'Thank {name}',
  action_item_reminder: 'Keep your promise to {name}',
  nurture_checkin: 'Check in with {name}',
  reconnect: 'Reconnect with {name}',
  congratulate: 'Congratulate {name}',
  ask_referral: 'Ask {name} for a referral',
  intro_request: 'Ask {name} for an intro',
  report_back: 'Close the loop with {name}',
  confirm_stage: 'Did this change for {name}?',
  needs_you: 'Answer {name}',
  book_call: 'Book the call with {name}',
};

/** The title's template for a kind, with `{name}` where the person goes. */
export function nextStepPhrase(kind: Suggestion['kind']): string {
  return NEXT_STEP_PHRASES[kind] ?? `${SUGGESTION_KIND_LABELS[kind].label.replace(/[?.]$/, '')}: {name}`;
}

/** The title in words: "Find a time with Maya"; only the label when there is nobody to name. */
export function nextStepTitle(kind: Suggestion['kind'], firstName?: string): string {
  return firstName ? nextStepPhrase(kind).replace('{name}', firstName) : SUGGESTION_KIND_LABELS[kind].label;
}

/**
 * A pending card whose moment has passed (a time to confirm or a chat to prep that already started) is hidden at once,
 * even before the engine retires it. So is a duplicate question: it is never a card.
 */
export function stillTrue(s: Suggestion, now: Date): boolean {
  if (RETIRED_CARD_KINDS.has(s.kind)) return false;
  // "possible duplicate" is never a card in Today, Drafts or the morning brief: the few Orbit cannot decide itself
  // wait on People (engine/people.ts `openDuplicateQuestions`); a card an older version made is not shown
  if (s.kind === 'confirm_merge') return false;
  if (s.kind === 'schedule_confirm') {
    const start = (s.payload.time as { startIso?: string } | undefined)?.startIso;
    if (start && new Date(start) <= now) return false;
  }
  if (s.kind === 'prep_brief' || s.kind === 'book_call') {
    const start = s.signals.startAt as string | undefined;
    if (start && new Date(start) <= now) return false;
  }
  return true;
}

/**
 * One question per person: of someone's open Needs you cards, only the newest. Two questions from the same person are
 * one thing to answer, and one answer drafts one reply. A closed reply ("said no") is not a question and is kept.
 */
export function oneAskPerPerson<
  T extends Pick<Suggestion, 'id' | 'kind' | 'personId' | 'createdAt' | 'payload'>,
>(cards: T[]): T[] {
  const ask = (s: T) => s.kind === 'needs_you' && !s.payload.closed && !!s.personId;
  const newest = new Map<string, T>();
  for (const s of cards) {
    if (!ask(s)) continue;
    const had = newest.get(s.personId!);
    if (!had || s.createdAt > had.createdAt || (s.createdAt === had.createdAt && s.id > had.id))
      newest.set(s.personId!, s);
  }
  return cards.filter((s) => !ask(s) || newest.get(s.personId!) === s);
}

/**
 * What Today shows: the cards (the brief's picks plus anything raised since, such as a stage to confirm) and the
 * deferred ones behind "N more suggestions". A person's questions are one card, the newest (`oneAskPerPerson`).
 */
export function todayCards(
  suggestions: Suggestion[],
  latest: Pick<Brief, 'suggestionIds'> | undefined,
  now: Date,
): { cards: Suggestion[]; more: Suggestion[] } {
  const live = oneAskPerPerson(suggestions.filter((s) => stillTrue(s, now)));
  const inBrief = latest ? live.filter((s) => latest.suggestionIds.includes(s.id)) : [];
  const rest = live.filter((s) => !s.deferred && !latest?.suggestionIds.includes(s.id));
  // ties keep one order from load to load (the card that was first stays first)
  const order = (a: Suggestion, b: Suggestion) =>
    b.priorityScore - a.priorityScore || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
  const cards = [...inBrief, ...rest].sort(order);
  const more = live.filter((s) => s.deferred && !latest?.suggestionIds.includes(s.id)).sort(order);
  return { cards, more };
}

/**
 * The line under the greeting, counted from the cards on screen right now. The brief's stored summary was written
 * when the brief was made, so it misses cards raised since (a stage to confirm) and still counts the ones already
 * handled or retired.
 */
export function todaySummaryText(
  cards: (Pick<Suggestion, 'kind'> & Partial<Pick<Suggestion, 'personId' | 'signals'>>)[],
  events: Pick<CalendarEvent, 'startAt' | 'status' | 'isCoffeeChat'>[],
  peopleCount: number,
  now: Date,
  /** the line that says what is waiting (engine/waiting.ts `waitingLine`), when the caller counted it the shared way */
  lead?: string,
  /** the student's people and whether a first message went out this week: first messages alone lead with who */
  first?: {
    people: ReadonlyMap<string, Pick<Person, 'displayName' | 'currentTitle' | 'currentOrganizationRaw'>>;
    next: boolean;
  },
): string {
  const counts = new Map<string, number>();
  for (const s of cards) counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1);
  const upcoming = events.filter(
    (e) =>
      e.status !== 'cancelled' &&
      e.isCoffeeChat &&
      new Date(e.startAt) > now &&
      new Date(e.startAt).getTime() - now.getTime() < 7 * DAY,
  ).length;
  const n = cards.length;
  const coming = upcoming ? ` ${upcoming} chat${upcoming > 1 ? 's' : ''} coming up this week.` : '';
  // first messages alone: who to start with (or who is next), not a count
  const who = first ? leadText(cards, first.people, first.next) : undefined;
  if (who) return `${who}${coming}`;
  if (lead) return `${lead.replace(/^./, (c) => c.toUpperCase())}.${coming}`;
  // a count, not a list of every kind: the cards below already say what each one is
  if (n) return `${n} thing${n > 1 ? 's' : ''} for today, most urgent first.${coming}`;
  return briefSummaryText(counts, upcoming, peopleCount);
}

const IN_FLIGHT: OutboundMessage['status'][] = ['queued', 'sending', 'handed_off', 'failed'];

/**
 * The drafts page's lists: message cards waiting to be sent, split the way Today splits them (worth sending today,
 * and the ones that can wait). A draft already opened in the mail app or LinkedIn is not counted again here; it is
 * waiting for "I sent it" instead. The nav badge is `forToday.length`, so it matches Today and the page.
 */
export function draftLists(
  suggestions: Suggestion[],
  outbound: Pick<OutboundMessage, 'id' | 'status'>[],
  latest: Pick<Brief, 'suggestionIds'> | undefined,
  now: Date,
  /** the student's people: a card for someone kept out of suggestions (a cold pitch) is not listed */
  people?: ReadonlyMap<string, Pick<Person, 'hiddenAt' | 'coldPitch'>>,
): { forToday: Suggestion[]; later: Suggestion[] } {
  const inFlight = new Set(outbound.filter((o) => IN_FLIGHT.includes(o.status)).map((o) => o.id));
  const pending = suggestions
    .filter(
      (s) =>
        s.status === 'pending' &&
        isMessageSuggestion(s.kind) &&
        !(people && s.personId && keptOutOfSuggestions(people.get(s.personId))) &&
        !(s.outboundMessageId && inFlight.has(s.outboundMessageId)),
    )
    .sort((a, b) => b.priorityScore - a.priorityScore || a.id.localeCompare(b.id));
  const { cards } = todayCards(pending, latest, now);
  const ids = new Set(cards.map((s) => s.id));
  return { forToday: pending.filter((s) => ids.has(s.id)), later: pending.filter((s) => !ids.has(s.id)) };
}

/**
 * Drafts the student started themselves (Write to on a person, a first message from Discover or the Map) and has not
 * sent or discarded, newest first. They belong to no card, so without this list they would only live on the person's
 * page; Drafts and Today list them too, so leaving the page never loses one.
 */
export function startedDrafts<T extends Pick<OutboundMessage, 'status' | 'suggestionId' | 'createdAt'>>(
  outbound: T[],
): T[] {
  return outbound
    .filter((o) => o.status === 'draft' && !o.suggestionId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

const NEW_PERSON_DAYS = 30;

/**
 * People the student added by hand recently and has done nothing with yet: no chat, no message in any state, no card.
 * Today names them with a "Write to" button, so adding someone always leads to a next step. A bulk import (LinkedIn,
 * the demo) is left out: Discover ranks those.
 */
export function notYetWritten<
  P extends Pick<Person, 'id' | 'isHuman' | 'hiddenAt' | 'sources' | 'createdAt' | 'coldPitch'>,
>(
  people: P[],
  chats: Pick<CoffeeChat, 'personId' | 'stage'>[],
  outbound: Pick<OutboundMessage, 'personId' | 'status'>[],
  suggestions: Pick<Suggestion, 'personId' | 'status'>[],
  now: Date,
): P[] {
  const busy = new Set([
    // a card at To contact (Add a person puts one there) is still someone to write to
    ...chats.filter((c) => c.stage !== 'identified').map((c) => c.personId),
    ...outbound.filter((o) => o.status !== 'cancelled').map((o) => o.personId),
    ...suggestions.filter((s) => s.status === 'pending' && s.personId).map((s) => s.personId!),
  ]);
  return people
    .filter(
      (p) =>
        p.isHuman &&
        !keptOutOfSuggestions(p) &&
        p.sources.includes('manual') &&
        !busy.has(p.id) &&
        now.getTime() - new Date(p.createdAt).getTime() < NEW_PERSON_DAYS * DAY,
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Stages that mean the person answered the first message, when Orbit cannot see the reply itself. */
const MOVED_ON: CoffeeChat['stage'][] = [
  'replied',
  'scheduling',
  'scheduled',
  'completed',
  'followed_up',
  'nurturing',
];
/** Reply rate needs this many first messages in the window before it says a number. */
export const REPLY_RATE_MIN_SENT = 3;

/**
 * A first message: what the weekly target and the reply rate count. A draft Orbit writes on the server is
 * `first_touch` or `warm_first_touch` as often as `outreach` (core FIRST_TOUCH_KINDS); counting `outreach` alone left
 * those out of both.
 */
export const isFirstMessage = (o: Pick<OutboundMessage, 'kind'>): boolean => FIRST_TOUCH_KINDS.has(o.kind);

/** First messages sent since Monday: what the weekly target counts. */
export function firstsThisWeek<T extends Pick<OutboundMessage, 'status' | 'kind' | 'sentAt'>>(
  outbound: T[],
  now: Date,
): T[] {
  const weekStart = new Date(now);
  weekStart.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  weekStart.setHours(0, 0, 0, 0);
  return outbound.filter(
    (o) => o.status === 'sent' && isFirstMessage(o) && !!o.sentAt && new Date(o.sentAt) >= weekStart,
  );
}

/** A message from them that answers something: not an automated one, not an out-of-office. */
export const isAnswer = (m: Pick<EmailMessage, 'direction' | 'isAutomated' | 'signal' | 'replyClass'>) =>
  m.direction === 'inbound' &&
  !m.isAutomated &&
  m.signal !== 'out_of_office' &&
  m.replyClass !== 'out_of_office';

/**
 * The messages people sent the student since `since` that answer something, from the messages this browser holds
 * (the server's, pulled down, on an account). One read of the sentAt index.
 */
export function answersSince(userId: string, since: Date): Promise<EmailMessage[]> {
  return db.messages
    .where('sentAt')
    .aboveOrEqual(since.toISOString())
    .filter((m) => m.userId === userId && !!m.fromPersonId && isAnswer(m))
    .toArray();
}

/**
 * The newest of those messages from each person: the reply rate's fallback for a chat whose lastInboundAt is not set
 * (the server did not keep it before), or a person the student wrote to who has no chat at all.
 */
export function newestByPerson(
  answers: Pick<EmailMessage, 'fromPersonId' | 'sentAt'>[],
): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of answers) {
    if (!m.fromPersonId) continue;
    const had = out.get(m.fromPersonId);
    if (!had || new Date(m.sentAt).getTime() > new Date(had).getTime()) out.set(m.fromPersonId, m.sentAt);
  }
  return out;
}

/** `newestByPerson` over what came since `since`. */
export async function newestRepliesByPerson(userId: string, since: Date): Promise<Map<string, string>> {
  return newestByPerson(await answersSince(userId, since));
}

/**
 * The people who wrote back between `from` and `to`, among `answers` (`answersSince`): a message from them after
 * something the student sent them, a message sent from Orbit or the student's own earlier message in the same
 * conversation. The morning's "Replies, last day" adds them to the chats with a reply: someone the student asked for
 * an intro has no chat, and on an account the chat's lastInboundAt was not kept. A conversation is read only for a
 * message with no send from Orbit before it.
 */
export async function wroteBack(
  answers: Pick<EmailMessage, 'fromPersonId' | 'sentAt' | 'threadId'>[],
  from: Date,
  to: Date,
  outbound: Pick<OutboundMessage, 'personId' | 'status' | 'sentAt'>[],
): Promise<Set<string>> {
  const firstSent = new Map<string, number>();
  for (const o of outbound) {
    if (o.status !== 'sent' || !o.sentAt) continue;
    const t = new Date(o.sentAt).getTime();
    if (t < (firstSent.get(o.personId) ?? Number.POSITIVE_INFINITY)) firstSent.set(o.personId, t);
  }
  const out = new Set<string>();
  for (const m of answers) {
    const pid = m.fromPersonId;
    const t = new Date(m.sentAt).getTime();
    if (!pid || out.has(pid) || t < from.getTime() || t > to.getTime()) continue;
    if ((firstSent.get(pid) ?? Number.POSITIVE_INFINITY) < t) {
      out.add(pid);
      continue;
    }
    const earlier = await db.messages
      .where('threadId')
      .equals(m.threadId)
      .filter((x) => x.direction === 'outbound' && new Date(x.sentAt).getTime() < t)
      .first();
    if (earlier) out.add(pid);
  }
  return out;
}

/**
 * Today's "This week" numbers: first messages sent since Monday against the weekly goal, the reply rate over the
 * last 30 days (a reply on the chat, a message from them after it, or a chat that moved on), chats done and people in
 * orbit. `replies`: the newest message from each person (`newestRepliesByPerson`), so a first message counts as
 * answered when the chat's reply time is not set, or the person has no chat.
 */
export function weekStats(
  outbound: Pick<OutboundMessage, 'status' | 'kind' | 'sentAt' | 'personId'>[],
  chats: Pick<CoffeeChat, 'personId' | 'lastInboundAt' | 'stage' | 'completedAt'>[],
  people: Pick<Person, 'isHuman' | 'hiddenAt'>[],
  weeklyTarget: number,
  now: Date,
  replies?: ReadonlyMap<string, string>,
  /**
   * The 30-day funnel (callsWeek.ts outreachFunnel): when given, the reply rate is its rule, the one the Chats strip
   * shows (people written to first, and of them who wrote back on any channel, moved on, or booked a call), so the
   * brief never says "0% replied" beside a reply the strip counts.
   */
  funnel?: { wrote: number; replied: number },
): {
  sentThisWeek: number;
  weeklyTarget: number;
  sent30: number;
  replied30: number;
  replyRate?: number;
  completed: number;
  peopleInOrbit: number;
} {
  const firsts = outbound.filter((o) => o.status === 'sent' && isFirstMessage(o) && !!o.sentAt);
  const sentThisWeek = firstsThisWeek(outbound, now).length;
  const sent30 = firsts.filter((o) => now.getTime() - new Date(o.sentAt!).getTime() < 30 * DAY);
  const replied30 = sent30.filter((o) => {
    const after = (at: string | undefined) => !!at && new Date(at).getTime() > new Date(o.sentAt!).getTime();
    return (
      after(replies?.get(o.personId)) ||
      chats.some((c) => c.personId === o.personId && (after(c.lastInboundAt) || MOVED_ON.includes(c.stage)))
    );
  }).length;
  const base = funnel ? funnel.wrote : sent30.length;
  const answered = funnel ? funnel.replied : replied30;
  return {
    sentThisWeek,
    weeklyTarget,
    sent30: base,
    replied30: answered,
    replyRate: base >= REPLY_RATE_MIN_SENT ? Math.round((answered / base) * 100) : undefined,
    completed: chats.filter((c) => c.completedAt).length,
    peopleInOrbit: people.filter((p) => p.isHuman && !p.hiddenAt).length,
  };
}
