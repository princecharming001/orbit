import type { CoffeeChat, OutboundMessage, Person } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import { countDay, dueBy, fits } from './orbiCount';
import type { Picked, Reason } from './orbiPaths';

/** A Wednesday. */
const NOW = new Date('2026-12-16T18:00:00Z');
const TODAY = '2026-12-16T15:00:00Z';
const MONDAY = '2026-12-14T15:00:00Z';
const LAST_WEEK = '2026-12-10T15:00:00Z';

const person = (id: string, over: Partial<Person> = {}) =>
  db.people.put({
    id,
    userId: 'u',
    displayName: `${id} Lee`,
    firstName: id,
    isHuman: true,
    sources: ['gmail'],
    relationshipType: 'unknown',
    createdAt: LAST_WEEK,
    ...over,
  } as Person);
const sent = (personId: string, sentAt = TODAY, over: Partial<OutboundMessage> = {}) =>
  db.outbound.put({
    id: `o${personId}${sentAt}${over.kind ?? ''}`,
    userId: 'u',
    personId,
    channel: 'gmail',
    kind: 'outreach',
    status: 'sent',
    sentAt,
    ...over,
  } as OutboundMessage);
const chat = (personId: string, over: Partial<CoffeeChat> = {}) =>
  db.chats.put({
    id: `c${personId}`,
    userId: 'u',
    personId,
    stage: 'identified',
    stageEnteredAt: LAST_WEEK,
    source: 'detected',
    createdAt: LAST_WEEK,
    ...over,
  } as CoffeeChat);
const count = (reasons: Reason[], acts: Picked[], over: object = {}) =>
  countDay('u', { reasons, acts, days: [0, 1, 2, 3], setAt: '2026-11-01T00:00:00Z', ...over }, NOW);
const of = async (...a: Parameters<typeof count>) =>
  Object.fromEntries((await count(...a)).parts.map((p) => [p.k, [p.did, p.of]]));

beforeEach(async () => {
  await Promise.all(
    [db.people, db.outbound, db.chats, db.stageEvents, db.events, db.threads].map((t) => t.clear()),
  );
});

describe('a number a day', () => {
  it('counts people written to today, once each, and never past the number', async () => {
    for (const id of ['a', 'b', 'c']) await person(id);
    await sent('a');
    await sent('a', '2026-12-16T16:00:00Z');
    await sent('b', MONDAY);
    expect(await of(['work'], [{ k: 'write', n: 2 }])).toEqual({ write: [1, 2] });
    await sent('b', '2026-12-16T16:10:00Z');
    await sent('c');
    expect(await of(['work'], [{ k: 'write', n: 2 }])).toEqual({ write: [2, 2] });
  });
  it('counts a connection request as one, and not as a message too', async () => {
    for (const id of ['a', 'b']) await person(id);
    await chat('a', { connectionRequestedAt: TODAY });
    await sent('a', TODAY, { channel: 'linkedin' });
    await sent('b', TODAY, { channel: 'linkedin', handoffVia: 'linkedin_connect' });
    const acts = [
      { k: 'connect', n: 5 },
      { k: 'write', n: 3 },
    ];
    expect(await of(['work'], acts)).toEqual({ connect: [2, 5], write: [0, 3] });
    // with no number for requests, its note is a message to someone new
    expect(await of(['work'], [{ k: 'write', n: 3 }])).toEqual({ write: [2, 3] });
  });
  it('knows a request the server sent, before and after they accept', async () => {
    const acts = [
      { k: 'connect', n: 5 },
      { k: 'write', n: 3 },
    ];
    await person('a');
    await person('b', { linkedinConnectedOn: '2026-12-16T17:00:00Z' });
    await person('c', { linkedinConnectedOn: '2026-01-05' });
    for (const id of ['a', 'b', 'c']) await sent(id, TODAY, { channel: 'linkedin' });
    expect(await of(['work'], acts)).toEqual({ connect: [2, 5], write: [1, 3] });
  });
  it('takes a message that went into a conversation for one', async () => {
    await person('a');
    await sent('a', TODAY, { channel: 'linkedin', externalThreadId: 't' });
    const acts = [
      { k: 'connect', n: 5 },
      { k: 'write', n: 3 },
    ];
    expect(await of(['work'], acts)).toEqual({ connect: [0, 5], write: [1, 3] });
  });
  it('counts people saved, not ones written to straight away or brought in by an import', async () => {
    await person('a');
    await chat('a', { source: 'recommendation', createdAt: TODAY });
    await person('b');
    await chat('b', { source: 'recommendation', createdAt: TODAY, firstOutreachAt: TODAY });
    await person('c', { createdAt: TODAY, sources: ['linkedin_csv'] });
    await person('d', { createdAt: TODAY, sources: ['linkedin_search'] });
    await chat('d', { source: 'manual', createdAt: TODAY });
    expect(await of(['look'], [{ k: 'save', n: 5 }])).toEqual({ save: [2, 5] });
  });
  it('knows a follow up from keeping up', async () => {
    await sent('a', TODAY, { kind: 'bump' });
    await sent('b', TODAY, { kind: 'reengage' });
    expect(
      await of(
        ['people'],
        [
          { k: 'catch', n: 4 },
          { k: 'followUp', n: 2 },
        ],
      ),
    ).toEqual({ catch: [1, 3], followUp: [1, 2] });
  });
});

