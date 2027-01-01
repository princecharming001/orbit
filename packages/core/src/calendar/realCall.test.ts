import { describe, expect, it } from 'vitest';
import type { CalendarEvent } from '../types';
import { type CallChat, type CallContext, type CallPerson, callStanding } from './realCall';

const person = (id: string, o: Partial<CallPerson> = {}): CallPerson => ({
  id,
  isHuman: true,
  sources: ['linkedin_csv'],
  linkedinConnectedOn: '2026-01-05',
  currentTitle: 'Analyst',
  ...o,
});
const guest = (email: string, o: object = {}) => ({ email, responseStatus: 'accepted' as const, ...o });
const me = guest('me@berkeley.edu', { self: true });

const event = (o: Partial<CalendarEvent> = {}): CalendarEvent =>
  ({
    id: 'e',
    userId: 'u',
    externalEventId: 'abc123',
    title: 'Priya and Sam',
    startAt: '2026-12-31T18:00:00Z',
    endAt: '2026-12-31T18:30:00Z',
    status: 'confirmed',
    attendees: [me, guest('priya@stripe.com')],
    attendeePersonIds: ['p'],
    isCoffeeChat: false,
    ...o,
  }) as CalendarEvent;
const ctx = (o: Partial<CallContext> & { person?: CallPerson } = {}): CallContext => ({
  people: new Map([['p', o.person ?? person('p')]]),
  chats: [],
  wroteTo: new Set(),
  heardFrom: new Set(),
  ...o,
});
const chat = (o: Partial<CallChat> = {}): CallChat =>
  ({ id: 'c', personId: 'p', stage: 'scheduled', source: 'manual', ...o }) as CallChat;
const why = (e: CalendarEvent, c = ctx()) => callStanding(e, c).no ?? callStanding(e, c).standing;

describe('booked through Orbit: always a call', () => {
  it('by its invite, its id, the words in it or its chat, on the first day too', () => {
    const c = ctx({ bookedOnly: true, chats: [chat()] });
    for (const e of [
      event({ inviteSentAt: '2026-12-30T10:00:00Z' }),
      event({ externalEventId: 'manual:1' }),
      event({ description: 'Set up with Orbit' }),
      event({ chatId: 'c', coffeeChatConfidence: 1 }),
      event({ title: 'Weekly sync', chatId: 'c', coffeeChatConfidence: 1 }),
    ])
      expect(callStanding(e, c)).toEqual({ standing: 'booked', personId: 'p' });
  });

  it('a chat Orbit only guessed from the calendar is no booking', () => {
    const c = ctx({ bookedOnly: true, chats: [chat({ source: 'detected' as CallChat['source'] })] });
    expect(why(event({ chatId: 'c' }), c)).toBe('not_booked');
    expect(
      why(event({ chatId: 'c', coffeeChatConfidence: 0.7 }), ctx({ bookedOnly: true, chats: [chat()] })),
    ).toBe('not_booked');
  });

  it('a booking called off, or turned down, is not a call any more', () => {
    const booked = { inviteSentAt: '2026-12-30T10:00:00Z' };
    expect(why(event({ ...booked, status: 'cancelled' }))).toBe('cancelled');
    expect(
      why(event({ ...booked, attendees: [me, guest('priya@stripe.com', { responseStatus: 'declined' })] })),
    ).toBe('declined');
  });
});

describe('already on the calendar', () => {
  it('counts one person the student can prepare for, from the second day', () => {
    expect(callStanding(event(), ctx())).toEqual({ standing: 'confirmed', personId: 'p' });
    expect(why(event(), ctx({ bookedOnly: true }))).toBe('not_booked');
  });

  it('a notetaker or a room is not a second guest; a stranger is', () => {
    const tools = [guest('bot@fathom.video'), guest('c_1@resource.calendar.google.com')];
    expect(why(event({ attendees: [me, guest('priya@stripe.com'), ...tools] }))).toBe('confirmed');
    expect(why(event({ attendees: [me, guest('priya@stripe.com'), guest('x@stripe.com')] }))).toBe('group');
  });

  it.each([
    'Team sync',
    'Weekly standup',
    'Stand-up',
    'CS 61A Discussion Section',
    'Kove product demo',
    'Office hours',
    'Onboarding',
    'Sprint planning',
    'Dentist',
    'Interview with Stripe',
    'All-hands',
  ])('never "%s"', (title) => {
    expect(why(event({ title }))).toBe('title');
  });

  it.each([
    'Coffee with Priya',
    'Priya <> Sam',
    'Informational interview',
    'Call with Dr. Lee',
    'Synthia and Sam',
    '30 min chat',
  ])('"%s" can be one', (title) => {
    expect(why(event({ title }))).toBe('confirmed');
  });

  it('never one that repeats, a reminder, a whole afternoon, or one with nobody on it', () => {
    expect(why(event({ externalEventId: 'abc_20261231T180000Z' }))).toBe('repeats');
    expect(why(event({ endAt: '2026-12-31T18:05:00Z' }))).toBe('length');
    expect(why(event({ endAt: '2026-12-31T22:00:00Z' }))).toBe('length');
    expect(why(event({ attendees: [me], attendeePersonIds: [] }))).toBe('nobody');
  });

  it('never someone outside the student’s Orbit', () => {
    const stranger = person('p', {
      linkedinConnectedOn: undefined,
      sources: ['calendar'] as CallPerson['sources'],
    });
    expect(why(event(), ctx({ person: stranger }))).toBe('not_in_orbit');
    // a message they sent does not make them one; writing to them does
    expect(why(event(), ctx({ person: stranger, heardFrom: new Set(['p']) }))).toBe('not_in_orbit');
    expect(why(event(), ctx({ person: stranger, wroteTo: new Set(['p']) }))).toBe('confirmed');
    expect(why(event(), ctx({ person: person('p', { hiddenAt: '2026-01-01' }) }))).toBe('not_in_orbit');
    expect(why(event(), ctx({ people: new Map() }))).toBe('unknown_person');
  });

  it('never someone there is nothing to prepare from', () => {
    const blank = person('p', { currentTitle: undefined });
    expect(why(event(), ctx({ person: blank }))).toBe('nothing_to_prep');
    expect(why(event(), ctx({ person: blank, wroteTo: new Set(['p']), heardFrom: new Set(['p']) }))).toBe(
      'confirmed',
    );
  });
});
