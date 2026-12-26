import type { CoffeeChat, Person, User } from '@orbit/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';

/** A chat the student moves answers once it has moved; what its new stage calls for is worked out behind. */
const cards = vi.hoisted(() => ({ ends: [] as (() => void)[] }));
vi.mock('./brief', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./brief')>()),
  evaluateImmediateSuggestions: () => new Promise<void>((r) => cards.ends.push(r)),
}));
const { moveChat, moveSettled } = await import('./move');

const user = { id: 'u1', timezone: 'America/New_York' } as User;
const AT = '2026-11-01T12:00:00.000Z';
const fresh = () =>
  ({
    id: 'c1',
    userId: 'u1',
    personId: 'p1',
    stage: 'replied',
    createdAt: AT,
    updatedAt: AT,
  }) as unknown as CoffeeChat;
let chat: CoffeeChat;
const tick = () => new Promise((r) => setTimeout(r, 20));
/** Waits until the card work has started: a fixed 20 ms was not always enough on a busy machine. */
const started = async () => {
  for (let i = 0; i < 200 && !cards.ends.length; i++) await tick();
};

beforeEach(async () => {
  await wipeDatabase();
  cards.ends = [];
  await db.people.put({
    id: 'p1',
    userId: 'u1',
    displayName: 'Ivy Chen',
    firstName: 'Ivy',
    emails: [],
    sources: ['manual'],
    tags: [],
    createdAt: AT,
    updatedAt: AT,
  } as unknown as Person);
  chat = fresh();
  await db.chats.put(chat);
});

describe('moving a chat', () => {
  it('answers once the chat has moved, while its card is still being worked out', async () => {
    expect(await moveChat(user, chat, 'completed', 'user:move', { later: true })).toBe('applied');
    expect((await db.chats.get('c1'))!.stage).toBe('completed');
    let settled = false;
    void moveSettled('c1').then(() => {
      settled = true;
    });
    await started();
    await tick();
    expect(settled).toBe(false);
    cards.ends.shift()!();
    await tick();
    expect(settled).toBe(true);
  });

  it('waits for the card when the caller needs it', async () => {
    let done = false;
    const p = moveChat(user, chat, 'completed', 'user:move').then(() => {
      done = true;
    });
    await started();
    await tick();
    expect(done).toBe(false);
    cards.ends.shift()!();
    await p;
    expect(done).toBe(true);
  });
});