describe('a number a week', () => {
  it('is spread over the days they picked, all of it due on the last one', () => {
    const days = [0, 1, 2, 3];
    expect([0, 1, 2, 3].map((d) => dueBy(5, days, 0, d).due)).toEqual([1, 2, 3, 5]);
    expect([0, 1, 2, 3].map((d) => dueBy(2, days, 0, d).due)).toEqual([0, 1, 1, 2]);
  });
  it('asks for less in the week it is set, and for nothing once its days are over', () => {
    expect(dueBy(8, [0, 1, 2, 3], 2, 2)).toEqual({ all: 4, due: 2 });
    expect(dueBy(8, [0, 1, 2, 3], 4, 4)).toEqual({ all: 0, due: 0 });
  });
  it('counts calls booked this week, once each', async () => {
    await person('a');
    await chat('a', { stage: 'scheduled', stageEnteredAt: TODAY });
    await db.stageEvents.put({
      id: 's',
      userId: 'u',
      chatId: 'ca',
      toStage: 'scheduled',
      status: 'applied',
      actor: 'user',
      reason: '',
      createdAt: TODAY,
    });
    expect(await of(['work'], [{ k: 'calls', n: 4 }])).toEqual({ calls: [1, 3] });
  });
  it('does not count a move to Scheduled that was taken back', async () => {
    await person('a');
    await chat('a', { stage: 'replied' });
    const move = (id: string, over: object) =>
      db.stageEvents.put({
        id,
        userId: 'u',
        chatId: 'ca',
        status: 'applied',
        actor: 'user',
        reason: '',
        ...over,
      } as never);
    await move('s1', { toStage: 'scheduled', createdAt: TODAY });
    expect(await of(['work'], [{ k: 'calls', n: 4 }])).toEqual({ calls: [1, 3] });
    await move('s2', {
      fromStage: 'scheduled',
      toStage: 'replied',
      reason: 'user:undo',
      createdAt: '2026-12-16T15:01:00Z',
    });
    expect(await of(['work'], [{ k: 'calls', n: 4 }])).toEqual({ calls: [0, 3] });
  });
  it('counts an invite that reached the calendar, not a class or a calendar being read in', async () => {
    const event = (id: string, createdAt: string, over: object = {}) =>
      db.events.put({
        id,
        userId: 'u',
        externalEventId: id,
        startAt: '2026-12-18T15:00:00Z',
        endAt: '2026-12-18T15:30:00Z',
        status: 'confirmed',
        attendees: [],
        attendeePersonIds: [id],
        createdAt,
        ...over,
      } as never);
    // people the student is connected to: an invite with a stranger is not a call
    for (const id of ['a', 'late', 'w', 'c', 'd', 'p', 'q'])
      await person(id, { linkedinConnectedOn: '2026-01-01', currentTitle: 'Analyst' });
    await event('a', TODAY);
    // read the night after it was booked, once it was over
    await event('late', '2026-12-16T07:13:00Z', {
      startAt: '2026-12-15T21:00:00Z',
      endAt: '2026-12-15T21:30:00Z',
    });
    // a club that meets every week came in with it
    for (let i = 10; i < 20; i++)
      await event(`w_202612${i}T150000Z`, '2026-12-16T07:13:00Z', { attendeePersonIds: ['w'] });
    await event('c', TODAY, { attendeePersonIds: ['c', 'd'] });
    // a calendar read for the first time: its old events say so
    await event('p', MONDAY);
    await event('q', MONDAY, { startAt: '2026-02-01T15:00:00Z' });
    expect(await of(['work'], [{ k: 'calls', n: 4 }])).toEqual({ calls: [2, 3] });
  });
  it('asks only the days left when a number is raised or the days change', async () => {
    for (const id of ['a', 'b']) {
      await person(id, { isAlumni: true });
      await sent(id, MONDAY);
    }
    const since = '2026-11-01T00:00:00Z';
    // 2 done by Monday, raised to 12 today: half of the days are left, so 6 more, 3 of them today
    expect(await of(['work'], [{ k: 'alumni', n: 12, since, asked: TODAY }])).toEqual({ alumni: [0, 3] });
  });
  it('keeps what a number had when another one is added later in the week', async () => {
    await person('a', { isAlumni: true });
    await sent('a', MONDAY);
    const acts = [
      { k: 'alumni', n: 4, since: '2026-11-01T00:00:00Z' },
      { k: 'calls', n: 4, since: TODAY },
    ];
    expect(await of(['work'], acts)).toEqual({ alumni: [0, 2], calls: [0, 1] });
  });
  it('asks nothing of today once the week is on track, and shows the week', async () => {
    await person('a', { isAlumni: true });
    await person('b', { isAlumni: true });
    await person('c');
    await sent('a', MONDAY);
    await sent('b', MONDAY);
    await sent('c', MONDAY);
    const c = await count(['work'], [{ k: 'alumni', n: 2 }]);
    expect(c).toMatchObject({ ahead: true, parts: [{ k: 'alumni', did: 2, of: 2 }] });
  });
  it('leaves last week out', async () => {
    await person('a', { isAlumni: true });
    await sent('a', LAST_WEEK);
    expect(await of(['work'], [{ k: 'alumni', n: 4 }])).toEqual({ alumni: [0, 3] });
  });
});

