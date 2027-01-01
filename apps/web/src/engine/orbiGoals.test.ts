import 'fake-indexeddb/auto';
import type { OutboundMessage, Person, User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import {
  changeGoal,
  cycleChoices,
  type DailyGoal,
  daysWords,
  likelyCycle,
  prepped,
  readGoal,
  readToday,
  saveGoal,
  shouldAsk,
  weeklyFrom,
} from './orbiGoals';

// a Wednesday
const NOW = new Date('2026-12-16T16:00:00Z');
const user = { id: 'u', timezone: 'UTC', graduationYear: 2028 } as User;
const goal = (over: Partial<DailyGoal> = {}): DailyGoal => ({
  hope: 'internship',
  cycle: 'Summer 2027',
  habits: ['one'],
  days: [0, 1, 2, 3],
  blocks: ['nerves'],
  putOff: 0,
  setAt: NOW.toISOString(),
  ...over,
});
const sent = (id: string, over: Partial<OutboundMessage> = {}) =>
  ({
    id,
    userId: 'u',
    personId: `p-${id}`,
    kind: 'first_touch',
    channel: 'gmail',
    status: 'sent',
    body: 'hi',
    sentAt: '2026-12-16T12:00:00Z',
    createdAt: '2026-12-16T11:00:00Z',
    ...over,
  }) as OutboundMessage;

beforeEach(async () => {
  localStorage.clear();
  await Promise.all([
    db.outbound.clear(),
    db.people.clear(),
    db.events.clear(),
    db.goals.clear(),
    db.users.clear(),
  ]);
});

describe('what they picked', () => {
  it('names the days the way people do', () => {
    expect(daysWords([0, 1, 2, 3, 4])).toBe('weekdays');
    expect(daysWords([6, 5])).toBe('weekends');
    expect(daysWords([0, 1, 2, 3, 4, 5, 6])).toBe('every day');
    expect(daysWords([4, 0, 2])).toBe('Monday, Wednesday and Friday');
    expect(daysWords([1])).toBe('Tuesday');
    expect(daysWords([1, 2])).toBe('Tuesday and Wednesday');
  });

  it('gives the rest of Orbit first messages a week, a message to an alum counted once', () => {
    expect(weeklyFrom(goal())).toBe(4);
    expect(weeklyFrom(goal({ habits: ['answer'] }))).toBeUndefined();
    const acts = [
      { k: 'write', n: 2 },
      { k: 'alumni', n: 5 },
    ];
    expect(weeklyFrom(goal({ habits: [], reasons: ['work'], acts }))).toBe(8);
    expect(weeklyFrom(goal({ habits: [], reasons: ['work'], acts: [{ k: 'calls', n: 2 }] }))).toBeUndefined();
  });
});

describe('the cycles', () => {
  it('offers the ones still ahead, the likely one first', () => {
    expect(cycleChoices(NOW, 2028).map((c) => c.label)).toEqual([
      'Summer 2027',
      'Fall 2027',
      'Full-time 2028',
    ]);
    expect(cycleChoices(NOW, 2027)[0]!.label).toBe('Full-time 2027');
    expect(cycleChoices(new Date('2027-03-01T12:00:00Z'), 2029)[0]!.label).toBe('Summer 2027');
    expect(cycleChoices(new Date('2027-06-15T12:00:00Z'), 2029)[0]!.label).toBe('Summer 2028');
  });
  it('picks what they said before, and full time for a first job', () => {
    const all = cycleChoices(NOW, 2028);
    expect(likelyCycle(all, 'Fall 2027 internship', 'internship')).toBe('Fall 2027');
    expect(likelyCycle(all, undefined, 'internship')).toBe('Summer 2027');
    expect(likelyCycle(all, 'Summer 2027 internship', 'job')).toBe('Full-time 2028');
  });
});

describe('asking', () => {
  it('stops once it is set, and after it was put off twice', () => {
    expect(shouldAsk(readGoal('u'))).toBe(true);
    changeGoal('u', { putOff: 1 });
    expect(shouldAsk(readGoal('u'))).toBe(true);
    changeGoal('u', { putOff: 2 });
    expect(shouldAsk(readGoal('u'))).toBe(false);
  });
  it('asks again, once, for a goal from before the numbers', () => {
    changeGoal('u', { setAt: 'x', habits: ['one'] });
    expect(shouldAsk(readGoal('u'))).toBe(true);
    changeGoal('u', { acts: [{ k: 'write', n: 1 }] });
    expect(shouldAsk(readGoal('u'))).toBe(false);
  });
  it('drops what a broken store holds', () => {
    localStorage.setItem('orbit:goal:u', '{"habits":["one","fly"],"days":[0,9],"blocks":"x"}');
    expect(readGoal('u')).toMatchObject({ habits: ['one'], days: [0], blocks: [], putOff: 0 });
    localStorage.setItem('orbit:goal:u', 'nope');
    expect(readGoal('u').habits).toEqual([]);
  });
  it('tells the rest of Orbit, and leaves their own words alone', async () => {
    await db.users.put(user);
    await db.goals.put({ userId: 'u', networkingHard: 'mine', targetFunctions: ['pm'] } as never);
    await saveGoal(user, goal({ setAt: undefined }), NOW);
    expect(readGoal('u').setAt).toBe(NOW.toISOString());
    expect(await db.goals.get('u')).toMatchObject({
      cycleLabel: 'Summer 2027 internship',
      networkingHard: 'mine',
      targetFunctions: ['pm'],
    });
  });

  it('takes back its own words when the answer changes, and leaves out what is not picked any more', async () => {
    const g = goal({
      habits: [],
      reasons: ['work', 'other'],
      hopeWords: 'a podcast',
      acts: [{ k: 'write', n: 1 }],
    });
    await saveGoal(user, g, NOW);
    expect(await db.goals.get('u')).toMatchObject({ aim: 'a podcast', networkingHard: 'Nerves' });
    await saveGoal(user, { ...g, reasons: ['work'], blocks: ['time'] }, NOW);
    const now = await db.goals.get('u');
    expect(now?.aim ?? '').toBe('');
    expect(now?.networkingHard).not.toBe('Nerves');
    await saveGoal(user, { ...g, reasons: ['work'], blocks: [] }, NOW);
    expect((await db.goals.get('u'))?.networkingHard ?? '').toBe('');
  });
  it('gives the fields they are curious about to the rest of Orbit', async () => {
    const g = goal({
      habits: [],
      reasons: ['explore'],
      who: { explore: ['pm'] },
      acts: [{ k: 'ask', n: 1 }],
    });
    await saveGoal(user, g, NOW);
    expect((await db.goals.get('u'))?.targetFunctions).toEqual(['pm']);
    // next to their own, and only the newest answer
    await db.goals.update('u', { targetFunctions: ['swe', 'pm'] });
    await saveGoal(user, { ...g, who: { explore: ['design'] } }, NOW);
    expect((await db.goals.get('u'))?.targetFunctions).toEqual(['swe', 'design']);
    await saveGoal(user, { ...g, reasons: ['look'], who: {} }, NOW);
    expect((await db.goals.get('u'))?.targetFunctions).toEqual(['swe']);
  });
  it('goes on counting from where it was when it is changed', async () => {
    const first = '2026-12-01T10:00:00.000Z';
    await saveGoal(
      user,
      goal({ setAt: undefined, reasons: ['work'], acts: [{ k: 'alumni', n: 5 }] }),
      new Date(first),
    );
    const g = readGoal('u');
    await saveGoal(
      user,
      {
        ...g,
        acts: [
          { k: 'alumni', n: 9 },
          { k: 'calls', n: 2 },
        ],
      },
      NOW,
    );
    expect(readGoal('u')).toMatchObject({
      setAt: first,
      acts: [
        { k: 'alumni', n: 9, since: first, asked: NOW.toISOString() },
        { k: 'calls', n: 2, since: NOW.toISOString(), asked: NOW.toISOString() },
      ],
    });
  });
});

describe('how far today has come', () => {
  it('counts first messages sent today, and closes when there are enough', async () => {
    const g = goal({ habits: ['three'] });
    expect(await readToday(user, g, NOW)).toMatchObject({ on: true, share: 0, done: false });
    await db.outbound.bulkPut([
      sent('a'),
      sent('b', { sentAt: '2026-12-15T12:00:00Z' }),
      sent('c', { kind: 'reply' }),
    ]);
    expect((await readToday(user, g, NOW)).share).toBeCloseTo(1 / 3);
    await db.outbound.bulkPut([sent('d'), sent('e'), sent('f')]);
    expect(await readToday(user, g, NOW)).toMatchObject({ share: 1, done: true });
  });

  it('leaves out what there is nothing of, and is never done on nothing', async () => {
    const t = await readToday(user, goal({ habits: ['answer', 'followUp', 'prep'] }), NOW);
    expect(t).toMatchObject({ parts: [], share: 0, done: false });
  });

  it('is off on a day they did not pick, and without a goal', async () => {
    expect((await readToday(user, goal({ days: [4] }), NOW)).on).toBe(false);
    expect((await readToday(user, goal({ setAt: undefined }), NOW)).on).toBe(false);
  });

  it('counts someone added by hand, not an import, and a prep that was opened', async () => {
    const add = (id: string, sources: string[]) =>
      ({
        id,
        userId: 'u',
        isHuman: true,
        displayName: id,
        createdAt: NOW.toISOString(),
        sources,
      }) as unknown as Person;
    // a connection, so the call with them is one to prepare for
    await db.people.put({
      ...add('x', ['linkedin_csv']),
      linkedinConnectedOn: '2026-01-01',
      currentTitle: 'Analyst',
    });
    const g = goal({ habits: ['find', 'prep'] });
    await db.events.put({
      id: 'e',
      userId: 'u',
      startAt: '2026-12-16T20:00:00.000Z',
      endAt: '2026-12-16T20:30:00.000Z',
      status: 'confirmed',
      attendees: [],
      attendeePersonIds: ['x'],
      externalEventId: 'e',
    });
    expect((await readToday(user, g, NOW)).share).toBe(0);
    await db.people.put(add('y', ['linkedin_search']));
    expect((await readToday(user, g, NOW)).share).toBe(0.5);
    prepped('u', 'x', NOW);
    expect((await readToday(user, g, NOW)).done).toBe(true);
  });
});

it("LinkedIn messages planned for tomorrow do not use up today's", async () => {
  await db.outbound.bulkPut(
    Array.from({ length: 10 }, (_, i) =>
      sent(`q${i}`, {
        channel: 'linkedin',
        status: 'queued',
        sentAt: undefined,
        sendAt: '2026-12-17T15:00:00Z',
      }),
    ),
  );
  const t = await readToday(user, goal(), NOW);
  expect(t.stopped).toBe(false);
  expect(t.linkedInLeft).toBeGreaterThan(0);
});
