import { describe, expect, it } from 'vitest';
import {
  fromFields,
  mondayMorning,
  pickedFromWords,
  pickProblem,
  quickPicks,
  tomorrowMorning,
  whenWords,
} from './pickTime';

// Saturday Dec 5 2026, 3:12 pm on the test's own clock
const now = new Date(2026, 11, 5, 15, 12);

describe('Schedule send times', () => {
  it('tomorrow morning is 8:00 am the next day', () => {
    const t = tomorrowMorning(now);
    expect([t.getDate(), t.getHours(), t.getMinutes()]).toEqual([6, 8, 0]);
  });

  it('Monday morning is the next Monday, a week on when today is Monday', () => {
    expect(mondayMorning(now).getDate()).toBe(7);
    const monday = new Date(2026, 11, 7, 7, 0);
    expect(mondayMorning(monday).getDate()).toBe(14);
  });

  it('drops Monday morning when tomorrow is Monday', () => {
    expect(quickPicks(now).map((p) => p.key)).toEqual(['tomorrow', 'monday']);
    const sunday = new Date(2026, 11, 6, 10, 0);
    expect(quickPicks(sunday).map((p) => p.key)).toEqual(['tomorrow']);
  });

  it('says a time the way the scheduled line does', () => {
    expect(whenWords(new Date(2026, 11, 8, 9, 0), now)).toBe('Tue, Dec 8, 9:00 am');
    expect(whenWords(new Date(2027, 0, 4, 14, 30), now)).toBe('Mon, Jan 4, 2027, 2:30 pm');
  });

  it('reads the date and time fields back on the student clock', () => {
    const d = fromFields('2026-12-09', '09:30');
    expect(d && [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([
      2026, 11, 9, 9, 30,
    ]);
    expect(fromFields('', '09:30')).toBeUndefined();
    expect(fromFields('2026-12-09', '')).toBeUndefined();
  });

  it('refuses a time in the past, too soon, or too far ahead', () => {
    expect(pickProblem(undefined, now)).toBe('Pick a date and a time.');
    expect(pickProblem(new Date(now.getTime() - 60_000), now)).toBe('Pick a time later than now.');
    expect(pickProblem(new Date(now.getTime() + 60_000), now)).toBe('Pick a time later than now.');
    expect(pickProblem(new Date(now.getTime() + 61 * 86_400_000), now)).toMatch(/next 60 days/);
    expect(pickProblem(tomorrowMorning(now), now)).toBeUndefined();
  });

  it('a day with "morning" is 8:00 am, a day alone is no time', () => {
    const day = new Date(2026, 11, 8);
    expect(
      pickedFromWords({ at: day, dayOnly: true }, 'schedule my drafts for tuesday morning')?.getHours(),
    ).toBe(8);
    expect(pickedFromWords({ at: day, dayOnly: true }, 'schedule my drafts for tuesday')).toBeUndefined();
    const nine = new Date(2026, 11, 8, 9);
    expect(pickedFromWords({ at: nine }, 'tuesday 9am')).toBe(nine);
    expect(pickedFromWords(undefined, 'schedule my drafts')).toBeUndefined();
  });
});
