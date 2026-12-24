/**
 * "Not interested" and "A bot or selling to me", said about someone who wrote: one word from the student and they are
 * gone from everything Orbit brings up. Their pipeline card goes (a warm-up stops with it), what was waiting to be
 * sent to them is held back, and they are hidden: off Today, People, Drafts, Messages, the map and Discover, never
 * suggested, and Orbit refuses to write to them. Someone selling is also marked as that, for good.
 *
 * Nothing is deleted: they are under Hidden in People, and Undo puts back the card, the mark and the person. A message
 * that was held back stays a draft and a stopped warm-up stays stopped, so nothing goes out because of an Undo.
 */
import {
  type ChatStage,
  type CoffeeChat,
  type ColdPitchMark,
  studentColdPitchMark,
  type User,
} from '@orbit/core';
import { db } from '../db/schema';
import { hidePerson, unhidePerson } from './people';
import { holdWaiting, putBackOnPipeline, takeOffPipeline } from './pipelineRemove';

export type DropReason = 'not_interested' | 'selling';

export interface Dropped {
  personId: string;
  reason: DropReason;
  /** the cards taken off, with the stage each was in */
  cards: { chat: Pick<CoffeeChat, 'id' | 'personId'>; from: ChatStage }[];
  /** the mark before, when `selling` changed it */
  before: ColdPitchMark | undefined;
}

export type DropOutcome = { ok: true; dropped: Dropped } | { ok: false; message: string };

export async function dropPerson(
  user: User,
  personId: string,
  reason: DropReason,
  now = new Date(),
): Promise<DropOutcome> {
  const person = await db.people.get(personId);
  if (!person || person.userId !== user.id) return { ok: false, message: 'They are no longer in Orbit.' };
  const chats = await db.chats
    .where('personId')
    .equals(personId)
    .filter((c) => c.userId === user.id && c.stage !== 'archived')
    .toArray();
  const cards: Dropped['cards'] = [];
  const putBack = async () => {
    for (const c of [...cards].reverse()) await putBackOnPipeline(user, c.chat, c.from);
  };
  for (const c of chats) {
    const r = await takeOffPipeline(user, c.id, now);
    if (!r.ok) {
      await putBack();
      return r;
    }
    cards.push({ chat: { id: c.id, personId }, from: r.from });
  }
  // a message can be waiting for someone with no card
  const rest = await holdWaiting(user, personId, now);
  if (!rest.ok) {
    await putBack();
    return rest;
  }
  if (reason === 'selling') await db.people.update(personId, { coldPitch: studentColdPitchMark(true, now) });
  await hidePerson(personId, now);
  return { ok: true, dropped: { personId, reason, cards, before: person.coldPitch } };
}

export async function undoDrop(user: Pick<User, 'id'>, d: Dropped): Promise<void> {
  if (d.reason === 'selling') await db.people.update(d.personId, { coldPitch: d.before });
  await unhidePerson(d.personId);
  for (const c of [...d.cards].reverse()) await putBackOnPipeline(user, c.chat, c.from);
}
