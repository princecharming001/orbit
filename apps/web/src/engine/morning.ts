/**
 * The morning debrief: once a day, after the student's brief time, a small deck in the middle of the screen walks
 * them through the day: how the week stands, the decisions waiting on them one at a time, and what is worth doing
 * today. It is built from what Orbit already has (the day's cards, the outbox, chats, the calendar, Discover), so it
 * never says anything Drafts or People would not. Every decision can be finished inside the deck; the few that need a
 * page of their own (prep, matching a note) say so on the button.
 */
import type {
  ActionItem,
  CalendarEvent,
  ChatStage,
  CoffeeChat,
  EmailThread,
  FeedbackEvent,
  MergeSuggestion,
  OutboundMessage,
  Person,
  Suggestion,
  User,
  UserSettings,
  WeekPace,
} from '@orbit/core';
import {
  cardReason,
  cleanAnswer,
  differentLinkedInProfiles,
  isSendingDay,
  keptOutOfSuggestions,
  paceLine,
  STAGE_LABELS,
  todayKey,
  warmUpProgress,
  weekPace,
  whySummary,
  whyThem,
} from '@orbit/core';
import { allPeople } from '../db/rows';
import { db } from '../db/schema';
import { isMessageSuggestion } from './brief';
import { outreachFunnel } from './callsWeek';
import { notVolunteeredAmong } from './coldPitch';
import { loadPointContext, whySignalsFor } from './personPoints';
import { reachOutCandidates, reachOutWorthIt } from './reachOut';
import { introducerIdFor, isColdRecommendation, waitingOnThem } from './recommend';
import { planCard } from './relationship';
import { type PersonSnapshot, restorePerson, snapshotPerson } from './send';
import {
  answersSince,
  firstsThisWeek,
  newestByPerson,
  notYetWritten,
  todayCards,
  weekStats,
  wroteBack,
} from './today';
import { newestCardsBrief, waitingFrom, waitingLine } from './waiting';

/** At most this many decisions; the rest wait in Drafts, and the overview and the last slide say how many. */
export const MORNING_MAX_DECISIONS = 6;
/** At most this many lines under "Worth doing today". */
export const MORNING_MAX_MOVES = 4;

/** Cards that ask the student a question with a yes or no: they take a second each (never "possible duplicate": People). */
const QUESTIONS = new Set<Suggestion['kind']>(['confirm_stage', 'confirm_intro']);
/** Cards tied to a time today (a chat to prep, a time someone is waiting on): they go first. */
const TIMELY = new Set<Suggestion['kind']>(['prep_brief', 'schedule_confirm', 'book_call']);

export interface MorningStats {
  sentThisWeek: number;
  weeklyTarget: number;
  /** the week as a plan for each day (core pace.ts): today's number, and how the week stands against an even pace */
  pace: WeekPace;
  /** that plan in one sentence */
  paceLine: string;
  /** people who wrote back in the last day */
  replies: number;
  /** coffee chats on the calendar today */
  chatsToday: number;
  replyRate?: number;
}

/**
 * Something worth doing today beyond the decisions. `prep` opens the person's prep page (the one move that needs a
 * page); the rest are done inside the deck: a warm-up step on LinkedIn in a new tab, then Done, or a first message
 * drafted and approved right there.
 */
export interface MorningMove {
  id: string;
  kind: 'prep' | 'warm_up' | 'write' | 'reach_out';
  text: string;
  sub?: string;
  /** the reason in a few words, only what the name, title and company beside it do not say ("Knows Ines and Rhea") */
  short?: string;
  /** the page this move is about, for the person's name and for prep */
  href: string;
  personId: string;
  /** warm_up: the chat and the step to mark done, and where the step happens */
  chatId?: string;
  actionId?: string;
  url?: string;
  /** reach_out: the Discover pick it came from */
  recommendationId?: string;
}

export interface MorningDeck {
  greeting: string;
  dateLabel: string;
  /** one plain sentence about the day, under the greeting */
  headline: string;
  stats: MorningStats;
  /** the decisions, most pressing first: a time today, then quick questions, then messages, then the rest */
  decisions: Suggestion[];
  /** everyone the decisions show, by id, so a card has its people (and their photos) the moment it opens */
  people: Record<string, Person>;
  /** cards for today that did not fit as decisions; Drafts holds them */
  moreInDrafts: number;
  /** of those, the messages to send: the part of Drafts' To send count that the decisions do not show */
  moreMessages?: number;
  /** the drafts waiting that have no card to decide here (started by the student, or opened and not marked sent) */
  draftsWithoutCard?: number;
  /** the Drafts badge's number (engine/waiting.ts): the headline's "messages to send" */
  messagesWaiting?: number;
  moves: MorningMove[];
  /** people the student has in Orbit (an empty account gets a different first line) */
  peopleCount: number;
  /** what a win looks like this cycle, in the student's own words from setup (plan 24) */
  goal?: string;
}

