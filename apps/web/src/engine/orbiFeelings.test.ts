import { beforeEach, describe, expect, it } from 'vitest';
import {
  closeness,
  type Event,
  type Feelings,
  feel,
  feelingsNow,
  felt,
  firstToday,
  isShort,
  readFeelings,
  restingFace,
  setManner,
} from './orbiFeelings';

const at = (h: number, day = 16) => new Date(2026, 11, day, h, 0);
const f = (over: Partial<Feelings> = {}): Feelings => ({
  mood: 2,
  energy: -3,
  at: at(12).toISOString(),
  bond: 20,
  grew: 0,
  day: '2026-12-16',
  met: at(12, 1).toISOString(),
  manner: 'full',
  ...over,
});
const since = (start: Feelings, ...what: Event[]) => what.reduce((x, e) => felt(x, e, at(12)).next, start);
beforeEach(() => localStorage.clear());

describe('how it feels', () => {
  it('sulks a while when someone is rude, and one kind word ends it', () => {
    const hurt = since(f(), 'rude', 'rude');
    expect(isShort(hurt, at(12))).toBe(true);
    expect(restingFace(hurt, at(12))).toBe('grumpy');
    const sorry = felt(hurt, 'sorry', at(12));
    expect(sorry.flash).toBe('touched');
    expect(isShort(sorry.next, at(12))).toBe(false);
  });
  it('has forgotten it by the next day', () => {
    const hurt = since(f(), 'rude', 'rude', 'rude');
    expect(hurt.mood).toBeLessThan(0);
    expect(isShort(hurt, at(8, 17))).toBe(false);
  });
  it('is never hurt by someone new, or in calm', () => {
    const early = felt(f({ met: at(9).toISOString() }), 'rude', at(12));
    expect(early.next.mood).toBeGreaterThan(0);
    expect(early.flash).toBeUndefined();
    expect(felt(f({ manner: 'calm' }), 'rude', at(12)).flash).toBeUndefined();
  });
  it('drifts back to rest, and stays within its bounds', () => {
    const glad = since(f(), 'goal', 'goal', 'goal');
    expect(glad.mood).toBe(10);
    expect(feelingsNow(glad, at(20)).mood).toBeCloseTo(6);
    expect(since(f(), 'rude', 'rude', 'rude', 'rude', 'rude').mood).toBe(-6);
  });
  it('grows closer by no more than two a day, and never less close', () => {
    const day = since(f(), 'thanks', 'goal', 'helped', 'rude');
    expect(day.bond).toBe(22);
    expect(closeness({ bond: 20 })).toBe('new');
    expect(closeness({ bond: 25 })).toBe('familiar');
    expect(closeness({ bond: 60 })).toBe('close');
  });
  it('is dizzy once a minute at most', () => {
    const once = felt(f(), 'dizzy', at(12));
    expect(once.flash).toBe('dizzy');
    expect(felt(once.next, 'dizzy', at(12)).flash).toBeUndefined();
  });
  it('is slow in the morning, awake by lunch and yawning at night', () => {
    expect(restingFace(f(), at(8))).toBe('groggy');
    expect(restingFace(f(), at(13))).toBe('content');
    expect(restingFace(f(), at(23))).toBe('groggy');
    expect(restingFace(f({ mood: 8, energy: 2 }), at(13))).toBe('bright');
    expect(restingFace(f({ mood: 8, energy: 2, manner: 'plain' }), at(13))).toBe('content');
  });
});

it('is kept, and starts over from a broken store', () => {
  expect(feel('u', 'thanks', at(12))).toBe('touched');
  expect(readFeelings('u', at(12)).mood).toBe(5);
  setManner('u', 'plain', at(12));
  expect(feel('u', 'thanks', at(12))).toBeUndefined();
  localStorage.setItem('orbit:orbi-feels:u', '{');
  expect(readFeelings('u', at(12)).mood).toBe(2);
  expect(firstToday('u', at(9))).toBe(true);
  expect(firstToday('u', at(12))).toBe(false);
  expect(firstToday('u', at(9, 17))).toBe(true);
});
