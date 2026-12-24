/**
 * What is waiting on the student: one definition for the Drafts badge, the To send tab, the morning brief and the home
 * line "Six messages are waiting for you in Drafts" (audit PP-05, CH-25, PL-5).
 *
 * Waiting on you is a message the student has to send or finish:
 * - a message card worth sending today (the To send tab's cards, not the ones that can wait),
 * - a draft the student started themselves and has not sent, and
 * - a message opened in the mail app or LinkedIn and not yet marked as sent, and
 * - a Send to many batch with messages the student has not approved yet.
 *
 * A batch is ONE item, however many messages are in it: ninety drafts written at once are one thing to look at and one
 * decision to make (approve the batch or throw it away), so the badge and the tab say "6 cards and a batch" as 7, not
 * 96 (audit PL-7). The Drafts page lists the batch apart, with how many messages are in it (`batches`, `batchUnsent`),
 * and a draft that was there before the batch asked for it (`keptDraftIds`) is not part of the batch: it stays what it
 * was, a card or a draft the student started, and is counted once, as that.
 *
 * One number, one meaning (audit PL-5): `count` is the items waiting, and the Drafts badge, the To send tab, the Home
 * line and the morning brief's "to send" all read it from here. The brief names the questions it also asks (a stage
 * to confirm, a chat to prep) apart, and its pill adds them to `count`.
 */
import {
  afterAcceptState,
  type Brief,
  differentLinkedInProfiles,
  keptOutOfSuggestions,
  type OutboundMessage,
  type Person,
  type Suggestion,
} from '@orbit/core';
import { outboundIn, suggestionsIn } from '../db/reads';
import { db } from '../db/schema';
import { isMessageSuggestion } from './cardWords';
import { notVolunteeredAmong } from './coldPitch';
import { draftLists, startedDrafts, todayCards } from './today';

export interface WaitingBatch {
  id: string;
  name: string;
  /** drafts of the batch still not approved: the number the batch page lists (a kept draft is one of them) */
  unsent: number;
  /** of those, drafts that were there before the batch asked for them (said "and 1 you already wrote") */
  kept?: number;
}

export interface WaitingOnYou {
  /** message cards worth sending today */
  cards: Suggestion[];
  /** message cards that can wait: listed in Drafts, not counted */
  later: Suggestion[];
  /** drafts the student started and has not sent, none of them part of a batch */
  started: OutboundMessage[];
  /** opened in the mail app or LinkedIn, waiting for "I sent it" */
  handedOff: OutboundMessage[];
  /** Send to many batches with messages not approved yet: one item each in `count` */
  batches: WaitingBatch[];
  /** messages in those batches not approved yet, all batches together: said beside the batch, not in `count` */
  batchUnsent: number;
  /** cards + started + handed off + batches: the number the badge, the tab, the Home line and the morning brief show */
  count: number;
  /** the different people those are for (never more than `count`) */
  people: number;
  /**
   * Today's cards that are not messages: a stage to confirm, an introduction, a chat to prep, a warm-up step. They are
   * not in Drafts and not in `count`; every screen that names them says "things to decide", with this number.
   */
  decisions: Suggestion[];
}

/** A batch younger than this still lists its unsent drafts under To send. */
const BATCH_DAYS = 30;
/** Batches are not listed in Drafts or counted on its badge (the owner, Dec 2026): off. */
const LIST_BATCHES = false;

type PersonKept = Pick<Person, 'hiddenAt' | 'coldPitch'> & Partial<Pick<Person, 'linkedinConnectedOn'>>;

/**
 * The brief that picks today's cards: the newest daily or welcome one. The week's recap is not one (it has no cards),
 * so a Sunday recap must not change which cards count as worth sending today.
 */
export function newestCardsBrief<B extends Pick<Brief, 'kind' | 'generatedAt'>>(briefs: B[]): B | undefined {
  return briefs
    .filter((b) => b.kind !== 'recap')
    .sort((a, b) => b.generatedAt.localeCompare(a.generatedAt))[0];
}

