/**
 * Pipeline cards Orbit opens by itself, from what it reads in the background: a thread the student wrote in, an
 * introduction by email, a meeting on the calendar, a note about a conversation. The detection stays, but such a card
 * says where it came from ("Found in your email"), and one click says "Not a networking chat": the card is archived,
 * with Undo, and Orbit stops reading that thread as a chat, so the next sync does not bring the card back.
 *
 * What is blocked is kept in this browser (db.kv): the thread when the card has one; otherwise the person, for
 * detection from the calendar and from notes only (a thread the student later writes them in is new evidence).
 */
import type { ChatStage, CoffeeChat, User } from '@orbit/core';
import { db } from '../db/schema';
import { applyStage, type StageEventRow } from './stages';

interface Blocked {
  threads: string[];
  people: string[];
}

const KEY = (userId: string) => `notNetworking:${userId}`;

async function read(userId: string): Promise<Blocked> {
  const v = (await db.kv.get(KEY(userId)))?.value as Partial<Blocked> | undefined;
  return { threads: v?.threads ?? [], people: v?.people ?? [] };
}

/**
 * Whether Orbit may open (or move) a card from this evidence. A blocked thread is never read as a chat again; with
 * no thread (a calendar event, a note), a blocked person gets no card from those.
 */
export async function detectionBlocked(
  userId: string,
  from: { threadId?: string; personId?: string },
): Promise<boolean> {
  const b = await read(userId);
  if (!b.threads.length && !b.people.length) return false;
  if (from.threadId) return b.threads.includes(from.threadId);
  return !!from.personId && b.people.includes(from.personId);
}

/** Where a card Orbit opened by itself came from, in the words the card shows; undefined for one the student made. */
export function detectedLabel(
  chat: Pick<CoffeeChat, 'source' | 'threadId' | 'introducedAt' | 'scheduledEventId'>,
): string | undefined {
  const byOrbit =
    chat.source === 'detected' || (chat.source === 'reach' && !!chat.introducedAt && !!chat.threadId);
  if (!byOrbit) return undefined;
  if (chat.threadId) return 'Found in your email';
  if (chat.scheduledEventId) return 'Found in your calendar';
  return 'Added by Orbit from your calendar or notes';
}

export interface NotNetworkingUndo {
  chatId: string;
  from: ChatStage;
  threadId?: string;
  personId?: string;
  /** when the chat entered the stage it was in, so Undo does not reset its days in stage */
  enteredAt?: string;
}

/** "Not a networking chat": archive the card and stop detecting it again. Returns what Undo needs. */
export async function markNotNetworking(
  user: Pick<User, 'id'>,
  chat: CoffeeChat,
  now = new Date(),
): Promise<NotNetworkingUndo> {
  const undo: NotNetworkingUndo = {
    chatId: chat.id,
    from: chat.stage,
    enteredAt: chat.stageEnteredAt,
    ...(chat.threadId ? { threadId: chat.threadId } : { personId: chat.personId }),
  };
  const b = await read(user.id);
  if (undo.threadId && !b.threads.includes(undo.threadId)) b.threads.push(undo.threadId);
  if (undo.personId && !b.people.includes(undo.personId)) b.people.push(undo.personId);
  await db.kv.put({
    key: KEY(user.id),
    value: { threads: b.threads.slice(-2000), people: b.people.slice(-2000) },
  });
  if (chat.stage !== 'archived') await applyStage(chat, 'archived', 'user', 'user:not_networking', { now });
  return undo;
}

/** Undo: the card is back in its stage, and Orbit reads the thread as a chat again. */
export async function undoNotNetworking(user: Pick<User, 'id'>, undo: NotNetworkingUndo): Promise<void> {
  const b = await read(user.id);
  await db.kv.put({
    key: KEY(user.id),
    value: {
      threads: b.threads.filter((t) => t !== undo.threadId),
      people: b.people.filter((p) => p !== undo.personId),
    },
  });
  const chat = await db.chats.get(undo.chatId);
  if (chat && chat.stage === 'archived' && undo.from !== 'archived') {
    // an Undo from an older toast carries no time: the stage event of the archive holds it
    const moved = undo.enteredAt
      ? undefined
      : ((await db.stageEvents.where('chatId').equals(chat.id).toArray()) as StageEventRow[])
          .filter((e) => e.actor === 'user' && e.status === 'applied' && e.toStage === 'archived')
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    const restoreEnteredAt =
      undo.enteredAt ?? (moved?.fromStage === undo.from ? moved.fromEnteredAt : undefined);
    await applyStage(chat, undo.from, 'user', 'user:undo', { restoreEnteredAt });
  }
}
