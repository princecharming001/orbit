/**
 * PL-15: a message opened in LinkedIn waits as "Did it go out?"; once the chat moves to or past the stage that message
 * would have put it in, the question is gone (not marked sent), so Drafts and Home never show it beside the next step.
 */
import type {
  ChatStage,
  CoffeeChat,
  MessageKind,
  OutboundMessage,
  Person,
  Suggestion,
  User,
} from '@orbit/core';
import { buildDemoDataset } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { moveChatGuarded } from './pipeline';
import { readWaiting } from './waiting';

const NOW = new Date('2026-10-06T10:00:00Z');
const AT = NOW.toISOString();
let user: User;
let person: Person;

async function chatIn(stage: ChatStage): Promise<CoffeeChat> {
  const base = buildDemoDataset({ now: NOW }).chats[0]!;
  const chat: CoffeeChat = {
    ...base,
    id: `c_${stage}`,
    userId: user.id,
    personId: person.id,
    stage,
    stageEnteredAt: AT,
    archivedAt: undefined,
    completedAt: undefined,
    scheduledEventId: undefined,
  };
  await db.chats.put(chat);
  return chat;
}

const handedOff = async (kind: MessageKind, over: Partial<OutboundMessage> = {}) => {
  const o = {
    id: `o_${kind}`,
    userId: user.id,
    personId: person.id,
    channel: 'linkedin',
    kind,
    bodyDraft: 'Hi',
    status: 'handed_off',
    generatedBy: 'template',
    createdAt: AT,
    ...over,
  } as OutboundMessage;
  await db.outbound.put(o);
  return o;
};

beforeEach(async () => {
  await wipeDatabase();
  const ds = buildDemoDataset({ now: NOW });
  user = ds.user;
  person = { ...ds.people[0]!, userId: user.id, hiddenAt: undefined };
  await db.users.put(user);
  await db.settings.put({ ...ds.settings, userId: user.id });
  await db.people.put(person);
  await db.chats.where('userId').equals(user.id).delete();
  await db.outbound.where('userId').equals(user.id).delete();
  await db.suggestions.where('userId').equals(user.id).delete();
});

describe('a hand-off whose stage the chat moved past (PL-15)', () => {
  it('a scheduling message opened in LinkedIn is gone once the chat is Completed, and the waiting list drops it', async () => {
    const chat = await chatIn('scheduling');
    await handedOff('schedule');
    expect((await readWaiting(user.id, NOW)).handedOff).toHaveLength(1);
    await moveChatGuarded(user, chat, 'completed', 'user:move', { force: true, now: NOW });
    expect((await db.outbound.get('o_schedule'))!.status).toBe('cancelled');
    // Home, Drafts and the badge read the same list: nothing is left asking "Did it go out?"
    expect((await readWaiting(user.id, NOW)).handedOff).toHaveLength(0);
  });

  it('a first message opened in LinkedIn is gone once they replied', async () => {
    const chat = await chatIn('identified');
    await handedOff('outreach');
    await moveChatGuarded(user, chat, 'replied', 'user:move', { now: NOW });
    expect((await db.outbound.get('o_outreach'))!.status).toBe('cancelled');
  });

  it('the card that raised it goes too', async () => {
    const chat = await chatIn('scheduling');
    await handedOff('schedule', { suggestionId: 's1' });
    await db.suggestions.put({
      id: 's1',
      userId: user.id,
      kind: 'schedule_propose',
      personId: person.id,
      chatId: chat.id,
      priorityScore: 50,
      reasonText: 'Find a time',
      signals: {},
      payload: {},
      status: 'pending',
      dedupeKey: 's1',
      createdAt: AT,
      outboundMessageId: 'o_schedule',
    } as Suggestion);
    await moveChatGuarded(user, chat, 'scheduled', 'user:move', { now: NOW });
    expect((await db.suggestions.get('s1'))!.status).toBe('expired');
  });

  it('a thank-you opened in LinkedIn stays while the chat is only Completed, and goes at Thanked', async () => {
    const chat = await chatIn('scheduled');
    await handedOff('thank_you');
    await moveChatGuarded(user, chat, 'completed', 'user:move', { now: NOW, force: true });
    // Completed is before Thanked: the question is still a real one
    expect((await db.chats.get(chat.id))!.stage).toBe('completed');
    expect((await db.outbound.get('o_thank_you'))!.status).toBe('handed_off');
    await moveChatGuarded(user, (await db.chats.get(chat.id))!, 'followed_up', 'user:move', { now: NOW });
    expect((await db.outbound.get('o_thank_you'))!.status).toBe('cancelled');
  });

  it("another person's hand-off is left alone", async () => {
    const chat = await chatIn('scheduling');
    await handedOff('schedule', { id: 'o_other', personId: 'someone-else' });
    await moveChatGuarded(user, chat, 'completed', 'user:move', { force: true, now: NOW });
    expect((await db.outbound.get('o_other'))!.status).toBe('handed_off');
  });
});
