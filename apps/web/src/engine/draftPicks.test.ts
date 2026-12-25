import 'fake-indexeddb/auto';
import type { OutboundMessage, Suggestion } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { deleteDrafts, planSend, sentWords, starDrafts, starredFirst, staysWords } from './draftPicks';

const AT = '2026-12-25T10:00:00.000Z';
const msg = (id: string, over: Partial<OutboundMessage> = {}): OutboundMessage => ({
  id,
  userId: 'u1',
  personId: `p-${id}`,
  channel: 'gmail',
  kind: 'outreach',
  bodyDraft: 'Hi, would you have fifteen minutes?',
  status: 'draft',
  generatedBy: 'template',
  createdAt: AT,
  ...over,
});
const card = (id: string, outboundMessageId?: string): Suggestion =>
  ({
    id,
    userId: 'u1',
    kind: 'follow_up_bump',
    personId: `p-${id}`,
    priorityScore: 50,
    reasonText: 'No reply yet',
    signals: {},
    payload: {},
    status: 'pending',
    dedupeKey: id,
    createdAt: AT,
    outboundMessageId,
  }) as Suggestion;
const row = (m: OutboundMessage) => ({ id: m.id, o: m });
const statuses = async (...ids: string[]) => (await db.outbound.bulkGet(ids)).map((m) => m?.status);
const all = { gmail: true, linkedin: true, room: { gmail: 9, linkedin: 9 } };

beforeEach(wipeDatabase);

describe('the star', () => {
  it('goes on and off, and one that has it keeps its time', async () => {
    await db.outbound.bulkPut([msg('a'), msg('b', { starredAt: '2026-01-01T00:00:00.000Z' }), msg('c')]);
    await starDrafts(['a', 'b'], true, new Date(AT));
    expect((await db.outbound.bulkGet(['a', 'b', 'c'])).map((m) => m?.starredAt)).toEqual([
      AT,
      '2026-01-01T00:00:00.000Z',
      undefined,
    ]);
    await starDrafts(['a', 'b'], false);
    expect((await db.outbound.toArray()).some((m) => m.starredAt)).toBe(false);
  });
  it('lists starred first and keeps the order inside each part', () => {
    expect(starredFirst([1, 2, 3, 4, 5], (n) => n === 2 || n === 4)).toEqual([2, 4, 1, 3, 5]);
  });
});

describe('deleting', () => {
  it('takes a card with its draft, a started draft and one opened elsewhere, and Undo puts each back as it was', async () => {
    const mine = msg('mine');
    const opened = msg('opened', { status: 'handed_off' });
    const s = card('s', 'm');
    await db.outbound.bulkPut([mine, opened, msg('m')]);
    await db.suggestions.put(s);
    const gone = await deleteDrafts('u1', [{ id: 's', s }, row(mine), row(opened)]);
    expect(gone.count).toBe(3);
    expect(await statuses('m', 'mine', 'opened')).toEqual(['cancelled', 'cancelled', 'cancelled']);
    expect((await db.suggestions.get('s'))?.status).toBe('dismissed');
    await gone.undo();
    expect(await statuses('m', 'mine', 'opened')).toEqual(['draft', 'draft', 'handed_off']);
    expect((await db.suggestions.get('s'))?.status).toBe('pending');
  });
  it('leaves alone a message that went while the page was open', async () => {
    const was = msg('a');
    const s = card('s', 'm');
    await db.outbound.bulkPut([{ ...was, status: 'sent' }, msg('m', { status: 'sending' })]);
    await db.suggestions.put(s);
    expect((await deleteDrafts('u1', [row(was), { id: 's', s }])).count).toBe(0);
    expect(await statuses('a', 'm')).toEqual(['sent', 'sending']);
    expect((await db.suggestions.get('s'))?.status).toBe('pending');
  });
});

describe('what Send would do', () => {
  const plan = (rows: OutboundMessage[], can = all) =>
    planSend(rows.map(row), new Map(rows.map((m) => [m.id, m])), can);

  it('sends what is ready and never a draft that still needs a line', () => {
    const p = plan([
      msg('ok'),
      msg('ask', { bodyDraft: 'Hi [ASK USER: why them]' }),
      msg('needs', { needsInput: ['resume'] }),
      msg('brace', { subject: 'Hello {company}' }),
      msg('open', { status: 'handed_off' }),
      msg('text', { channel: 'imessage' }),
      msg('went', { status: 'sent' }),
    ]);
    expect(p.go.map((m) => m.id)).toEqual(['ok']);
    expect(p).toMatchObject({ needLine: 3, opened: 1, other: 2 });
  });
  it('stops at each way’s own limit for today, in the order listed', () => {
    const p = plan(
      [msg('a'), msg('l1', { channel: 'linkedin' }), msg('b'), msg('l2', { channel: 'linkedin' })],
      {
        ...all,
        room: { gmail: 1, linkedin: 5 },
      },
    );
    expect(p.go.map((m) => m.id)).toEqual(['a', 'l1', 'l2']);
    expect(p.overLimit).toBe(1);
  });
  it('holds what a way that is not connected cannot send', () => {
    const p = plan([msg('a'), msg('l', { channel: 'linkedin' })], { ...all, gmail: false, linkedin: false });
    expect(p).toMatchObject({ go: [], noGmail: 1, noLinkedIn: 1 });
    expect(staysWords(p)).toEqual([
      '1 waits until Gmail is connected',
      '1 waits until LinkedIn is connected',
    ]);
  });
  it('a card with no message yet stays', () => {
    expect(planSend([{ id: 's', s: card('s') }], new Map(), all)).toMatchObject({ go: [], other: 1 });
  });
  it('says what happened in one line', () => {
    const ok = { draftId: 'a', ok: true as const, channel: 'gmail' as const };
    const no = { draftId: 'b', ok: false as const, channel: 'gmail' as const, error: 'Gmail refused it.' };
    expect(sentWords([ok, ok])).toBe('Sent 2.');
    expect(sentWords([ok, no])).toBe('Sent 1. 1 stays a draft: Gmail refused it.');
    expect(sentWords([no])).toBe('1 stays a draft: Gmail refused it.');
  });
});
