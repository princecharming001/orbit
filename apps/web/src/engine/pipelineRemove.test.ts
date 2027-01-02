/**
 * "Remove from pipeline": the card goes from any stage and the person stays; what would still reach them (a
 * message waiting for its time) is held back; Orbit does not open a card for them again by itself; Undo, or
 * adding them again, puts things back.
 */
import type { CoffeeChat, OutboundMessage, User } from '@orbit/core';
import { buildDemoDataset } from '@orbit/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { detectionBlocked } from './notNetworking';
import { addToPipeline } from './pipelineAdd';
import { putBackOnPipeline, takeOffPipeline } from './pipelineRemove';

// a message that cannot be held back: the server did not answer, or would not let go of it
const hold = vi.hoisted(() => ({ refuse: false }));
vi.mock('./send', async (original) => {
  const real = await original<typeof import('./send')>();
  return {
    ...real,
    undoQueued: async (u: User, id: string) => (hold.refuse ? false : real.undoQueued(u, id)),
  };
});

const NOW = new Date('2026-10-05T16:00:00Z');
const ENTERED = '2026-09-28T15:00:00.000Z';
let user: User;

const chat = (over: Partial<CoffeeChat> = {}) =>
  db.chats.put({
    id: 'c1',
    userId: user.id,
    personId: 'p1',
    stage: 'replied',
    stageEnteredAt: ENTERED,
    source: 'manual',
    goalTags: [],
    bumpCount: 0,
    priority: 2,
    createdAt: ENTERED,
    updatedAt: ENTERED,
    ...over,
  } as CoffeeChat);
const message = (id: string, over: Partial<OutboundMessage>) =>
  db.outbound.put({
    id,
    userId: user.id,
    personId: 'p1',
    chatId: 'c1',
    channel: 'linkedin',
    kind: 'outreach',
    body: 'Hi',
    status: 'queued',
    createdAt: ENTERED,
    ...over,
  } as OutboundMessage);

beforeEach(async () => {
  await wipeDatabase();
  hold.refuse = false;
  const ds = buildDemoDataset({ now: NOW });
  user = ds.user;
  await db.users.put(user);
  await db.settings.put({ ...ds.settings, userId: user.id });
  await db.people.put({ ...ds.people[0]!, id: 'p1', userId: user.id });
});

describe('takeOffPipeline', () => {
  it('takes the card off at any stage, keeps the person, and Undo restores the stage with its days', async () => {
    for (const stage of ['identified', 'outreach_sent', 'replied', 'scheduled', 'nurturing'] as const) {
      await db.stageEvents.clear();
      await chat({ stage, archivedAt: undefined });
      const r = await takeOffPipeline(user, 'c1', NOW);
      expect(r).toEqual({ ok: true, from: stage, held: 0 });
      expect((await db.chats.get('c1'))?.stage).toBe('archived');
      expect(await db.people.get('p1')).toBeDefined();
      await putBackOnPipeline(user, { id: 'c1', personId: 'p1' }, stage);
      expect(await db.chats.get('c1')).toMatchObject({ stage, stageEnteredAt: ENTERED });
    }
  });

  it('is not opened again from their thread or the calendar, until Undo or adding them by hand', async () => {
    await chat({ threadId: 't1' });
    const blocked = async () => [
      await detectionBlocked(user.id, { threadId: 't1' }),
      await detectionBlocked(user.id, { personId: 'p1' }),
    ];
    await takeOffPipeline(user, 'c1', NOW);
    expect(await blocked()).toEqual([true, true]);
    await putBackOnPipeline(user, { id: 'c1', personId: 'p1' }, 'replied');
    expect(await blocked()).toEqual([false, false]);
    await takeOffPipeline(user, 'c1', NOW);
    expect((await addToPipeline(user, 'p1'))?.added).toBe(true);
    expect(await blocked()).toEqual([false, false]);
  });

  it('holds back a message waiting for its time, and leaves one just sent to go', async () => {
    await chat();
    await message('later', { sendAt: '2026-10-06T16:00:00.000Z' });
    await message('now', { sendAt: '2026-10-05T16:00:05.000Z' });
    expect(await takeOffPipeline(user, 'c1', NOW)).toMatchObject({ ok: true, held: 1 });
    expect((await db.outbound.get('later'))?.status).not.toBe('queued');
    expect((await db.outbound.get('now'))?.status).toBe('queued');
  });

  it('a waiting message that cannot be held back: the card stays and says why, and goes once it can', async () => {
    await chat();
    await message('later', { sendAt: '2026-10-06T16:00:00.000Z' });
    hold.refuse = true;
    expect(await takeOffPipeline(user, 'c1', NOW)).toEqual({
      ok: false,
      message: 'A message to them is still waiting to send. Cancel it, then remove them.',
    });
    expect((await db.chats.get('c1'))?.stage).toBe('replied');
    expect(await detectionBlocked(user.id, { personId: 'p1' })).toBe(false);
    hold.refuse = false;
    expect(await takeOffPipeline(user, 'c1', NOW)).toMatchObject({ ok: true, from: 'replied', held: 1 });
    expect((await db.chats.get('c1'))?.stage).toBe('archived');
  });
});
