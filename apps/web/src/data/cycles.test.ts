import { isInternCycle } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import {
  academicYear,
  cycleOptions,
  cycleProblem,
  defaultCycle,
  gradYearChoices,
  yearChoiceLabel,
} from './options';

const oct = new Date('2026-10-22');
const march = new Date('2027-03-10');
const june = new Date('2027-06-20');

describe('recruiting cycles', () => {
  it('count the school year from August', () => {
    expect(academicYear(new Date('2026-07-31'))).toBe(2026);
    expect(academicYear(new Date('2026-08-01'))).toBe(2027);
    expect(academicYear(march)).toBe(2027);
  });

  it('suggest the summer to go for by the date', () => {
    // fall: next summer's applications are open
    expect(cycleOptions(oct)[0]!.value).toBe('Summer 2027 internship');
    // spring: this summer's are still open
    expect(cycleOptions(march)[0]!.value).toBe('Summer 2027 internship');
    // from June it is next year's summer
    expect(cycleOptions(june)[0]!.value).toBe('Summer 2028 internship');
  });

  it('suggest full-time work first for seniors and recent graduates', () => {
    expect(cycleOptions(oct, 2027)[0]!.value).toBe('Full-time 2027 new grad');
    expect(cycleOptions(oct, 2026)[0]!.value).toBe('Full-time 2027 new grad');
    expect(cycleOptions(march, 2025)[0]!.value).toBe('Full-time 2027 new grad');
    // a junior still looks for internships, with the new-grad year after them
    const junior = cycleOptions(oct, 2028).map((c) => c.value);
    expect(junior[0]).toBe('Summer 2027 internship');
    expect(junior).toContain('Full-time 2027 new grad');
    expect(junior.indexOf('Summer 2027 internship')).toBeLessThan(junior.indexOf('Full-time 2027 new grad'));
  });

  it('start a profile on the cycle that fits', () => {
    expect(defaultCycle(oct)).toBe('Summer 2027 internship');
    expect(defaultCycle(oct, 2029)).toBe('Summer 2027 internship');
    expect(defaultCycle(oct, 2027)).toBe('Full-time 2027 new grad');
    expect(defaultCycle(oct, 2026)).toBe('Full-time 2027 new grad');
  });

  it('read as an internship only when they are one', () => {
    for (const c of cycleOptions(oct)) {
      const full = /full-time|new grad|not recruiting|phd/i.test(c.value);
      if (full) expect(isInternCycle(c.value), c.value).toBe(false);
    }
    expect(isInternCycle('Summer 2027 internship')).toBe(true);
  });

  it('list no cycle twice', () => {
    for (const d of [oct, march, june]) {
      const v = cycleOptions(d, 2027).map((c) => c.value);
      expect(new Set(v).size).toBe(v.length);
    }
  });

  it('say gently when a cycle does not read like one, and never for a real one', () => {
    expect(cycleProblem('banana')).toMatch(/does not look like a recruiting cycle/i);
    expect(cycleProblem('asdf')).toBeDefined();
    expect(cycleProblem('')).toBeUndefined();
    expect(cycleProblem('   ')).toBeUndefined();
    for (const ok of [
      'Summer 2027 internship',
      'Full-time 2027 new grad',
      'Fall 2027 co-op',
      'Spring 2028 internship',
      'PhD or grad school applications',
      'Not recruiting, building my network',
      '2027 externship or insight week',
      'Winter 2027 research',
    ])
      expect(cycleProblem(ok), ok).toBeUndefined();
    for (const c of cycleOptions(oct, 2027)) expect(cycleProblem(c.value), c.value).toBeUndefined();
  });
});

describe('graduation years', () => {
  it('include recent graduates, seniors and the years ahead for a bachelor', () => {
    // class of 2027 is the senior class in October 2026
    expect(gradYearChoices(oct, 'BS')).toEqual([2025, 2026, 2027, 2028, 2029, 2030]);
    expect(gradYearChoices(oct, undefined)).toEqual([2025, 2026, 2027, 2028, 2029, 2030, 2031, 2032]);
  });

  it('fit a master or a PhD, and keep a saved year that is outside the list', () => {
    expect(gradYearChoices(oct, 'MBA')).toEqual([2025, 2026, 2027, 2028]);
    expect(gradYearChoices(oct, 'MS')).toEqual([2025, 2026, 2027, 2028]);
    expect(gradYearChoices(oct, 'PhD')).toHaveLength(8);
    expect(gradYearChoices(oct, 'BS', 2012)).toEqual([2012, 2025, 2026, 2027, 2028, 2029, 2030]);
    expect(gradYearChoices(oct, 'BS', 2027)).toHaveLength(6);
  });

  it('say what each year means for the student now', () => {
    expect(yearChoiceLabel(2025, 'BS', oct)).toBe('graduated');
    expect(yearChoiceLabel(2026, undefined, oct)).toBe('graduated');
    expect(yearChoiceLabel(2027, 'BS', oct)).toBe('senior');
    expect(yearChoiceLabel(2028, 'BS', oct)).toBe('junior');
    expect(yearChoiceLabel(2029, 'BS', oct)).toBe('sophomore');
    expect(yearChoiceLabel(2030, 'BS', oct)).toBe('first-year');
    // no degree known: a year past a bachelor's is a longer program
    expect(yearChoiceLabel(2031, undefined, oct)).toBe('grad program');
    expect(yearChoiceLabel(2028, 'MBA', oct)).toBe('first-year MBA student');
    expect(yearChoiceLabel(2029, 'PhD', oct)).toBe('PhD student');
    // after commencement in the spring the class is gone, before it they are seniors
    expect(yearChoiceLabel(2027, 'BS', march)).toBe('senior');
    expect(yearChoiceLabel(2027, 'BS', june)).toBe('graduated');
  });
});
