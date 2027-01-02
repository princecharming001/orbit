/**
 * "Not interested" / "A bot or selling to me": the person leaves the pipeline and every list, nothing waiting goes out,
 * nothing is deleted, and Undo puts them back where they were.
 */
import type { CoffeeChat, OutboundMessage, User } from '@orbit/core';
import { buildDemoDataset, isColdPitch } from '@orbit/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { dropPerson, undoDrop } from './dropPerson';
import { detectionBlocked } from './notNetworking';

// a card whose move does not go through
const stuck = vi.hoisted(() => ({ card: '' }));
vi.mock('./stages', async (original) => {
  const real = await original<typeof import('./stages')>();
  return {
    ...real,
    applyStage: async (...a: Parameters<typeof real.applyStage>) =>
      a[0].id === stuck.card ? 'rejected' : real.applyStage(...a),
  };
});

const NOW = new Date('2026-10-05T16:00:00Z');
const ENTERED = '2026-09-28T15:00:00.000Z';
let user: User;

const chat = (id: string, over: Partial<CoffeeChat> = {}) =>
  db.chats.put({
    id,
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
const queued = (over: Partial<OutboundMessage> = {}) =>
  db.outbound.put({
    id: 'm1',
    userId: user.id,
    personId: 'p1',
    channel: 'linkedin',
    kind: 'reply',
    body: 'Hi',
    status: 'queued',
    sendAt: '2026-10-06T16:00:00.000Z',
    createdAt: ENTERED,
    ...over,
  } as unknown as OutboundMessage);
const drop = async (reason: 'not_interested' | 'selling') => {
  const o = await dropPerson(user, 'p1', reason, NOW);
  if (!o.ok) throw new Error(o.message);
  return o.dropped;
};

beforeEach(async () => {
  await wipeDatabase();
  stuck.card = '';
  const ds = buildDemoDataset({ now: NOW });
  user = ds.user;
  await db.users.put(user);
  await db.settings.put({ ...ds.settings, userId: user.id });
  await db.people.put({ ...ds.people[0]!, id: 'p1', userId: user.id, coldPitch: undefined });
});

describe('dropPerson', () => {
  it('takes them off the pipeline and hides them, deletes nothing, and Undo puts it all back', async () => {
    await chat('c1');
    const d = await drop('not_interested');
    expect((await db.chats.get('c1'))?.stage).toBe('archived');
    const gone = (await db.people.get('p1'))!;
    expect(gone.hiddenAt).toBe(NOW.toISOString());
    expect(isColdPitch(gone)).toBe(false);
    expect(await detectionBlocked(user.id, { personId: 'p1' })).toBe(true);

    await undoDrop(user, d);
    expect(await db.chats.get('c1')).toMatchObject({ stage: 'replied', stageEnteredAt: ENTERED });
    expect((await db.people.get('p1'))?.hiddenAt).toBeUndefined();
    expect(await detectionBlocked(user.id, { personId: 'p1' })).toBe(false);
  });

  it('marks a bot or a seller as one, and Undo gives back the mark they had', async () => {
    const d = await drop('selling');
    expect(isColdPitch((await db.people.get('p1'))!)).toBe(true);
    await undoDrop(user, d);
    const back = (await db.people.get('p1'))!;
    expect(isColdPitch(back)).toBe(false);
    expect(back.hiddenAt).toBeUndefined();
  });

  it('holds back a message waiting for its time, with no card too, and Undo does not send it', async () => {
    await queued();
    const d = await drop('not_interested');
    expect((await db.outbound.get('m1'))?.status).toBe('draft');
    await undoDrop(user, d);
    expect((await db.outbound.get('m1'))?.status).toBe('draft');
  });

  it('leaves everything as it was when one card cannot be taken off', async () => {
    await chat('c1');
    await chat('c2', { stage: 'outreach_sent' });
    stuck.card = 'c2';
    const o = await dropPerson(user, 'p1', 'selling', NOW);
    expect(o.ok).toBe(false);
    expect((await db.chats.get('c1'))?.stage).toBe('replied');
    expect((await db.chats.get('c2'))?.stage).toBe('outreach_sent');
    const p = (await db.people.get('p1'))!;
    expect(p.hiddenAt).toBeUndefined();
    expect(isColdPitch(p)).toBe(false);
  });

  it("refuses someone else's person", async () => {
    await db.people.update('p1', { userId: 'other' });
    expect((await dropPerson(user, 'p1', 'not_interested', NOW)).ok).toBe(false);
    expect((await db.people.get('p1'))?.hiddenAt).toBeUndefined();
  });
});
