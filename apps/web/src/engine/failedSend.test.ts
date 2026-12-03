/**
 * A message that did not go out (audit PP-16, PP-21): it can be dismissed (with its card, and Undo brings both back),
 * its address can be corrected, and Drafts names the tab for what is in it.
 */
import type { OutboundMessage, Person, Suggestion } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { dismissFailedSend, fixDraftAddress, outboxTabLabel } from './send';

const U = 'u1';
const NOW = '2026-10-06T10:00:00.000Z';

const person = (over: Partial<Person> = {}): Person => ({
  id: 'p1',
  userId: U,
  displayName: 'Zed Marsh',
  firstName: 'Zed',
  lastName: 'Marsh',
  nameNormalized: 'zed marsh',
  emails: ['zed@oldmail.com'],
  primaryEmail: 'zed@oldmail.com',
  relationshipType: 'unknown',
  strength: 0,
  interactionCount: 0,
  sources: ['gmail'],
  isHuman: true,
  tags: [],
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

const failed = (over: Partial<OutboundMessage> = {}): OutboundMessage =>
  ({
    id: 'o1',
    userId: U,
    personId: 'p1',
    suggestionId: 's1',
    channel: 'gmail',
    kind: 'outreach',
    toEmail: 'zed@oldmail.com',
    subject: 'Question about Stripe',
    bodyDraft: 'Hi Zed, a question.',
    status: 'failed',
    error: '550 5.1.1 address does not exist',
    generatedBy: 'template',
    createdAt: NOW,
    ...over,
  }) as OutboundMessage;

const card = (over: Partial<Suggestion> = {}): Suggestion =>
  ({
    id: 's1',
    userId: U,
    kind: 'new_outreach',
    personId: 'p1',
    outboundMessageId: 'o1',
    priorityScore: 50,
    reasonText: 'Worth a first message',
    signals: {},
    payload: {},
    status: 'pending',
    dedupeKey: 'new:p1',
    createdAt: NOW,
    ...over,
  }) as Suggestion;

beforeEach(async () => {
  await wipeDatabase();
  await db.people.add(person());
});

describe('Dismiss on a message that did not go out (PP-16)', () => {
  it('drops the message and its card, and Undo puts both back', async () => {
    await db.outbound.add(failed());
    await db.suggestions.add(card());
    const way = await dismissFailedSend(U, 'o1');
    expect(way).toBeTruthy();
    expect((await db.outbound.get('o1'))?.status).toBe('cancelled');
    expect((await db.suggestions.get('s1'))?.status).toBe('dismissed');
    await way!.undo();
    expect((await db.outbound.get('o1'))?.status).toBe('failed');
    expect((await db.suggestions.get('s1'))?.status).toBe('pending');
  });

  it('a message with no card is only cancelled, and Undo brings it back', async () => {
    await db.outbound.add(failed({ suggestionId: undefined }));
    const way = await dismissFailedSend(U, 'o1');
    expect((await db.outbound.get('o1'))?.status).toBe('cancelled');
    await way!.undo();
    expect((await db.outbound.get('o1'))?.status).toBe('failed');
  });

  it('leaves a message that is not failed alone', async () => {
    await db.outbound.add(failed({ status: 'queued' }));
    expect(await dismissFailedSend(U, 'o1')).toBeUndefined();
    expect((await db.outbound.get('o1'))?.status).toBe('queued');
  });
});

describe('Edit address on a message that bounced (PP-16)', () => {
  it('sends to the new address and makes it the person own, keeping the old one on record', async () => {
    await db.outbound.add(failed());
    const r = await fixDraftAddress('o1', ' Zed.Marsh@Newmail.com ');
    expect(r).toEqual({ ok: true, address: 'zed.marsh@newmail.com' });
    expect((await db.outbound.get('o1'))?.toEmail).toBe('zed.marsh@newmail.com');
    const p = (await db.people.get('p1'))!;
    expect(p.primaryEmail).toBe('zed.marsh@newmail.com');
    expect(p.emails).toEqual(['zed.marsh@newmail.com', 'zed@oldmail.com']);
    // still failed: the student presses Try again
    expect((await db.outbound.get('o1'))?.status).toBe('failed');
  });

  it('says so when it is not an address, and changes nothing', async () => {
    await db.outbound.add(failed());
    const r = await fixDraftAddress('o1', 'zed at newmail');
    expect(r).toEqual({ ok: false, message: 'That does not look like an email address.' });
    expect((await db.outbound.get('o1'))?.toEmail).toBe('zed@oldmail.com');
  });

  it('an address that was only for this message does not replace the person own', async () => {
    await db.people.update('p1', {
      primaryEmail: 'zed@school.edu',
      emails: ['zed@school.edu', 'zed@oldmail.com'],
    });
    await db.outbound.add(failed({ toEmail: 'zed@oldmail.com' }));
    await fixDraftAddress('o1', 'zed@other.com');
    const p = (await db.people.get('p1'))!;
    expect(p.primaryEmail).toBe('zed@school.edu');
    expect(p.emails).toContain('zed@other.com');
  });
});

describe('the tab for messages not sent yet (PP-21)', () => {
  it('is Sending while they are all on the way, Not sent once one failed', () => {
    expect(outboxTabLabel([{ status: 'queued' }, { status: 'sending' }])).toBe('Sending');
    expect(outboxTabLabel([{ status: 'queued' }, { status: 'failed' }])).toBe('Not sent');
    expect(outboxTabLabel([{ status: 'failed' }])).toBe('Not sent');
  });
});