describe('a number about a kind of person', () => {
  const who = { build: ['customers', 'investors'] };
  it('reads it from their profile, and says nothing when nothing tells', () => {
    const p = (currentTitle?: string) => ({ currentTitle }) as Person;
    expect(fits('investors', p('Partner, Seed Venture Fund'))).toBe(true);
    expect(fits('investors', p('Software Engineer'))).toBe(false);
    expect(fits('investors', p())).toBeUndefined();
    expect(fits('customers', p('Dental office manager'))).toBeUndefined();
    expect(fits('customers', p('Angel investor'))).toBe(false);
    expect(fits('professors', { relationshipType: 'professor' } as Person)).toBe(true);
  });
  it('counts someone for the kind they are alone, and says when it guessed', async () => {
    await person('vc', { currentTitle: 'Venture partner' });
    await sent('vc');
    const acts = [
      { k: 'customers', n: 3 },
      { k: 'investors', n: 4 },
    ];
    const sure = await count(['build'], acts, { who });
    expect(sure.parts.map((p) => [p.k, p.did])).toEqual([
      ['customers', 0],
      ['investors', 1],
    ]);
    expect(sure.unsure).toBeUndefined();
    await person('ana', { currentTitle: 'Office manager' });
    await sent('ana');
    const guess = await count(['build'], acts, { who });
    expect(guess.parts.map((p) => [p.k, p.did])).toEqual([
      ['customers', 1],
      ['investors', 1],
    ]);
    expect(guess.unsure).toEqual({ name: 'ana', k: 'customers' });
  });
});
