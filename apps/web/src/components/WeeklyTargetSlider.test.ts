import { describe, expect, it } from 'vitest';
import { limitNotes, paceLabel, perDay } from './WeeklyTargetSlider';

// the defaults: 15 emails and 10 LinkedIn messages a day, five working days
const LIMITS = { perWeek: 125, perDay: 25 };

describe('the pace slider and the limits line say the same thing', () => {
  it('says what a target means per weekday while it is within the limits', () => {
    expect(perDay(1, LIMITS)).toBe('one over the week');
    expect(perDay(4, LIMITS)).toBe('4 spread over the week');
    expect(perDay(100, LIMITS)).toBe('about 20 a weekday');
    expect(perDay(125, LIMITS)).toBe('about 25 a weekday');
  });

  it('never promises more a weekday than the daily limits allow', () => {
    // the top of the slider: 350 a week is 70 a weekday on paper, 25 in fact
    expect(perDay(350, LIMITS)).toBe('at most 25 a weekday');
    expect(paceLabel(350)).toBe('Full season push');
    const note = limitNotes(350, LIMITS).find((n) => n.kind === 'cap')!;
    expect(note.text).toContain('about 125 a week');
    // 25 a day over five days is the 125 the line gives
    expect(25 * 5).toBe(LIMITS.perWeek);
  });

  it('falls back to the plain count when the limits are not known yet', () => {
    expect(perDay(350)).toBe('about 70 a weekday');
    expect(perDay(350, { perWeek: 125 })).toBe('about 70 a weekday');
  });

  it('follows a lower limit the student set', () => {
    // 5 emails and 3 LinkedIn messages a day
    expect(perDay(60, { perWeek: 40, perDay: 8 })).toBe('at most 8 a weekday');
    expect(perDay(30, { perWeek: 40, perDay: 8 })).toBe('about 6 a weekday');
  });
});