/** The same answer from rows already read (the Drafts page has them); `waitingCount` reads them itself. */
export function waitingFrom(input: {
  suggestions: Suggestion[];
  outbound: OutboundMessage[];
  /** the newest brief, which picks the cards worth sending today */
  latest?: Pick<Brief, 'suggestionIds'>;
  /** the student's Send to many batches */
  batches?: {
    id: string;
    name: string;
    draftIds: string[];
    createdAt: string;
    /** drafts that were there before the batch: not its messages, counted as what they are */
    keptDraftIds?: string[];
  }[];
  /** the people the rows are for, so someone hidden or a cold pitch is left out */
  people?: ReadonlyMap<string, PersonKept>;
  /**
   * People Orbit never brings up on its own though not flagged yet (engine/coldPitch.ts `notVolunteeredAmong`): their
   * questions are not things to decide. Pass it where it was read; the marks alone hold without it.
   */
  quiet?: ReadonlySet<string>;
  now?: Date;
}): WaitingOnYou {
  const now = input.now ?? new Date();
  const batches = input.batches ?? [];
  // the batch's own messages; a draft it only borrowed stays a card or a started draft
  const ownOf = (b: { draftIds: string[]; keptDraftIds?: string[] }) =>
    b.draftIds.filter((id) => !b.keptDraftIds?.includes(id));
  const inBatch = new Set(batches.flatMap(ownOf));
  const hidden = (personId: string) => !!input.people?.get(personId)?.hiddenAt;
  const { forToday, later } = draftLists(input.suggestions, input.outbound, input.latest, now, input.people);
  // a LinkedIn note kept for after a request is accepted waits on them, not on the student: not listed or counted
  // until they accept (Coming up says it is waiting)
  const started = startedDrafts(input.outbound).filter(
    (o) =>
      !hidden(o.personId) &&
      !inBatch.has(o.id) &&
      afterAcceptState(o, input.people?.get(o.personId)) !== 'waiting',
  );
  const handedOff = input.outbound.filter((o) => o.status === 'handed_off' && !hidden(o.personId));
  const waitingBatches: WaitingBatch[] = [];
  const byId = new Map(input.outbound.map((o) => [o.id, o]));
  for (const b of batches) {
    if (now.getTime() - Date.parse(b.createdAt) > BATCH_DAYS * 86_400_000) continue;
    const waitingIn = (ids: string[]) => ids.filter((id) => byId.get(id)?.status === 'draft').length;
    // listed only while it has messages of its own; the number is the messages the batch page lists (a draft it
    // borrowed is one of them), so the Drafts line and the page it opens say the same
    // a Send to many batch is no longer a row in Drafts ("Messages to 66 people, not approved yet"), and not counted:
    // its messages stay saved and open from the batch's own page, never ninety rows here
    if (LIST_BATCHES && waitingIn(ownOf(b)))
      waitingBatches.push({
        id: b.id,
        name: b.name,
        unsent: waitingIn(b.draftIds),
        kept: waitingIn(b.keptDraftIds ?? []),
      });
  }
  const decisions = decisionCards(input.suggestions, input.latest, input.people, now, input.quiet);
  const people = new Set<string>();
  for (const s of forToday) if (s.personId) people.add(s.personId);
  for (const o of [...started, ...handedOff]) people.add(o.personId);
  return {
    cards: forToday,
    later,
    started,
    handedOff,
    batches: waitingBatches,
    batchUnsent: waitingBatches.reduce((n, b) => n + b.unsent, 0),
    // a batch is one item: the student approves or throws away the whole of it
    count: forToday.length + started.length + handedOff.length + waitingBatches.length,
    people: people.size,
    decisions,
  };
}

/**
 * Today's cards that are not messages, for people the student can see: the same cards the morning deck asks about.
 * A duplicate question about two different LinkedIn profiles is never one of them (two profiles are two people).
 */
