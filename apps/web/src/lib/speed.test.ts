import { beforeEach, describe, expect, it } from 'vitest';
import { callName, measured, pageKind, resetSpeedForTests, speedNumbers, within, writeSpeed } from './speed';

describe('the speed numbers', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSpeedForTests();
  });

  it('keeps how many, how many were quick, and a spread, per journey', () => {
    for (let i = 0; i < 18; i++) measured('press', 40);
    measured('press', 180);
    measured('press', 900);
    const { press } = speedNumbers();
    expect(press).toMatchObject({ n: 20, quick: 18, max: 900 });
    expect(within(press!, 0.5)).toBe(50);
    expect(within(press!, 0.95)).toBe(200);
    expect(within(press!, 1)).toBe(900);
  });

  it('adds up the last seven days and lets go of what is older than two weeks', () => {
    for (let day = 1; day <= 20; day++) {
      measured('press', 10);
      writeSpeed(new Date(2026, 9, day, 12));
    }
    expect(speedNumbers(7, new Date(2026, 9, 20, 13)).press?.n).toBe(7);
    expect(Object.keys(JSON.parse(localStorage.getItem('orbit.speed')!))).toHaveLength(14);
  });

  it('adds to what another tab wrote', () => {
    measured('press', 10);
    writeSpeed();
    resetSpeedForTests();
    measured('press', 300);
    expect(speedNumbers().press).toMatchObject({ n: 2, quick: 1, max: 300 });
  });

  it('starts over when what is stored cannot be read', () => {
    localStorage.setItem('orbit.speed', 'not json');
    measured('press', 10);
    expect(speedNumbers().press?.n).toBe(1);
  });

  it('names a page by its kind and a call by its route, never by who it is about', () => {
    expect(pageKind('/people/ana-lopez-77')).toBe('person');
    expect(pageKind('/')).toBe('home');
    expect(pageKind('/friends/join/SECRET')).toBe('friends');
    expect(pageKind('/ana')).toBe('other');
    const fn = 'https://x.supabase.co/functions/v1/orbit-api';
    expect(callName(`${fn}/goals/list?u=ana`)).toBe('call api goals/list');
    expect(callName(`${fn}/people/7f3c9a00-1111/ana@x.edu`)).toBe('call api people');
    expect(callName('https://gmail.googleapis.com/gmail/v1/users/ana@x.edu/messages')).toBe(
      'call gmail.googleapis.com',
    );
    expect(callName(`${location.origin}/assets/x.js`)).toBeUndefined();
  });
});
