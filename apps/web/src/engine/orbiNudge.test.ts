import type { Person } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import type { DailyGoal, Today } from './orbiGoals';
import {
  changeNudges,
  ignored,
  leaveAlone,
  mayPeek,
  type NudgeMind,
  nudgeFor,
  pressed,
  readNudges,
  type Waiting,
} from './orbiNudge';

const at = (h: number, day = 16) => new Date(2026, 11, day, h, 0);
const who = (id: string) => ({ id, displayName: id }) as Person;
const goal = (over: Partial<DailyGoal> = {}): DailyGoal => ({
  habits: ['one'],
  days: [2],
  blocks: [],
  putOff: 0,
  setAt: 'x',
  ...over,
});
const today = (over: Partial<Today> = {}): Today => ({
  day: '2026-12-16',
  on: true,
  parts: [{ habit: 'one', done: 0 }],
  share: 0,
  done: false,
  stopped: false,
  linkedInLeft: 9,
  ...over,
});
const waiting = (over: Partial<Waiting> = {}): Waiting => ({
  replies: [],
  followUps: [],
  drafts: [{ who: who('jonah'), draftId: 'd' }],
  calls: [],
  ...over,
});
beforeEach(() => localStorage.clear());

it('says what is next before the afternoon only when it was asked', () => {
  expect(nudgeFor(waiting(), goal(), today(), at(10))).toBeUndefined();
  expect(nudgeFor(waiting(), goal(), today(), at(10), true)).toBeDefined();
});

describe('when it may lean out', () => {
  const m = (over: Partial<NudgeMind> = {}): NudgeMind => ({ missed: 0, ...over });
  it('never at night, never twice in a day, never when told not to', () => {
    expect(mayPeek(m(), at(10))).toBe(true);
    expect(mayPeek(m(), at(7))).toBe(false);
    expect(mayPeek(m(), at(22))).toBe(false);
    expect(mayPeek(m({ peeked: '2026-12-16' }), at(16))).toBe(false);
    expect(mayPeek(m({ off: true }), at(10))).toBe(false);
  });
  it('asks less when it is not pressed, then stops, and a press brings it back', () => {
    expect(mayPeek(m({ missed: 2, peeked: '2026-12-15' }), at(16))).toBe(false);
    expect(mayPeek(m({ missed: 2, peeked: '2026-12-13' }), at(16))).toBe(true);
    for (let i = 0; i < 4; i++) ignored('u');
    expect(mayPeek(readNudges('u'), at(16))).toBe(false);
    pressed('u');
    expect(mayPeek({ ...readNudges('u'), peeked: '2026-12-10' }, at(16))).toBe(true);
  });
  it('is left alone for the day, or for the week', () => {
    leaveAlone('u', 1, at(16));
    expect(mayPeek(readNudges('u'), at(21))).toBe(false);
    expect(mayPeek(readNudges('u'), at(9, 17))).toBe(true);
    leaveAlone('u', 7, at(16));
    expect(mayPeek(readNudges('u'), at(20, 22))).toBe(false);
    expect(mayPeek(readNudges('u'), at(9, 23))).toBe(true);
    changeNudges('u', () => ({ off: true }));
    expect(mayPeek(readNudges('u'), at(9, 30))).toBe(false);
  });
});

describe('what it leans out for', () => {
  it('a goal that is not done, only on its day and later in the day', () => {
    expect(nudgeFor(waiting(), goal(), today(), at(14))).toBeUndefined();
    expect(nudgeFor(waiting(), goal(), today(), at(15))).toMatchObject({ kind: 'write', draftId: 'd' });
    expect(nudgeFor(waiting(), goal(), today({ on: false }), at(16))).toBeUndefined();
    expect(nudgeFor(waiting(), goal(), today({ done: true }), at(16))).toBeUndefined();
    // out of messages for today is a good place to stop
    expect(nudgeFor(waiting(), goal(), today({ stopped: true }), at(16))).toBeUndefined();
    expect(nudgeFor(waiting(), goal(), today({ parts: [] }), at(16))).toBeUndefined();
  });
  it('someone who wrote back on any day, and a follow up first for whoever forgets', () => {
    const w = waiting({ replies: [{ who: who('priya'), at: 'x' }], followUps: [{ who: who('maya') }] });
    expect(nudgeFor(w, goal(), today({ on: false }), at(9))).toMatchObject({ kind: 'reply' });
    expect(nudgeFor(w, goal({ blocks: ['forget'] }), today(), at(9))).toMatchObject({ kind: 'followUp' });
  });
  it('finding someone, when there is nobody to write to', () => {
    expect(nudgeFor(waiting({ drafts: [] }), goal(), today(), at(16))).toEqual({ kind: 'find' });
    const w = waiting({ calls: [{ who: who('priya') }] });
    expect(
      nudgeFor(w, goal({ habits: ['prep'] }), today({ parts: [{ habit: 'prep', done: 0 }] }), at(16)),
    ).toMatchObject({ kind: 'prep' });
  });
});

describe('a goal with numbers', () => {
  const left = (habit: Today['parts'][number]['habit'], over: Partial<Today> = {}) =>
    today({ parts: [{ habit, done: 0 }], ...over });
  const g = goal({ habits: [], acts: [{ k: 'write', n: 1 }] });
  it('brings up a message to someone they know for catching up, never for writing to someone new', () => {
    const w = waiting({ drafts: [], catchUps: [{ who: who('sam'), draftId: 's' }] });
    expect(nudgeFor(w, g, left('catch'), at(16))).toMatchObject({ kind: 'write', draftId: 's' });
    expect(nudgeFor(w, g, left('write'), at(16))).toEqual({ kind: 'find' });
    expect(nudgeFor(waiting(), g, left('catch'), at(16))).toEqual({ kind: 'catch' });
  });
  it('leaves them alone when the week is on track', () => {
    expect(nudgeFor(waiting(), g, left('write', { ahead: true }), at(16))).toBeUndefined();
  });
});
