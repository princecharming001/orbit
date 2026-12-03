import { describe, expect, it } from 'vitest';
import {
  limitNotes,
  paceLabel,
  perDay,
  stepIndexFor,
  WEEKLY_TARGET_DEFAULT,
  WEEKLY_TARGET_MAX,
  WEEKLY_TARGET_STEPS,
  weeklyTargetSteps,
} from './WeeklyTargetSlider';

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

describe('the slider runs from 1 to 20 and starts at 4', () => {
  it('stops on every whole number from 1 to 20', () => {
    expect(WEEKLY_TARGET_MAX).toBe(20);
    expect(WEEKLY_TARGET_DEFAULT).toBe(4);
    expect(WEEKLY_TARGET_STEPS).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(stepIndexFor(4)).toBe(3);
    expect(stepIndexFor(20)).toBe(19);
  });

  it('stretches to hold a target set earlier, so it is never shown as a smaller number', () => {
    const steps = weeklyTargetSteps(60);
    expect(steps.slice(0, 20)).toEqual(WEEKLY_TARGET_STEPS);
    expect(steps.at(-1)).toBe(60);
    expect(steps[stepIndexFor(60, steps)]).toBe(60);
    // a value between two stops lands on the first stop at or above it
    expect(weeklyTargetSteps(33).at(-1)).toBe(35);
    expect(weeklyTargetSteps(350).at(-1)).toBe(350);
    // nothing beyond what was asked for when it is within the slider
    expect(weeklyTargetSteps(12)).toEqual(WEEKLY_TARGET_STEPS);
  });
});
