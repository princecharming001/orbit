/**
 * What is waiting on the student: one definition for the Drafts badge, the To send tab, the morning brief and the home
 * line "Six messages are waiting for you in Drafts" (audit PP-05, CH-25, PL-5).
 *
 * Waiting on you is a message the student has to send or finish:
 * - a message card worth sending today (the To send tab's cards, not the ones that can wait),
 * - a draft the student started themselves and has not sent, and
 * - a message opened in the mail app or LinkedIn and not yet marked as sent.
 *
 * A draft written for a Send to many batch is none of these until the student opens the batch and approves it: ninety
 * drafts written at once are one thing to look at, so they are listed apart (`batches`, and `batchUnsent` for how many
 * messages are in them) and never counted (audit PL-7). The Drafts page says so beside the batch, so a student who
 * sees "66 not approved yet" knows why the badge does not show 66.
 *
 * One number, one meaning (audit PL-5): `count` is the messages waiting, and the Drafts badge, the To send tab, the
 * Home line and the morning brief's "messages to send" all read it from here. The brief names the questions it also
 * asks (a stage to confirm, a chat to prep) apart, and its pill adds them to `count`.
 */
import type { Brief, OutboundMessage, Person, Suggestion } from '@orbit/core';
import { db } from '../db/schema';
import { draftLists, startedDrafts } from './today';

export interface WaitingBatch {
  id: string;
  name: string;
  /** drafts of the batch still not approved */
  unsent: number;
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
  /** Send to many batches with drafts not approved yet: not counted */
  batches: WaitingBatch[];
  /** drafts in those batches not approved yet, all batches together: said beside the batch, never in `count` */
  batchUnsent: number;
  /** cards + started + handed off: the number the badge, the tab, the Home line and the morning brief show */
  count: number;
  /** the different people those are for (never more than `count`) */
  people: number;
}

/** A batch younger than this still lists its unsent drafts under To send. */
const BATCH_DAYS = 30;

type PersonKept = Pick<Person, 'hiddenAt' | 'coldPitch'>;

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
  batches?: { id: string; name: string; draftIds: string[]; createdAt: string }[];
  /** the people the rows are for, so someone hidden or a cold pitch is left out */
  people?: ReadonlyMap<string, PersonKept>;
  now?: Date;
}): WaitingOnYou {
  const now = input.now ?? new Date();
  const batches = input.batches ?? [];
  const inBatch = new Set(batches.flatMap((b) => b.draftIds));
  const hidden = (personId: string) => !!input.people?.get(personId)?.hiddenAt;
  const { forToday, later } = draftLists(input.suggestions, input.outbound, input.latest, now, input.people);
  const started = startedDrafts(input.outbound).filter((o) => !hidden(o.personId) && !inBatch.has(o.id));
  const handedOff = input.outbound.filter((o) => o.status === 'handed_off' && !hidden(o.personId));
  const waitingBatches: WaitingBatch[] = [];
  const byId = new Map(input.outbound.map((o) => [o.id, o]));
  for (const b of batches) {
    if (now.getTime() - Date.parse(b.createdAt) > BATCH_DAYS * 86_400_000) continue;
    const unsent = b.draftIds.filter((id) => byId.get(id)?.status === 'draft').length;
    if (unsent) waitingBatches.push({ id: b.id, name: b.name, unsent });
  }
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
    count: forToday.length + started.length + handedOff.length,
    people: people.size,
  };
}

/** What is waiting on this student, read from this browser's data. */
export async function readWaiting(userId: string, now = new Date()): Promise<WaitingOnYou> {
  const [suggestions, outbound, briefs, batches] = await Promise.all([
    db.suggestions.where('userId').equals(userId).toArray(),
    db.outbound.where('userId').equals(userId).toArray(),
    db.briefs.where('userId').equals(userId).toArray(),
    db.batches.where('userId').equals(userId).toArray(),
  ]);
  const latest = newestCardsBrief(briefs);
  // only the people the rows are for: reading the whole address book on every change would be the slow part
  const ids = [
    ...new Set([
      ...suggestions.filter((s) => s.status === 'pending' && s.personId).map((s) => s.personId!),
      ...outbound.filter((o) => o.status === 'draft' || o.status === 'handed_off').map((o) => o.personId),
    ]),
  ];
  const found = await db.people.bulkGet(ids);
  const people = new Map(found.filter((p): p is Person => !!p).map((p) => [p.id, p]));
  return waitingFrom({ suggestions, outbound, latest, batches, people, now });
}

/**
 * How many messages are waiting on the student: the one number for the Drafts badge, the To send tab, the morning
 * brief and the home line (`waitingFrom(...).people` for "people are waiting").
 */
export async function waitingCount(userId: string, now = new Date()): Promise<number> {
  return (await readWaiting(userId, now)).count;
}