function decisionCards(
  suggestions: Suggestion[],
  latest: Pick<Brief, 'suggestionIds'> | undefined,
  people: ReadonlyMap<string, PersonKept & Partial<Person>> | undefined,
  now: Date,
  quiet?: ReadonlySet<string>,
): Suggestion[] {
  const twoProfiles = (s: Suggestion) => {
    if (s.kind !== 'confirm_merge' || !s.personId) return false;
    const a = people?.get(s.personId) as Person | undefined;
    const b = people?.get(s.payload.otherPersonId as string) as Person | undefined;
    return !!a && !!b && differentLinkedInProfiles(a, b);
  };
  const live = suggestions.filter(
    (s) =>
      !isMessageSuggestion(s.kind) &&
      !(people && s.personId && keptOutOfSuggestions(people.get(s.personId))) &&
      !(s.personId && quiet?.has(s.personId)) &&
      !twoProfiles(s) &&
      (s.status === 'pending' ||
        (s.status === 'snoozed' && !!s.snoozedUntil && new Date(s.snoozedUntil) <= now)),
  );
  return todayCards(live, latest, now).cards;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * What is waiting, in words, from the shared numbers: "6 messages to send, 4 things to decide". A batch is one of the
 * messages, said apart ("6 messages and 1 batch to send"). The chat's answer, the morning brief and the brief card
 * all say it this way, so the same number is never worded two ways (audit V-3).
 */
export function waitingLine(x: { messages: number; batches?: number; decisions?: number }): string {
  return [
    x.messages ? `${waitingMessages(x)} to send` : '',
    x.decisions ? `${plural(x.decisions, 'thing')} to decide` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** The messages part alone: "6 messages", "5 messages and 1 batch", "1 batch". A batch is one of the messages. */
export function waitingMessages(x: { messages: number; batches?: number }): string {
  const batches = Math.min(x.batches ?? 0, x.messages);
  const single = x.messages - batches;
  if (!batches) return plural(x.messages, 'message');
  return single
    ? `${plural(single, 'message')} and ${plural(batches, 'batch', 'batches')}`
    : plural(batches, 'batch', 'batches');
}

/** "6 messages are waiting for you": the same number said as a plain sentence (the chat's greeting and nudges). */
export function waitingStatement(x: { messages: number; batches?: number }): string {
  const singular = x.messages === 1;
  return `${waitingMessages(x)} ${singular ? 'is' : 'are'} waiting for you.`;
}

/**
 * What is waiting on this student, read from this browser's data. The things to decide leave out a question from
 * someone whose messages read as selling (`notVolunteeredAmong`), flagged or not; `count` never needs that read.
 */
export async function readWaiting(userId: string, now = new Date()): Promise<WaitingOnYou> {
  return readWaitingRows(userId, now, true);
}

async function readWaitingRows(userId: string, now: Date, decisions: boolean): Promise<WaitingOnYou> {
  // by state, through the index: this is the badge on every page, and most cards were decided and most messages sent
  // long ago. In a live query it also runs again only when a card or a message enters or leaves one of these states.
  const [suggestions, outbound, briefs, batches] = await Promise.all([
    suggestionsIn(userId, 'pending', 'snoozed'),
    outboundIn(userId, 'draft', 'queued', 'sending', 'handed_off', 'failed'),
    db.briefs.where('userId').equals(userId).toArray(),
    db.batches.where('userId').equals(userId).toArray(),
  ]);
  const latest = newestCardsBrief(briefs);
  // only the people the rows are for: reading the whole address book on every change would be the slow part
  const live = suggestions;
  const ids = [
    ...new Set([
      ...live.filter((s) => s.personId).map((s) => s.personId!),
      // the other profile of a "same person?" question: two profiles are two people
      ...live.map((s) => s.payload.otherPersonId).filter((id): id is string => typeof id === 'string'),
      ...outbound.filter((o) => o.status === 'draft' || o.status === 'handed_off').map((o) => o.personId),
    ]),
  ];
  const found = await db.people.bulkGet(ids);
  const people = new Map(found.filter((p): p is Person => !!p).map((p) => [p.id, p]));
  const askers = live.filter((s) => s.kind === 'needs_you' && !s.payload.closed).map((s) => s.personId);
  const quiet =
    decisions && askers.length
      ? await notVolunteeredAmong(userId, askers).catch(() => new Set<string>())
      : undefined;
  return waitingFrom({ suggestions, outbound, latest, batches, people, quiet, now });
}

/**
 * How many messages are waiting on the student: the one number for the Drafts badge, the To send tab, the morning
 * brief and the home line (`waitingFrom(...).people` for "people are waiting").
 */
export async function waitingCount(userId: string, now = new Date()): Promise<number> {
  return (await readWaitingRows(userId, now, false)).count;
}
