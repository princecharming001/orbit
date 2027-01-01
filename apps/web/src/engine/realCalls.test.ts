/** The student's first day: no morning report, and the day they joined is the same on every device. */
import 'fake-indexeddb/auto';
import type { CalendarEvent } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { morningDue } from './morning';
import { joinedAt, markCalls, realCalls } from './realCalls';

const SETTINGS = { briefTimeLocal: '07:00' };
const on = (day: number, hour: number) => new Date(2026, 11, day, hour);

describe('the first day', () => {
  const user = { onboardingCompletedAt: on(30, 6).toISOString(), createdAt: on(30, 5).toISOString() };

  it('the morning report waits for the second day, at its usual time', () => {
    expect(morningDue(SETTINGS, on(30, 9), user)).toBe(false);
    expect(morningDue(SETTINGS, on(30, 23), user)).toBe(false);
    expect(morningDue(SETTINGS, on(31, 6), user)).toBe(false);
    expect(morningDue(SETTINGS, on(31, 7), user)).toBe(true);
  });

  it('a browser signed in to later does not make a student new again', () => {
    const later = { ...user, createdAt: on(31, 9).toISOString() };
    expect(joinedAt(later)).toBe(user.onboardingCompletedAt);
    expect(joinedAt(user)).toBe(user.createdAt);
    expect(morningDue(SETTINGS, on(31, 10), later)).toBe(true);
  });
});

describe('calls on the calendar', () => {
  const start = new Date(Date.now() + 3_600_000);
  const event = (id: string, o: Partial<CalendarEvent> = {}) =>
    ({
      id,
      userId: 'u',
      externalEventId: id,
      title: 'Priya and Sam',
      startAt: start.toISOString(),
      endAt: new Date(start.getTime() + 1_800_000).toISOString(),
      status: 'confirmed',
      attendees: [],
      attendeePersonIds: ['p'],
      ...o,
    }) as CalendarEvent;
  const events = [
    event('own'),
    event('sync', { title: 'Team sync' }),
    event('booked', { inviteSentAt: 'x' }),
  ];
  const join = (at: Date) =>
    db.users.put({ id: 'u', onboardingCompletedAt: at.toISOString(), createdAt: at.toISOString() } as never);

  beforeEach(async () => {
    await wipeDatabase();
    await db.people.put({
      id: 'p',
      userId: 'u',
      isHuman: true,
      sources: [],
      linkedinConnectedOn: '2026-01-01',
      currentTitle: 'Analyst',
    } as never);
  });

  it('day one: only what was booked with Orbit; from day two, a call with one person they know as well', async () => {
    await join(new Date());
    expect((await realCalls('u', events)).map((e) => e.id)).toEqual(['booked']);
    await join(new Date(Date.now() - 2 * 86_400_000));
    expect((await realCalls('u', events)).map((e) => e.id)).toEqual(['own', 'booked']);
    // the rest of the calendar is still there for finding a free time
    expect((await markCalls('u', events)).length).toBe(3);
  });
});