function partOfDay(now: Date): string {
  const h = now.getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const capitalize = (s: string) => s.replace(/^./, (c) => c.toUpperCase());

/** The local calendar day, as YYYY-MM-DD. */
export function localDay(now: Date): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** The debrief is due: it is on, the brief time has passed today, and today's has not been opened or closed yet. */
export function morningDue(
  settings: Pick<UserSettings, 'briefTimeLocal' | 'morningBrief' | 'morningSeenOn'> | undefined,
  now: Date,
): boolean {
  if (!settings || settings.morningBrief === false) return false;
  if (settings.morningSeenOn === localDay(now)) return false;
  const [h, m] = (settings.briefTimeLocal ?? '07:00').split(':').map(Number);
  const at = new Date(now);
  at.setHours(Number.isFinite(h) ? h! : 7, Number.isFinite(m) ? m! : 0, 0, 0);
  return now.getTime() >= at.getTime();
}

/**
 * There is someone to talk about. An account with nobody in it has nothing to brief on, so the morning brief does not
 * open by itself there (it is a page of zeros); Settings can still open it.
 */
export async function hasPeopleToBrief(userId: string): Promise<boolean> {
  const first = await db.people
    .where('userId')
    .equals(userId)
    .filter((p) => p.isHuman && !p.hiddenAt)
    .first();
  return !!first;
}

/**
 * Whether the brief has anything to say today: a decision, a card Drafts holds, a draft waiting, something worth doing,
 * or a chat on the calendar. A new account with people and nothing to do is not opened on ("Nothing is waiting on you",
 * then "You're set for today" is two screens for no news): it waits until there is something to decide.
 */
export function deckHasSomething(
  d: Pick<MorningDeck, 'decisions' | 'moves' | 'moreInDrafts' | 'draftsWithoutCard' | 'stats'>,
): boolean {
  return (
    d.decisions.length > 0 ||
    d.moves.length > 0 ||
    d.moreInDrafts > 0 ||
    (d.draftsWithoutCard ?? 0) > 0 ||
    d.stats.chatsToday > 0
  );
}

/** Today's debrief was seen (finished or closed): it does not come back until tomorrow. */
export async function markMorningSeen(userId: string, now = new Date()): Promise<void> {
  await db.settings.update(userId, { morningSeenOn: localDay(now) });
}

export async function setMorningBrief(userId: string, on: boolean): Promise<void> {
  await db.settings.update(userId, { morningBrief: on });
}

/** A recommendation's saved reason still holds for the person as Orbit knows them now. */
export function reasonHolds(
  reason: { code: string; text: string },
  person: Pick<Person, 'isAlumni' | 'strength' | 'currentTitle'>,
): boolean {
  if (reason.code === 'alumni') return !!person.isAlumni;
  if (reason.code === 'warm') return person.strength >= 0.3;
  // "Cornell alum, now an Analyst at Evercore": still an alum, still in that role
  if (reason.code === 'alumni_field')
    return !!person.isAlumni && !!person.currentTitle && reason.text.includes(` ${person.currentTitle}`);
  // "Analyst at Evercore, the role you're targeting" (or, saved before, "Works in investment banking (Analyst)"):
  // the title it names is still theirs
  if (reason.code === 'function_match' || reason.code === 'role_industry') {
    const quoted =
      reason.text.match(/\(([^)]+)\)$/)?.[1] ?? reason.text.match(/^(.+?)(?: at .+)?, (?:the role|in )/)?.[1];
    if (quoted && person.currentTitle !== quoted) return false;
  }
  return true;
}

/**
 * The line under the greeting, from the same numbers the rest of the app shows: `messages` is the Drafts badge's
 * number (engine/waiting.ts), `others` the questions and prep the deck asks on top of it, named apart so neither
 * number is stretched to mean the other (audit PL-5). `shown` is how many the deck walks through; the rest are in
 * Drafts.
 */
export function morningHeadline(x: {
  messages: number;
  /** of `messages`, the Send to many batches not approved yet: one item each, said as batches (PL-7) */
  batches?: number;
  others: number;
  shown: number;
  chatsToday: number;
  replies: number;
  peopleCount: number;
}): string {
  const extras = [
    x.chatsToday ? `${plural(x.chatsToday, 'chat')} today` : '',
    x.replies ? plural(x.replies, 'new reply', 'new replies') : '',
  ].filter(Boolean);
  const total = x.messages + x.others;
  if (total) {
    // the same words the chat answer and the brief card use (engine/waiting.ts)
    const parts = [
      waitingLine({ messages: x.messages, batches: x.batches, decisions: x.others }),
      ...extras,
    ].filter(Boolean);
    const rest = total > x.shown ? ` The first ${x.shown} are here, the rest are in Drafts.` : '';
    return `${capitalize(parts.join(', '))}.${rest}`;
  }
  if (extras.length) return `Nothing to decide. ${capitalize(extras.join(', '))}.`;
  if (x.peopleCount === 0)
    return 'Add a few people you want to talk to, and Orbit lines up each morning for you here.';
  return 'Nothing is waiting on you. A good day to reach out to someone new.';
}

