/**
 * The calls list on Chats (audit PP-20): it reaches back past 30 days, and a call that already has notes is said to
 * have them, so the list and the sections of the page tell the same story.
 */
import 'fake-indexeddb/auto';
import type { CalendarEvent, MeetingNote } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { callsList, callsWithNotes } from './callsWeek';

const U = 'u1';
const NOW = new Date('2026-10-06T10:00:00.000Z');
const daysAgo = (n: number, hour = 14) => {
  const d = new Date(NOW.getTime() - n * 86_400_000);
  d.setUTCHours(hour, 0, 0, 0);
  return d;
};

/** booked with Orbit */
const call = (id: string, start: Date, personId = 'p1'): CalendarEvent =>
  ({
    id,
    userId: U,
    title: 'Coffee chat',
    startAt: start.toISOString(),
    endAt: new Date(start.getTime() + 30 * 60_000).toISOString(),
    status: 'confirmed',
    inviteSentAt: start.toISOString(),
    attendeePersonIds: [personId],
  }) as CalendarEvent;

const note = (id: string, over: Partial<MeetingNote>): MeetingNote =>
  ({
    id,
    userId: U,
    personIds: [],
    occurredAt: NOW.toISOString(),
    matchStatus: 'matched',
    createdAt: NOW.toISOString(),
    ...over,
  }) as MeetingNote;

beforeEach(async () => {
  await wipeDatabase();
  await db.people.bulkPut(
    ['p1', 'p2', 'p3'].map((id) => ({ id, userId: U, isHuman: true, sources: [] })) as never,
  );
});

describe('the calls list reaches back (PP-20)', () => {
  it('earlier calls from months ago are listed, latest first, and the ones ahead soonest first', async () => {
    await db.events.bulkAdd([
      call('e-old', daysAgo(120)),
      call('e-mid', daysAgo(45)),
      call('e-recent', daysAgo(1)),
      call('e-next', new Date(NOW.getTime() + 2 * 86_400_000)),
    ]);
    const l = await callsList(U, NOW);
    expect(l.past.map((c) => c.id)).toEqual(['e-recent', 'e-mid', 'e-old']);
    expect(l.upcoming.map((c) => c.id)).toEqual(['e-next']);
  });

  it('a team sync or a class that was on the calendar already is not one of them', async () => {
    const next = new Date(NOW.getTime() + 86_400_000);
    await db.events.bulkAdd([
      { ...call('sync', next), inviteSentAt: undefined, title: 'Team sync' },
      { ...call('class', next), inviteSentAt: undefined, externalEventId: 'x_20261007T100000Z' },
    ] as CalendarEvent[]);
    expect((await callsList(U, NOW)).upcoming).toEqual([]);
  });
});

describe('a call with notes says so (PP-20)', () => {
  it('a note on the call, or from that person within three hours, counts; another person or a rejected note does not', async () => {
    const start = daysAgo(1, 14);
    await db.events.bulkAdd([
      call('e1', start, 'p1'),
      call('e2', daysAgo(2, 14), 'p2'),
      call('e3', daysAgo(3, 14), 'p3'),
    ]);
    await db.notes.bulkAdd([
      // names the call
      note('n1', { calendarEventId: 'e1' }),
      // the person, an hour after it started
      note('n2', {
        personIds: ['p2'],
        occurredAt: new Date(daysAgo(2, 14).getTime() + 3_600_000).toISOString(),
      }),
      // the person, but a rejected match
      note('n3', { personIds: ['p3'], occurredAt: daysAgo(3, 14).toISOString(), matchStatus: 'rejected' }),
      // someone else's note at the same time as e3
      note('n4', { personIds: ['p9'], occurredAt: daysAgo(3, 14).toISOString() }),
    ]);
    const calls = [
      { id: 'e1', startAt: daysAgo(1, 14).toISOString(), personId: 'p1' },
      { id: 'e2', startAt: daysAgo(2, 14).toISOString(), personId: 'p2' },
      { id: 'e3', startAt: daysAgo(3, 14).toISOString(), personId: 'p3' },
    ];
    expect([...(await callsWithNotes(U, calls))].sort()).toEqual(['e1', 'e2']);
    expect((await callsWithNotes(U, [])).size).toBe(0);
  });

  it('a note from that person a day later is a different call', async () => {
    await db.notes.add(
      note('n1', {
        personIds: ['p1'],
        occurredAt: new Date(daysAgo(1, 14).getTime() + 26 * 3_600_000).toISOString(),
      }),
    );
    const noted = await callsWithNotes(U, [
      { id: 'e1', startAt: daysAgo(1, 14).toISOString(), personId: 'p1' },
    ]);
    expect(noted.size).toBe(0);
  });
});
