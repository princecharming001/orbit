import type { EmailMessage, OutboundMessage } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import type { ConversationItem } from './conversation';
import { answersByPerson, sentChats, threadOf } from './sentChats';

const LONG = 'Would you have fifteen minutes to talk about your work this month?';
const own = (id: string, personId: string, sentAt: string, over: Partial<OutboundMessage> = {}) =>
  ({
    id,
    userId: 'u1',
    personId,
    channel: 'gmail',
    kind: 'outreach',
    bodyDraft: LONG,
    status: 'sent',
    sentAt,
    createdAt: sentAt,
    ...over,
  }) as OutboundMessage;
const item = (id: string, at: string, over: Partial<ConversationItem> = {}): ConversationItem => ({
  id,
  channel: 'gmail',
  out: true,
  at,
  text: LONG,
  ...over,
});
const day = (d: number, time = '10:00') => `2026-10-${String(d).padStart(2, '0')}T${time}:00.000Z`;

describe('sentChats', () => {
  it('is one row per person, newest first, and leaves out what was never sent', () => {
    const chats = sentChats([
      own('a', 'p1', day(1)),
      own('b', 'p2', day(3)),
      own('c', 'p1', day(5), { bodyFinal: 'Following up' }),
      own('d', 'p3', day(9), { status: 'draft' }),
    ]);
    expect(chats.map((c) => c.personId)).toEqual(['p1', 'p2']);
    expect(chats[0]!.own.map((o) => o.id)).toEqual(['a', 'c']);
    expect(chats[0]!.last).toEqual({ out: true, at: day(5), text: 'Following up' });
  });

  it('only an answer after the newest message counts as the newest word', () => {
    const rows = [own('a', 'p1', day(5))];
    expect(sentChats(rows, new Map([['p1', [{ at: day(4), text: 'before' }]]]))[0]!.last.out).toBe(true);
    const answered = new Map([
      [
        'p1',
        [
          { at: day(8), text: 'second' },
          { at: day(6), text: 'first' },
        ],
      ],
    ]);
    expect(sentChats(rows, answered)[0]!.last).toEqual({ out: false, at: day(8), text: 'second' });
  });

  it('never reads an automatic reply, or another account, as an answer', () => {
    const row = { userId: 'u1', direction: 'inbound', fromPersonId: 'p1', sentAt: day(6), bodyText: ' Yes ' };
    const rows = [
      row,
      { ...row, isAutomated: true },
      { ...row, userId: 'u2' },
      { ...row, direction: 'outbound' },
    ];
    expect(answersByPerson(rows as EmailMessage[], 'u1').get('p1')).toEqual([{ at: day(6), text: 'Yes' }]);
  });
});

describe('threadOf', () => {
  it('shows a message Orbit sent once, with the copy the mailbox has', () => {
    const thread = threadOf(
      [own('a', 'p1', day(5, '10:30'))],
      [
        item('m1', day(5), { text: `${LONG}\n\nAlex Rivera\nBerkeley` }),
        item('m2', day(6), { out: false, text: 'Yes' }),
      ],
    );
    expect(thread.map((t) => [t.id, t.sent?.id])).toEqual([
      ['m1', 'a'],
      ['m2', undefined],
    ]);
  });

  it('adds a message the mailbox does not have, in its place', () => {
    const thread = threadOf(
      [own('a', 'p1', day(3), { subject: 'Hello' })],
      [item('m0', day(1), { out: false, text: 'Hey' }), item('m2', day(6), { out: false, text: 'Yes' })],
    );
    expect(thread.map((t) => t.id)).toEqual(['m0', 'sent:a', 'm2']);
    expect(thread[1]).toMatchObject({ out: true, text: LONG, subject: 'Hello' });
  });

  it('knows a copy edited on the way out by its time, and two alike sends stay two', () => {
    expect(
      threadOf([own('a', 'p1', day(5, '10:04'))], [item('m1', day(5), { text: 'Reworded' })]),
    ).toHaveLength(1);
    expect(threadOf([own('a', 'p1', day(5)), own('b', 'p1', day(9))], [item('m1', day(5))])).toHaveLength(2);
    // the same words on another channel are another message
    expect(threadOf([own('a', 'p1', day(5), { channel: 'linkedin' })], [item('m1', day(5))])).toHaveLength(2);
  });
});