/** The next working day after today, as the brief says it: "tomorrow", or "on Monday". */
function nextSendingDay(now: Date, tz: string | undefined, quietDays: number[]): string | undefined {
  const day = 86_400_000;
  const today = Date.parse(`${todayKey(now, tz)}T00:00:00Z`);
  for (let i = 1; i <= 21; i++) {
    const key = new Date(today + i * day).toISOString().slice(0, 10);
    if (!isSendingDay(key, quietDays)) continue;
    if (i === 1) return 'tomorrow';
    const name = new Date(`${key}T12:00:00Z`).toLocaleDateString('en-US', {
      weekday: 'long',
      timeZone: 'UTC',
    });
    return i < 7 ? `on ${name}` : `on ${name}, ${key.slice(5).replace('-', '/')}`;
  }
  return undefined;
}

/** How the week stands against its pace, from the outbox and the student's settings. */
export function paceFor(
  user: Pick<User, 'timezone' | 'onboardingCompletedAt'>,
  settings:
    | Pick<UserSettings, 'weeklyOutreachTarget' | 'quietDays' | 'dailySendCapGmail' | 'dailySendCapLinkedin'>
    | undefined,
  sentThisWeek: { sentAt?: string }[],
  now: Date,
): { pace: WeekPace; line: string } {
  const tz = user.timezone || undefined;
  const today = todayKey(now, tz);
  const quietDays = settings?.quietDays ?? [];
  const pace = weekPace({
    target: settings?.weeklyOutreachTarget ?? 4,
    sentThisWeek: sentThisWeek.length,
    sentToday: sentThisWeek.filter((o) => !!o.sentAt && todayKey(new Date(o.sentAt), tz) === today).length,
    now,
    tz,
    quietDays,
    dailyCap: (settings?.dailySendCapGmail ?? 15) + (settings?.dailySendCapLinkedin ?? 10),
    startedAt: user.onboardingCompletedAt,
  });
  return { pace, line: paceLine(pace, nextSendingDay(now, tz, quietDays)) };
}

/** Stages of a chat that is still going: a meeting with its person is that chat's coffee chat. */
const LIVE_CHAT = (c: Pick<CoffeeChat, 'stage' | 'archivedAt'>) =>
  !c.archivedAt && !['declined', 'no_response', 'archived'].includes(c.stage);

/**
 * A coffee chat on the calendar. The browser's own calendar reader marks one (`isCoffeeChat`); an account's events
 * come from the server, which does not, so they never counted under "Chats today". For those: an event linked to a
 * chat (a call Orbit booked), or a small meeting with someone the student has a live chat with, as the local reader
 * decides it.
 */
export function isChatEvent(
  e: Pick<CalendarEvent, 'isCoffeeChat' | 'chatId' | 'attendeePersonIds'>,
  chats: Pick<CoffeeChat, 'personId' | 'stage' | 'archivedAt'>[],
): boolean {
  if (e.isCoffeeChat || e.chatId) return true;
  if (e.isCoffeeChat === false || !e.attendeePersonIds.length || e.attendeePersonIds.length > 3) return false;
  return chats.some((c) => LIVE_CHAT(c) && e.attendeePersonIds.includes(c.personId));
}

