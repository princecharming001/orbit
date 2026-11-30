/**
 * A pipeline card Orbit opened by itself from a thread: it says where it came from, "Not a networking chat" archives
 * it and stops the thread being read as a chat (the next sync brings no card back), and Undo puts both back.
 */
import type { User } from '@orbit/core';
import { buildDemoDataset } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { ingestEmails, type RawEmail } from './ingest';
import { detectedLabel, detectionBlocked, markNotNetworking, undoNotNetworking } from './notNetworking';

const NOW = new Date('2026-10-05T16:00:00Z');
let user: User;
let seq = 0;

function raw(p: Partial<RawEmail> & { from: string; bodyText: string; sentAt: string }): RawEmail {
  seq++;
  return {
    externalMessageId: `nn${seq}`,
    externalThreadId: 'nn-t1',
    to: [],
    cc: [],
    subject: 'Cornell junior, quick question',
    headers: {},
    ...p,
  };
}
const ALEX = 'Alex Rivera <alex@cornell.edu>';
const OUTREACH =
  "Hi there,\n\nI'm a junior at Cornell studying CS. Would you be open to a brief chat in the next few weeks? I'd really value your perspective.\n\nBest,\nAlex";
const first = () =>
  raw({ from: ALEX, to: ['nina@google.com'], bodyText: OUTREACH, sentAt: '2026-09-21T15:00:00Z' });
const reply = () =>
  raw({
    from: 'Nina Patel <nina@google.com>',
    to: [ALEX],
    bodyText: 'Happy to chat. Does next week work?',
    sentAt: '2026-10-04T15:00:00Z',
  });

async function ninasChats() {
  const person = await db.people.filter((p) => p.emails.includes('nina@google.com')).first();
  return person ? db.chats.where('personId').equals(person.id).toArray() : [];
}

beforeEach(async () => {
  await wipeDatabase();
  const ds = buildDemoDataset({ now: NOW });
  user = {
    ...ds.user,
    email: 'alex@cornell.edu',
    fullName: 'Alex Rivera',
    firstName: 'Alex',
    lastName: 'Rivera',
    school: 'Cornell University',
    schoolDomain: 'cornell.edu',
    timezone: 'America/Los_Angeles',
  };
  await db.users.put(user);
  await db.settings.put({ ...ds.settings, userId: user.id });
  await db.goals.put({ ...ds.goals, userId: user.id });
});

describe('a card Orbit opened from a thread', () => {
  it('says where it came from; a card the student made says nothing', async () => {
    await ingestEmails(user, [first()], { useLlm: false, now: NOW });
    const [chat] = await ninasChats();
    expect(chat).toMatchObject({ source: 'detected' });
    expect(detectedLabel(chat!)).toBe('Found in your email');
    expect(detectedLabel({ ...chat!, source: 'manual' })).toBeUndefined();
    expect(detectedLabel({ ...chat!, threadId: undefined, scheduledEventId: 'ev1' })).toBe(
      'Found in your calendar',
    );
    // a plan's own card for a warm route is the student's, not a detection
    expect(detectedLabel({ ...chat!, source: 'reach', introducedAt: undefined })).toBeUndefined();
  });

  it('"Not a networking chat" archives it, the next sync brings no card back, and Undo restores both', async () => {
    await ingestEmails(user, [first()], { useLlm: false, now: NOW });
    const [chat] = await ninasChats();
    const from = chat!.stage;
    const undo = await markNotNetworking(user, chat!, NOW);
    expect(undo).toMatchObject({ chatId: chat!.id, from, threadId: chat!.threadId });
    expect((await db.chats.get(chat!.id))!.stage).toBe('archived');
    expect(await detectionBlocked(user.id, { threadId: chat!.threadId })).toBe(true);
    // the same mail read again, and a new reply in the thread: no new card, and the archived one stays put
    await ingestEmails(user, [first(), reply()], { useLlm: false, now: NOW });
    const after = await ninasChats();
    expect(after).toHaveLength(1);
    expect(after[0]!.stage).toBe('archived');
    // another thread with the same person is new evidence: it is still read
    expect(await detectionBlocked(user.id, { threadId: 'some-other-thread' })).toBe(false);
    // Undo: back in its stage, and the thread counts as a chat again
    await undoNotNetworking(user, undo);
    expect((await db.chats.get(chat!.id))!.stage).toBe(from);
    expect(await detectionBlocked(user.id, { threadId: chat!.threadId })).toBe(false);
  });

  it('a card with no thread blocks the person for calendar and note detection only', async () => {
    await ingestEmails(user, [first()], { useLlm: false, now: NOW });
    const [chat] = await ninasChats();
    await db.chats.update(chat!.id, { threadId: undefined });
    const undo = await markNotNetworking(user, { ...chat!, threadId: undefined }, NOW);
    expect(undo).toMatchObject({ personId: chat!.personId });
    expect(undo.threadId).toBeUndefined();
    expect(await detectionBlocked(user.id, { personId: chat!.personId })).toBe(true);
    expect(await detectionBlocked(user.id, { threadId: 'any-thread', personId: chat!.personId })).toBe(false);
  });
});
