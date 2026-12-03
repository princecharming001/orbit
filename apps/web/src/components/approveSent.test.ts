/**
 * PL-25: the send countdown is announced once; "Sent to Daniel." follows only when the message really went.
 */
import type { OutboundMessage } from '@orbit/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { announceSent, sendAbout } from './approve';

const row = (over: Partial<OutboundMessage>): OutboundMessage =>
  ({
    id: 'o1',
    userId: 'u1',
    personId: 'p1',
    channel: 'gmail',
    kind: 'outreach',
    bodyDraft: 'Hi',
    status: 'queued',
    generatedBy: 'template',
    createdAt: '2026-10-06T10:00:00.000Z',
    ...over,
  }) as OutboundMessage;

beforeEach(async () => {
  await wipeDatabase();
});

describe('the Sent that follows the countdown (PL-25)', () => {
  it('says Sent to the name, in the countdown toast’s place, once the row is sent', async () => {
    await db.outbound.put(row({ status: 'sent', sentAt: new Date().toISOString() }));
    const push = vi.fn();
    announceSent({ push, dismiss: vi.fn() }, { id: 'o1', channel: 'gmail' }, 'Daniel', Date.now() - 5000);
    await vi.waitFor(() => expect(push).toHaveBeenCalled(), { timeout: 4000 });
    expect(push).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Sent to Daniel.', tone: 'good', about: sendAbout('o1') }),
    );
  });

  it('says nothing when the message was taken back', async () => {
    await db.outbound.put(row({ status: 'draft' }));
    const push = vi.fn();
    announceSent({ push, dismiss: vi.fn() }, { id: 'o1', channel: 'gmail' }, 'Daniel', Date.now() - 5000);
    await new Promise((r) => setTimeout(r, 2200));
    expect(push).not.toHaveBeenCalled();
  });

  it('a LinkedIn message says where it went', async () => {
    await db.outbound.put(row({ id: 'o2', channel: 'linkedin', status: 'sent' }));
    const push = vi.fn();
    announceSent({ push, dismiss: vi.fn() }, { id: 'o2', channel: 'linkedin' }, 'Daniel', Date.now() - 5000);
    await vi.waitFor(() => expect(push).toHaveBeenCalled(), { timeout: 4000 });
    expect(push.mock.calls[0]![0].text).toBe('Sent to Daniel on LinkedIn.');
  });
});