export async function morningDeck(
  user: Pick<User, 'id' | 'firstName' | 'timezone' | 'onboardingCompletedAt'> &
    Partial<Pick<User, 'school' | 'graduationYear' | 'majors' | 'currentCity' | 'homeCity'>>,
  now = new Date(),
): Promise<MorningDeck> {
  const [settings, suggestions, outbound, chats, people, briefs, events, recs, goals, batches, answers] =
    await Promise.all([
      db.settings.get(user.id),
      db.suggestions.where('userId').equals(user.id).toArray(),
      db.outbound.where('userId').equals(user.id).toArray(),
      db.chats.where('userId').equals(user.id).toArray(),
      allPeople(user.id),
      db.briefs.where('userId').equals(user.id).toArray(),
      db.events.where('userId').equals(user.id).toArray(),
      db.recommendations
        .where('userId')
        .equals(user.id)
        .filter((r) => r.status === 'new')
        .toArray(),
      db.goals.get(user.id),
      db.batches.where('userId').equals(user.id).toArray(),
      // what people wrote the student this month: a reply the chat does not show yet (its lastInboundAt unset on an
      // account, or no chat at all) counts from these
      answersSince(user.id, new Date(now.getTime() - 30 * 86_400_000)),
    ]);
  const byId = new Map(people.map((p) => [p.id, p]));
  // a question from someone whose messages read as sales is never a decision, flagged yet or not (engine/coldPitch.ts)
  const askers = suggestions
    .filter((s) => s.kind === 'needs_you' && s.status === 'pending' && !s.payload.closed)
    .map((s) => s.personId);
  const quiet = askers.length
    ? await notVolunteeredAmong(user.id, askers).catch(() => new Set<string>())
    : new Set<string>();
  // hidden people and cold pitches are never in the deck
  const visible = (id?: string) =>
    !id || (byId.has(id) && !keptOutOfSuggestions(byId.get(id)) && !quiet.has(id));
  // the brief that picks the day's cards: the one the badge, the tab and the Home line use (engine/waiting.ts)
  const latest = newestCardsBrief(briefs);
  // two LinkedIn profiles are two people: a duplicate question about them is never asked
  const twoProfiles = (s: Suggestion) => {
    if (s.kind !== 'confirm_merge' || !s.personId) return false;
    const a = byId.get(s.personId);
    const b = byId.get(s.payload.otherPersonId as string);
    return !!a && !!b && differentLinkedInProfiles(a, b);
  };
  const live = suggestions.filter(
    (s) =>
      visible(s.personId) &&
      !twoProfiles(s) &&
      (s.status === 'pending' ||
        (s.status === 'snoozed' && !!s.snoozedUntil && new Date(s.snoozedUntil) <= now)),
  );
  const { cards } = todayCards(live, latest, now);
  // the messages waiting come from the one function the Drafts badge reads (audit PL-5): its count is the headline's
  // "messages to send", whether or not a card for each fits in the deck (a draft the student started has no card)
  const waiting = waitingFrom({ suggestions, outbound, latest, batches, people: byId, quiet, now });
  const messages = waiting.cards.filter((s) => visible(s.personId));
  const nonMessages = cards.filter((s) => !isMessageSuggestion(s.kind));
  // a time today first (a chat to prep, someone waiting on a time), then the quick questions, then the messages,
  // then the rest; each group keeps its priority order
  const ordered = [
    ...[...nonMessages, ...messages].filter((s) => TIMELY.has(s.kind)),
    ...nonMessages.filter((s) => QUESTIONS.has(s.kind)),
    ...messages.filter((s) => !TIMELY.has(s.kind)),
    ...nonMessages.filter((s) => !QUESTIONS.has(s.kind) && !TIMELY.has(s.kind)),
  ].filter((s, i, all) => all.findIndex((x) => x.id === s.id) === i);
  const decisions = await fitting(user.id, ordered, outbound, byId, now);
  const deckPeople: Record<string, Person> = {};
  for (const s of decisions)
    for (const id of [s.personId, s.payload.otherPersonId, s.payload.introducerId])
      if (typeof id === 'string' && byId.has(id)) deckPeople[id] = byId.get(id)!;

  const week = weekStats(
    outbound,
    chats,
    people,
    settings?.weeklyOutreachTarget ?? 4,
    now,
    newestByPerson(answers),
    await outreachFunnel(user.id, now).catch(() => undefined),
  );
  const paced = paceFor(user, settings, firstsThisWeek(outbound, now), now);
  const dayAgo = now.getTime() - 86_400_000;
  const wrote = await wroteBack(answers, new Date(dayAgo), now, outbound);
  const repliedChats = chats.filter(
    (c) =>
      c.lastInboundAt &&
      new Date(c.lastInboundAt).getTime() >= dayAgo &&
      new Date(c.lastInboundAt).getTime() <= now.getTime() &&
      visible(c.personId),
  );
  const counted = new Set(repliedChats.map((c) => c.personId));
  const replies =
    repliedChats.length + [...wrote].filter((id) => !counted.has(id) && byId.has(id) && visible(id)).length;
  const sameDay = (iso: string) => localDay(new Date(iso)) === localDay(now);
  const todays: CalendarEvent[] = events
    // coffee chats only: a class or a team meeting on the calendar is not a chat to prep for
    .filter(
      (e) =>
        e.status !== 'cancelled' &&
        isChatEvent(e, chats) &&
        sameDay(e.startAt) &&
        e.attendeePersonIds.some((id) => byId.has(id) && visible(id)),
    )
    .sort((a, b) => a.startAt.localeCompare(b.startAt));

  // what is worth doing today beyond the decisions: chats to prep, warm-up steps due, people to write to, Discover.
  // One line per person: someone already in a decision (or a line above) is not suggested again.
  // the same person kept as two records (one LinkedIn profile, or one photo) is one line too
  const taken = new Set<string>();
  const marks = (id: string) => {
    const p = byId.get(id);
    return [id, p?.linkedinSlug && `li:${p.linkedinSlug}`, p?.photoUrl && `ph:${p.photoUrl}`].filter(
      Boolean,
    ) as string[];
  };
  for (const s of decisions) if (s.personId) for (const k of marks(s.personId)) taken.add(k);
  const moves: MorningMove[] = [];
  const add = (m: MorningMove) => {
    const keys = marks(m.personId);
    if (keys.some((k) => taken.has(k)) || !visible(m.personId)) return;
    for (const k of keys) taken.add(k);
    moves.push(m);
  };
  const chatById = new Map(chats.map((c) => [c.id, c]));
  for (const e of todays) {
    // a chat that already started has nothing left to prep
    if (new Date(e.startAt) <= now) continue;
    // the person the chat is with, not whoever the invite lists first
    const p = byId.get((e.chatId && chatById.get(e.chatId)?.personId) || e.attendeePersonIds[0]!);
    if (!p) continue;
    add({
      id: `ev:${e.id}`,
      kind: 'prep',
      text: `Prep for ${p.firstName}`,
      sub: `Chat at ${new Date(e.startAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`,
      href: `/people/${p.id}?tab=facts&prep=1`,
      personId: p.id,
    });
  }
  for (const c of chats) {
    if (c.stage !== 'warming' || !c.warmUp || !visible(c.personId) || !byId.has(c.personId)) continue;
    const p = byId.get(c.personId)!;
    const prog = warmUpProgress(c.warmUp, now, user.timezone);
    const next = c.warmUp.actions.find((a) => !a.doneAt && !a.skippedAt);
    if (prog.ready)
      add({
        id: `wu:${c.id}`,
        kind: 'write',
        // the last step of a warm-up the student sends themselves: the request, or a message to a connection
        text:
          prog.sendStep?.kind === 'message'
            ? `Send your message to ${p.firstName}`
            : `Send ${p.firstName} the connection request`,
        sub: c.warmUp.auto?.status === 'done' ? 'Orbit finished the warm-up' : 'The warm-up is done',
        href: `/people/${p.id}`,
        personId: p.id,
        chatId: c.id,
      });
    else if (c.warmUp.auto?.status !== 'running' && next && new Date(next.dueAt) <= now) {
      // (a warm-up Orbit runs has no step for the student)
      // a step the student put off (Tomorrow) or turned down waits until it is due again
      const card = suggestions.find((s) => s.dedupeKey === `warm:${c.id}:${next.id}`);
      if (card && card.status !== 'pending' && !(card.status === 'snoozed' && live.includes(card))) continue;
      add({
        id: `wu:${c.id}`,
        kind: 'warm_up',
        text: `Warm-up step for ${p.firstName}`,
        sub: next.label,
        href: `/people/${p.id}`,
        personId: p.id,
        chatId: c.id,
        actionId: next.id,
        url: next.url,
      });
    }
  }
  for (const p of notYetWritten(people, chats, outbound, suggestions, now))
    add({
      id: `nw:${p.id}`,
      kind: 'write',
      text: `Write to ${p.firstName}`,
      sub: 'You added them and have not written yet',
      short: 'Added, not written to yet',
      href: `/people/${p.id}`,
      personId: p.id,
    });
  // Discover's best picks fill what is left, while the list is short: the same people in the same order as the cards
  // on Discover for people already in Orbit (one rank, one set of rules: engine/reachOut.ts, audit NU-14)
  const inChat = new Set(chats.map((c) => c.personId));
  const picks = reachOutCandidates(
    recs.filter((r) => visible(r.personId)),
    byId,
    inChat,
  );
  // each pick says why in the sentence its Discover card leads with, read from the person as Orbit knows them now;
  // a few more than there is room for are read, since one without a reason to be suggested is skipped as it is there
  const room = Math.max(0, MORNING_MAX_MOVES - moves.length);
  const looked = picks.slice(0, room + 8);
  const pointCtx = looked.length
    ? await loadPointContext(
        { ...user, school: user.school ?? '' },
        looked.map((c) => c.person.id),
        now,
        people,
      )
    : undefined;
  for (const { rec: r, person: p } of looked) {
    if (moves.length >= MORNING_MAX_MOVES) break;
    if (!pointCtx) break;
    // the introducer is named only for someone Orbit would ask them about, as on Discover's card
    const introId = introducerIdFor(r);
    const introducer = introId && isColdRecommendation(p, r) ? byId.get(introId) : undefined;
    const why = whyThem(
      whySignalsFor(p, r, { ...pointCtx, dossier: pointCtx.dossiers.get(p.id) }, introducer),
      { filler: false },
    );
    if (!reachOutWorthIt({ rec: r }, why, waitingOnThem(p.id, pointCtx.touchpoints, now))) continue;
    // without it, a reason saved with the recommendation, said only while it still holds (an alum label taken off
    // since), the most specific one first (a target company or an alum in the field before the role alone)
    const reason = cardReason(r.reasons.filter((x) => reasonHolds(x, p)));
    add({
      id: `rec:${r.id}`,
      kind: 'reach_out',
      text: `Reach out to ${p.firstName}`,
      sub: (why && whySummary(why, p.firstName)) || reason?.text,
      short: why?.find((x) => x.short)?.short || undefined,
      href: `/people/${p.id}`,
      personId: p.id,
      recommendationId: r.id,
    });
  }

  for (const m of moves) if (byId.has(m.personId)) deckPeople[m.personId] = byId.get(m.personId)!;
  const moreInDrafts = Math.max(0, ordered.length - decisions.length);
  const shownNow = new Set(decisions.map((s) => s.id));
  const moreMessages = ordered.filter((s) => !shownNow.has(s.id) && isMessageSuggestion(s.kind)).length;
  // the drafts that have no card (one the student started, one waiting for "I sent it"): the deck cannot walk through
  // them, and they are part of the badge's number
  const draftsWithoutCard = Math.max(0, waiting.count - messages.length);
  const messagesWaiting = waiting.count;
  // the decisions are counted where the messages are (engine/waiting.ts): one number on every screen
  const questionsWaiting = waiting.decisions.length;
  const peopleCount = people.filter((p) => p.isHuman && !p.hiddenAt).length;
  return {
    greeting: `${partOfDay(now)}, ${user.firstName}`,
    dateLabel: now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }),
    headline: morningHeadline({
      messages: messagesWaiting,
      batches: waiting.batches.length,
      others: questionsWaiting,
      shown: decisions.length,
      chatsToday: todays.length,
      replies,
      peopleCount,
    }),
    stats: {
      sentThisWeek: week.sentThisWeek,
      weeklyTarget: week.weeklyTarget,
      pace: paced.pace,
      paceLine: paced.line,
      replies,
      chatsToday: todays.length,
      replyRate: week.replyRate,
    },
    decisions,
    people: deckPeople,
    moreInDrafts,
    moreMessages,
    draftsWithoutCard,
    messagesWaiting,
    moves: moves.slice(0, MORNING_MAX_MOVES),
    peopleCount,
    ...(goalLine(goals?.success) ? { goal: goalLine(goals?.success) } : {}),
  };
}

