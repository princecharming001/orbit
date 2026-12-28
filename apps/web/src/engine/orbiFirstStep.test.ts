import type { Person } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { type DailyGoal, notStarted } from './orbiGoals';
import { firstStep, type Waiting } from './orbiNudge';

const who = (id: string) => ({ id, displayName: id }) as Person;
const none: Waiting = { replies: [], followUps: [], drafts: [], calls: [] };
const goal = (...ks: string[]) => ({ acts: ks.map((k) => ({ k, n: 1 })) });

describe('the first thing to do once a goal is set', () => {
  it('is a message already written, when a goal is about writing', () =>
    expect(
      firstStep(goal('connect', 'write'), {
        ...none,
        drafts: [{ who: who('a') }, { who: who('b'), draftId: 'd' }],
      }),
    ).toEqual({ kind: 'write', who: who('b'), draftId: 'd' }));
  it('is never a message to someone else when the goal is about a kind of person', () =>
    expect(firstStep(goal('investors'), { ...none, drafts: [{ who: who('a'), draftId: 'd' }] })).toEqual({
      kind: 'find',
    }));
  it('is a follow up that is written, for a goal about following up', () =>
    expect(firstStep(goal('followUp'), { ...none, followUps: [{ who: who('a'), draftId: 'f' }] })).toEqual({
      kind: 'followUp',
      who: who('a'),
      draftId: 'f',
    }));
  it('is someone they know for keeping up, and finding someone for the rest', () => {
    expect(firstStep(goal('catch'), none)).toEqual({ kind: 'catch' });
    const written = { ...none, catchUps: [{ who: who('a'), draftId: 'c' }] };
    expect(firstStep(goal('catch'), written)).toEqual({ kind: 'write', who: who('a'), draftId: 'c' });
    expect(firstStep(goal('write'), written)).toEqual({ kind: 'find' });
    expect(firstStep(goal('write', 'calls'), none)).toEqual({ kind: 'find' });
    expect(firstStep({}, none)).toEqual({ kind: 'find' });
  });
});

describe('before the first day of a goal', () => {
  // a Monday
  const g = { setAt: '2026-12-28T15:00:00.000Z', days: [1, 2, 3] } as DailyGoal;
  it('lasts until the first day they picked', () => {
    expect(notStarted(g, new Date('2026-12-28T20:00:00.000Z'))).toBe(true);
    expect(notStarted(g, new Date('2026-12-29T09:00:00.000Z'))).toBe(false);
  });
  it('does not come back on a later day off', () => {
    expect(notStarted(g, new Date('2027-01-01T09:00:00.000Z'))).toBe(false);
    expect(notStarted(g, new Date('2027-01-11T09:00:00.000Z'))).toBe(false);
  });
});
