/**
 * Undo puts a chat back exactly as it was (audit PP-01, PP-07): out of Archived the chat is live on every screen again
 * (Chats, the morning deck, the week review, the board), and its days in stage are not reset.
 */
import type { CalendarEvent, CoffeeChat, Person, User } from '@orbit/core';
import { buildDemoDataset } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { upcomingChats } from './chatsView';
import { isChatEvent } from './morning';
import { markNotNetworking, undoNotNetworking } from './notNetworking';
import { moveChatGuarded, undoStageMove } from './pipeline';
import { runTimedStageRules } from './stages';
import { weekReviewFrom } from './weekReview';

const NOW = new Date('2026-10-06T10:00:00Z');
const DAY = 86_400_000;
let user: User;
let person: Person;

async function chatIn(stage: CoffeeChat['stage'], over: Partial<CoffeeChat> = {}): Promise<CoffeeChat> {
  const ds = buildDemoDataset({ now: NOW });
  const base = ds.chats[0]!;
  const chat: CoffeeChat = {
    ...base,
    id: `c_${stage}_${Math.random().toString(36).slice(2, 8)}`,
    userId: user.id,
    personId: person.id,
    stage,
    stageEnteredAt: new Date(NOW.getTime() - 3 * DAY).toISOString(),
    archivedAt: undefined,
    scheduledEventId: undefined,
    ...over,
  };
  await db.chats.put(chat);
  return chat;
}

beforeEach(async () => {
  await wipeDatabase();
  const ds = buildDemoDataset({ now: NOW });
  user = ds.user;
  person = ds.people[0]!;
  await db.users.put(user);
  await db.settings.put({ ...ds.settings, userId: user.id });
  await db.people.put({ ...person, userId: user.id, hiddenAt: undefined });
  await db.chats.where('userId').equals(user.id).delete();
});

/** What the three screens that read "is this chat live" say about one chat. */
async function screens(chat: CoffeeChat) {
  const chats = await db.chats.where('userId').equals(user.id).toArray();
  const people = await db.people.toArray();
  const chats$ = upcomingChats(
    { events: [], chats, people, notes: [], facts: [], suggestions: [] },
    NOW,
    'UTC',
  );
  const ev = { isCoffeeChat: undefined, chatId: undefined, attendeePersonIds: [chat.personId] } as Pick<
    CalendarEvent,
    'isCoffeeChat' | 'chatId' | 'attendeePersonIds'
  >;
  const review = weekReviewFrom(
    {
      people,
      outbound: [],
      messages: [],
      threads: [],
      chats,
      stageEvents: [],
      events: [],
      notes: [],
      facts: [],
      suggestions: [],
      actionItems: [],
      plans: [],
      weeklyTarget: 5,
    },
    NOW,
    'UTC',
  );
  return {
    onChatsPage: chats$.noTime.some((r) => r.chat?.id === chat.id),
    morningLive: isChatEvent(ev, chats),
    inWeekReview: review.quiet.some((q) => q.personId === chat.personId),
  };
}

describe('Not a networking chat, then Undo (PP-01, PP-07)', () => {
  it('a Scheduling chat is back on Chats and in the morning deck, and keeps its days in stage', async () => {
    const chat = await chatIn('scheduling');
    expect(await screens(chat)).toMatchObject({ onChatsPage: true, morningLive: true });

    const undo = await markNotNetworking(user, (await db.chats.get(chat.id))!, NOW);
    const archived = (await db.chats.get(chat.id))!;
    expect(archived.stage).toBe('archived');
    expect(archived.archivedAt).toBeTruthy();
    expect(await screens(chat)).toMatchObject({ onChatsPage: false, morningLive: false });

    await undoNotNetworking(user, undo);
    const back = (await db.chats.get(chat.id))!;
    expect(back.stage).toBe('scheduling');
    expect(back.archivedAt).toBeUndefined();
    expect(back.stageEnteredAt).toBe(chat.stageEnteredAt);
    expect(await screens(chat)).toMatchObject({ onChatsPage: true, morningLive: true });
  });

  it('an Undo from a toast made before this fix (no stored time) still restores the days in stage', async () => {
    const chat = await chatIn('scheduling');
    const undo = await markNotNetworking(user, (await db.chats.get(chat.id))!, NOW);
    delete undo.enteredAt;
    await undoNotNetworking(user, undo);
    expect((await db.chats.get(chat.id))!.stageEnteredAt).toBe(chat.stageEnteredAt);
  });

  it('the week review still lists a quiet chat after the round trip', async () => {
    // went quiet (a week after the last message) on Sunday Oct 4, inside the week being reviewed
    const wrote = new Date(NOW.getTime() - 9 * DAY).toISOString();
    const chat = await chatIn('outreach_sent', {
      lastOutboundAt: wrote,
      lastInboundAt: undefined,
      stageEnteredAt: wrote,
    });
    const undo = await markNotNetworking(user, (await db.chats.get(chat.id))!, NOW);
    expect((await screens(chat)).inWeekReview).toBe(false);
    await undoNotNetworking(user, undo);
    const after = await screens(chat);
    expect((await db.chats.get(chat.id))!.archivedAt).toBeUndefined();
    expect(after.inWeekReview).toBe(true);
  });
});