/**
 * The decisions of the day, each message card checked against the conversation as it is now (the server's planner,
 * core relationship/plan.ts): one that should wait (another message to them is not answered yet, they said later or no)
 * gives its place to the next card and stays in Drafts, and one that has something of theirs to answer first says so.
 */
async function fitting(
  userId: string,
  ordered: Suggestion[],
  outbound: OutboundMessage[],
  byId: Map<string, Person>,
  now: Date,
): Promise<Suggestion[]> {
  const drafts = new Map(outbound.map((o) => [o.id, o]));
  const out: Suggestion[] = [];
  for (const s of ordered) {
    if (out.length >= MORNING_MAX_DECISIONS) break;
    const d = s.outboundMessageId ? drafts.get(s.outboundMessageId) : undefined;
    const person = s.personId ? byId.get(s.personId) : undefined;
    // the student's own words, and a follow-up they already approved, are theirs to send
    if (!d || !person || d.bodyFinal !== undefined || d.afterAccept || !isMessageSuggestion(s.kind)) {
      out.push(s);
      continue;
    }
    const plan = await planCard(userId, person, d.kind, now).catch(() => undefined);
    if (plan?.do === 'hold' || plan?.do === 'skip') continue;
    const first = plan?.do === 'answer_first' || plan?.do === 'combine' || plan?.do === 'ask_student';
    out.push(first && plan.reason ? { ...s, reasonText: `${plan.reason}.` } : s);
  }
  return out;
}

