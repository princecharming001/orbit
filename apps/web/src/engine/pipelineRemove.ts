/**
 * "Remove from pipeline" on a board card, at any stage. The card goes and the person stays in People with everything
 * Orbit knows about them. Nothing more happens to them on Orbit's side: a warm-up under way is stopped, a message
 * waiting for its time is held back, a follow-up kept until they accept a connection request no longer goes on its
 * own (core linkedin/afterAccept.ts `offPipeline`), and what Orbit reads later in the calendar
 * or that thread does not open a card for them again. Adding them by hand still does (engine/pipelineAdd.ts).
 *
 * Underneath the chat is archived rather than deleted, so its history stays, "Show closed" still finds it, and Undo
 * puts the card back where it was.
 */
import {
  afterAcceptApproved,
  afterAcceptState,
  type ChatStage,
  type CoffeeChat,
  type User,
} from '@orbit/core';
import { db } from '../db/schema';
import { allowDetection, blockDetection } from './notNetworking';
import { undoStageMove } from './pipeline';
import { undoQueued } from './send';
import { applyStage } from './stages';
import { stopWarmUp } from './warmupAuto';

/** A message about to go (the undo window after Send) is the student's own tap and goes; one due later is waiting. */
const WAITING_MS = 60_000;

export type RemoveOutcome =
  | {
      ok: true;
      from: ChatStage;
      /** a warm-up Orbit was running was stopped (it cannot be picked up again where it left off) */
      stopped: boolean;
      /** messages that were waiting for their time and are held back now */
      held: number;
    }
  | { ok: false; message: string };

/** Hold back what is waiting for its time to go to them; one that cannot be stopped is said, not passed over. */
export async function holdWaiting(
  user: User,
  personId: string,
  now = new Date(),
): Promise<{ ok: true; held: number } | { ok: false; message: string }> {
  const waiting = await db.outbound
    .where('personId')
    .equals(personId)
    .filter(
      (o) =>
        ['approved', 'queued', 'scheduled'].includes(o.status) &&
        (!o.sendAt || new Date(o.sendAt).getTime() > now.getTime() + WAITING_MS),
    )
    .toArray();
  let held = 0;
  for (const o of waiting) {
    if (await undoQueued(user, o.id)) held++;
    else {
      // it may have gone in the meantime; one still waiting would go to someone the student took off
      const after = await db.outbound.get(o.id);
      if (after && ['approved', 'queued', 'scheduled'].includes(after.status))
        return {
          ok: false,
          message: 'A message to them is still waiting to send. Cancel it, then remove them.',
        };
    }
  }
  // a follow-up approved to go on its own once they accept a connection request: off the pipeline it keeps its words
  // and waits for a tap instead (core `offPipeline`, and the server's sending/requests.ts), so it is said as held
  const person = await db.people.get(personId);
  held += (await db.outbound.where('personId').equals(personId).toArray()).filter(
    (o) => afterAcceptState(o, person) === 'waiting' && afterAcceptApproved(o, now),
  ).length;
  return { ok: true, held };
}

export async function takeOffPipeline(user: User, chatId: string, now = new Date()): Promise<RemoveOutcome> {
  let chat = await db.chats.get(chatId);
  if (!chat || chat.userId !== user.id || chat.stage === 'archived')
    return { ok: false, message: 'That card is already off your pipeline.' };

  // what would still reach them goes first: a card is not taken off while Orbit goes on writing to them
  const stopped = chat.warmUp?.auto?.status === 'running';
  if (stopped) {
    const r = await stopWarmUp(user, chat.id, now);
    if (!r.ok) return { ok: false, message: r.message };
  }
  const { personId } = chat;
  const waiting = await holdWaiting(user, personId, now);
  if (!waiting.ok) return waiting;
  const { held } = waiting;

  // stopping the warm-up moved the chat: Undo goes back to where it stands now
  chat = (await db.chats.get(chatId)) ?? chat;
  const from = chat.stage;
  await blockDetection(user.id, { threadId: chat.threadId, personId });
  const moved = await applyStage(chat, 'archived', 'user', 'user:removed', { now });
  if (moved !== 'applied') {
    await allowDetection(user.id, personId);
    return { ok: false, message: 'That did not go through. Try again.' };
  }
  return { ok: true, from, stopped, held };
}

/** Undo: the card is back in its stage with the days it had there, and Orbit reads their chats again. */
export async function putBackOnPipeline(
  user: Pick<User, 'id'>,
  chat: Pick<CoffeeChat, 'id' | 'personId'>,
  from: ChatStage,
  /** the chat's last-changed time before it was removed: its card goes back to the same place */
  restoreUpdatedAt?: string,
): Promise<void> {
  await allowDetection(user.id, chat.personId);
  await undoStageMove(chat.id, from, restoreUpdatedAt);
}