describe('Move to, then Undo (PP-01, PP-07)', () => {
  it('Undo of a stage move gives the days in stage back', async () => {
    const chat = await chatIn('outreach_sent');
    await moveChatGuarded(user, (await db.chats.get(chat.id))!, 'identified', 'user:move');
    const moved = (await db.chats.get(chat.id))!;
    expect(moved.stage).toBe('identified');
    expect(moved.stageEnteredAt).not.toBe(chat.stageEnteredAt);
    await undoStageMove(chat.id, 'outreach_sent');
    const back = (await db.chats.get(chat.id))!;
    expect(back.stage).toBe('outreach_sent');
    expect(back.stageEnteredAt).toBe(chat.stageEnteredAt);
  });

  it('Undo of "Yes, mark as declined" keeps the seven days', async () => {
    const seven = new Date(NOW.getTime() - 7 * DAY).toISOString();
    const chat = await chatIn('outreach_sent', { stageEnteredAt: seven });
    await moveChatGuarded(user, (await db.chats.get(chat.id))!, 'declined', 'user:declined');
    await undoStageMove(chat.id);
    expect((await db.chats.get(chat.id))!.stageEnteredAt).toBe(seven);
  });

  it('any move out of Archived clears archivedAt', async () => {
    const chat = await chatIn('scheduling');
    await moveChatGuarded(user, (await db.chats.get(chat.id))!, 'archived', 'user:move');
    expect((await db.chats.get(chat.id))!.archivedAt).toBeTruthy();
    await moveChatGuarded(user, (await db.chats.get(chat.id))!, 'replied', 'user:move');
    const live = (await db.chats.get(chat.id))!;
    expect(live.stage).toBe('replied');
    expect(live.archivedAt).toBeUndefined();
  });
});

describe('a row an older build left half archived', () => {
  it('is made live again by the timed rules, with no migration', async () => {
    const chat = await chatIn('scheduling', { archivedAt: NOW.toISOString() });
    expect((await screens(chat)).onChatsPage).toBe(false);
    await runTimedStageRules(user.id, 3, NOW);
    expect((await db.chats.get(chat.id))!.archivedAt).toBeUndefined();
    expect((await screens(chat)).onChatsPage).toBe(true);
  });
});

describe('the board order', () => {
  it('a move stamps the chat with the time it is given, so a group move keeps its order', async () => {
    const chat = await chatIn('outreach_sent');
    const at = new Date(NOW.getTime() - 5);
    await moveChatGuarded(user, (await db.chats.get(chat.id))!, 'replied', 'user:drag', { now: at });
    expect((await db.chats.get(chat.id))!.updatedAt).toBe(at.toISOString());
  });

  it('Undo puts back the last-changed time, so the card returns to the same place in its column', async () => {
    const was = new Date(NOW.getTime() - 2 * DAY).toISOString();
    const chat = await chatIn('outreach_sent', { updatedAt: was });
    await moveChatGuarded(user, (await db.chats.get(chat.id))!, 'replied', 'user:drag');
    expect((await db.chats.get(chat.id))!.updatedAt).not.toBe(was);
    await undoStageMove(chat.id, 'outreach_sent', was);
    const back = (await db.chats.get(chat.id))!;
    expect(back.stage).toBe('outreach_sent');
    expect(back.updatedAt).toBe(was);
  });

  it('a time from the future or no time at all is not put back', async () => {
    const chat = await chatIn('outreach_sent');
    await moveChatGuarded(user, (await db.chats.get(chat.id))!, 'replied', 'user:drag');
    await undoStageMove(chat.id, 'outreach_sent', '2999-01-01T00:00:00Z');
    expect(new Date((await db.chats.get(chat.id))!.updatedAt).getFullYear()).toBeLessThan(2999);
  });
});