/** The student's win for the cycle on one line, at most 160 characters. */
function goalLine(success: string | undefined): string | undefined {
  const t = cleanAnswer(success)?.replace(/\s+/g, ' ');
  if (!t) return undefined;
  return t.length > 160 ? `${t.slice(0, 159).trimEnd()}…` : t;
}

// ---------- what each decision offers ----------

/**
 * What a button does: `resolve` decides the card right there, `compose` opens the draft inside the deck, `snooze`
 * puts it off until tomorrow, `tab` opens LinkedIn in a new tab (the deck stays), `page` goes to another page of
 * Orbit (the deck waits as a pill that brings the student back to the same step).
 */
export type MorningActionEffect = 'resolve' | 'compose' | 'snooze' | 'tab' | 'page';

export type MorningActionId =
  | 'yes'
  | 'no'
  | 'keep'
  | 'merge'
  | 'open_linkedin'
  | 'warm_done'
  | 'warm_skip'
  | 'prep_open'
  | 'prep_done'
  | 'item_done'
  | 'pick_person'
  | 'review'
  | 'start_warm_up'
  | 'answer'
  | 'tomorrow';

export interface MorningAction {
  id: MorningActionId;
  label: string;
  effect: MorningActionEffect;
  /** the one button Enter presses */
  primary?: boolean;
  /** what happens, in plain words, for the button's tooltip */
  hint: string;
}

export interface DecisionContext {
  firstName?: string;
  /** the card already has a draft to review */
  hasDraft: boolean;
  /** a first message to someone known only from LinkedIn: Orbit suggests a warm-up first */
  coldStart?: boolean;
  /** the stage a confirm_stage card proposes */
  toStage?: ChatStage;
  /** the student opened the warm-up step on LinkedIn already, so Done leads */
  openedLinkedIn?: boolean;
}

/** The "no" to a stage Orbit read from an email, in plain words rather than the stage's name. */
export function stageNoLabel(to: string | undefined, first: string): string {
  switch (to) {
    case 'declined':
      return `No, ${first} hasn't said no`;
    case 'replied':
      return `No, ${first} hasn't replied`;
    case 'scheduled':
      return 'No, nothing is booked yet';
    case 'scheduling':
      return 'No, not scheduling yet';
    case 'completed':
      return "No, we haven't talked yet";
    default:
      return 'No, leave it as it is';
  }
}

const TOMORROW: MorningAction = {
  id: 'tomorrow',
  // not just "Tomorrow": the deck's other way out is "Skip", and the two read as the same thing (audit PP-27)
  label: 'Remind me tomorrow',
  effect: 'snooze',
  hint: 'Hide it until tomorrow morning',
};

/** The buttons a decision shows, in order, with exactly one primary. The deck and its tests read the same list. */
export function decisionActions(
  s: Pick<Suggestion, 'kind' | 'chatId'>,
  ctx: DecisionContext,
): MorningAction[] {
  const first = ctx.firstName ?? 'them';
  switch (s.kind) {
    case 'confirm_stage':
      return [
        {
          id: 'yes',
          label: `Yes, mark as ${ctx.toStage ? STAGE_LABELS[ctx.toStage].toLowerCase() : 'changed'}`,
          effect: 'resolve',
          primary: true,
          hint: 'Moves the chat on your pipeline',
        },
        {
          id: 'no',
          label: stageNoLabel(ctx.toStage, first),
          effect: 'resolve',
          hint: 'Leaves the chat where it is',
        },
      ];
    case 'confirm_merge':
      return [
        {
          id: 'keep',
          label: 'Different people',
          effect: 'resolve',
          primary: true,
          hint: 'Keeps both records. Orbit will not ask again',
        },
        {
          id: 'merge',
          label: 'Same person, merge',
          effect: 'resolve',
          hint: 'Combines the two records into one. Asks first, since it cannot be undone',
        },
      ];
    case 'confirm_intro':
      return [
        {
          id: 'yes',
          label: 'Yes',
          effect: 'resolve',
          primary: true,
          hint: 'Adds them to your pipeline, noting who introduced you',
        },
        { id: 'no', label: 'No', effect: 'resolve', hint: 'Orbit will not ask about this thread again' },
      ];
    case 'warm_up_engage':
      if (!s.chatId)
        return [
          {
            id: 'open_linkedin',
            label: 'Open LinkedIn',
            effect: 'tab',
            primary: true,
            hint: 'Opens their profile in a new tab',
          },
          TOMORROW,
        ];
      return [
        {
          id: 'open_linkedin',
          label: 'Open LinkedIn',
          effect: 'tab',
          primary: !ctx.openedLinkedIn,
          hint: 'Opens their profile in a new tab. This stays open here',
        },
        {
          id: 'warm_done',
          label: 'Mark done',
          effect: 'resolve',
          primary: !!ctx.openedLinkedIn,
          hint: 'Logs the step; the next one shows on its day',
        },
        { id: 'warm_skip', label: 'Skip this step', effect: 'resolve', hint: 'Moves on to the next step' },
      ];
    case 'prep_brief':
      return [
        {
          id: 'prep_open',
          label: 'Open prep',
          effect: 'page',
          primary: true,
          hint: `Opens ${first}'s prep. This brief waits at the bottom of the screen`,
        },
        { id: 'prep_done', label: 'Already prepped', effect: 'resolve', hint: 'Marks the prep done' },
      ];
    case 'action_item_reminder':
      return [
        { id: 'item_done', label: 'Done', effect: 'resolve', primary: true, hint: 'Marks the promise kept' },
        TOMORROW,
      ];
    // someone asked a question: their messages, where the answer drafts the reply (never a slide with only Tomorrow)
    case 'needs_you':
      return [
        {
          id: 'answer',
          label: 'Answer',
          effect: 'page',
          primary: true,
          hint: `Opens your messages with ${first}, to answer. This brief waits at the bottom of the screen`,
        },
        TOMORROW,
      ];
    case 'confirm_note_match':
      return [
        {
          id: 'pick_person',
          label: 'Pick the person',
          effect: 'page',
          primary: true,
          hint: 'Opens the note to pick who it was with. This brief waits at the bottom of the screen',
        },
        TOMORROW,
      ];
    default:
      if (!isMessageSuggestion(s.kind)) return [TOMORROW];
      if (ctx.coldStart)
        return [
          {
            id: 'review',
            label: ctx.hasDraft ? 'Review and send' : 'Write it',
            effect: 'compose',
            primary: true,
            hint: 'Opens the draft here. Nothing is sent until you approve it',
          },
          {
            id: 'start_warm_up',
            label: 'Warm up first',
            effect: 'resolve',
            hint: `Two days at most on LinkedIn, then the connection request to ${first}`,
          },
          TOMORROW,
        ];
      return [
        {
          id: 'review',
          label: ctx.hasDraft ? 'Review and send' : 'Write it',
          effect: 'compose',
          primary: true,
          hint: ctx.hasDraft
            ? 'Opens the draft here. Nothing is sent until you approve it'
            : 'Orbit drafts it here. Nothing is sent until you approve it',
        },
        TOMORROW,
      ];
  }
}

// ---------- the last slide ----------

/** How a decision ended in the deck: a message approved, decided, put off until tomorrow, or skipped for now. */
/** `ignored`: the student said no to it (the card is dismissed); `skipped` is kept for decks saved before Ignore */
export type MorningOutcome = 'sent' | 'done' | 'later' | 'skipped' | 'ignored';

export interface MorningSummary {
  sent: number;
  done: number;
  later: number;
  skipped: number;
  /** decisions not reached or skipped, plus the cards that did not fit: all still in Drafts today */
  waitingInDrafts: number;
  /** short lines for the last slide, each one counted from the outcomes */
  lines: string[];
  /** one sentence about what is left */
  rest: string;
}

export function morningSummary(
  deck: Pick<MorningDeck, 'decisions' | 'moreInDrafts' | 'moreMessages' | 'draftsWithoutCard'>,
  outcomes: Record<string, MorningOutcome | undefined>,
): MorningSummary {
  const ids = new Set(deck.decisions.map((s) => s.id));
  const count = (o: MorningOutcome) =>
    Object.entries(outcomes).filter(([id, x]) => ids.has(id) && x === o).length;
  const sent = count('sent');
  const done = count('done');
  const later = count('later');
  const skipped = count('skipped');
  const ignored = count('ignored');
  const untouched = deck.decisions.length - sent - done - later - skipped - ignored;
  // drafts with no card (one the student started, one waiting for "I sent it") wait in Drafts too, and the badge counts them
  const noCard = deck.draftsWithoutCard ?? 0;
  const waitingInDrafts = skipped + untouched + deck.moreInDrafts + noCard;
  // the messages among them are the ones the Drafts badge counts: said apart, so the two numbers can be told apart
  const left = deck.decisions.filter((s) => !outcomes[s.id] || outcomes[s.id] === 'skipped');
  const messages = left.filter((s) => isMessageSuggestion(s.kind)).length + (deck.moreMessages ?? 0) + noCard;
  const others = waitingInDrafts - messages;
  const what =
    messages > 0 && others > 0
      ? `${plural(messages, 'message')} and ${plural(others, 'other thing')}`
      : messages > 0
        ? plural(messages, 'message')
        : String(waitingInDrafts);
  const lines = [
    sent ? `${plural(sent, 'message')} approved` : '',
    done ? `${done} decided` : '',
    later ? `${later} for tomorrow` : '',
    skipped ? `${skipped} skipped` : '',
    ignored ? `${ignored} ignored` : '',
  ].filter(Boolean);
  const rest = waitingInDrafts
    ? `${what} ${sent + done + later + skipped ? 'more ' : ''}wait${waitingInDrafts === 1 ? 's' : ''} in Drafts whenever you are ready.`
    : 'Nothing else is waiting on you.';
  return { sent, done, later, skipped, waitingInDrafts, lines, rest };
}

// ---------- undo ----------

/** Everything one decision can change, kept so the deck's Undo puts it back. */
export interface DecisionSnapshot {
  at: string;
  suggestion?: Suggestion;
  people: PersonSnapshot[];
  merge?: MergeSuggestion;
  thread?: EmailThread;
  actionItem?: ActionItem;
  refs: string[];
}

export async function snapshotDecision(userId: string, s: Suggestion): Promise<DecisionSnapshot> {
  const thread =
    s.kind === 'confirm_intro' && typeof s.payload.threadId === 'string'
      ? await db.threads.get(s.payload.threadId)
      : undefined;
  const q = thread?.possibleIntroduction;
  const personIds = [
    ...new Set([s.personId, ...(q ? [q.introducerId, ...q.personIds] : [])].filter(Boolean) as string[]),
  ];
  const merge =
    s.kind === 'confirm_merge' && typeof s.payload.mergeId === 'string'
      ? await db.merges.get(s.payload.mergeId)
      : undefined;
  const actionItem =
    s.kind === 'action_item_reminder' && typeof s.payload.actionItemId === 'string'
      ? await db.actionItems.get(s.payload.actionItemId)
      : undefined;
  const refs = [s.id, s.chatId, s.payload.stageEventId, s.payload.mergeId, s.payload.threadId].filter(
    (x): x is string => typeof x === 'string',
  );
  return {
    at: new Date().toISOString(),
    suggestion: await db.suggestions.get(s.id),
    people: await Promise.all(personIds.map((id) => snapshotPerson(userId, id))),
    merge,
    thread,
    actionItem,
    refs,
  };
}

/** Put back what one decision changed: the card is pending again, the chat and the records as they were. */
export async function undoDecision(userId: string, snap: DecisionSnapshot): Promise<void> {
  for (const p of snap.people) await restorePerson(userId, p);
  if (snap.merge) await db.merges.put(snap.merge);
  if (snap.thread) await db.threads.put(snap.thread);
  if (snap.actionItem) await db.actionItems.put(snap.actionItem);
  if (snap.suggestion) await db.suggestions.put(snap.suggestion);
  // what the decision taught Orbit is taken back too, so an undone "keep both" can be asked again
  const refs = new Set(snap.refs);
  const learned = await db.feedback
    .where('userId')
    .equals(userId)
    .filter(
      (f: FeedbackEvent) =>
        f.createdAt >= snap.at && (refs.has(f.refId ?? '') || refs.has(f.suggestionId ?? '')),
    )
    .primaryKeys();
  if (learned.length) await db.feedback.bulkDelete(learned);
}
