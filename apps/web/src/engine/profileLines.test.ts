import { describe, expect, it } from 'vitest';
import { bestClause, type ProfileJob, profileLines } from './profileLines';

// made-up people: what is tested is how a profile is read, never a real person's
const job = (
  company: string,
  title: string,
  description?: string,
  over: Partial<ProfileJob> = {},
): ProfileJob => ({
  company,
  title,
  description,
  start: '2021-03',
  end: '2023-04',
  current: false,
  ...over,
});
const at = { company: 'Acme', title: 'Product Manager' };
const lines = (...experience: ProfileJob[]) => profileLines({ experience }, at);

describe('what a profile says that a headline does not', () => {
  it('says what someone started with what it was, or by name', () => {
    expect(
      lines(
        job(
          'Tiny Lamps',
          'Founder & CEO',
          'Founded and scaled a $90K+ revenue lamp business from a dorm room, partnering with 40+ shops across the state.',
        ),
      ).deep,
    ).toEqual(['Founded Tiny Lamps: a $90K+ revenue lamp business from a dorm room']);
    expect(lines(job('Tiny Lamps', 'Founder'), job('Kite Club', 'Co-Founder')).deep).toEqual([
      'Founded Tiny Lamps, co-founded Kite Club',
    ]);
  });

  it('takes the half of a long sentence that says how big it was', () => {
    expect(
      lines(
        job(
          'Meals Forward',
          'Co-Founder',
          'Partnered with the dining office to launch a donate button in their app and a weekly meal swipe program for students in need, collectively raising $300,000+.',
        ),
      ).deep,
    ).toEqual(['Co-founded Meals Forward: raised $300,000+']);
  });

  it('does not say someone founded the accelerator, platform or school behind their company', () => {
    for (const org of ['Y Combinator', 'Instagram', 'Duke University'])
      expect(lines(job(org, 'Founder')).deep, org).toEqual([]);
    // the word is part of the lab's name
    expect(lines(job('Lakeside Lab', 'Research Assistant @ The Founder Lab')).deep).toEqual([]);
  });

  it('leaves out duties anyone could list', () => {
    for (const d of [
      'Responsible for various projects with cross-functional teams.',
      'Developed responsive web interfaces using HTML, CSS and React.',
      'Worked closely with stakeholders to ensure best practices.',
    ])
      expect(bestClause(d), d).toBeUndefined();
  });

  it('keeps the capital of a name', () => {
    expect(lines(job('Big Blue', 'Account Lead', 'Cisco account grown to 400% of target')).deep).toEqual([
      'At Big Blue: Cisco account grown to 400% of target',
    ]);
  });

  it('never ends a line on "...", a loose word, or without the number that made it worth saying', () => {
    const c = bestClause(
      'Tested 1500 patients across four rural clinics to compare two ways of screening for a rare eye disease in adults.',
    )!;
    expect(c.text).toBe('Tested 1500 patients across four rural clinics');
    expect(c.text.length).toBeLessThanOrEqual(70);
  });

  it('does not repeat health, family or age, or how to reach them', () => {
    expect(
      lines(
        job('Private Family Employer', 'Caregiver', 'Served as a caregiver for a 35 year old man.'),
        job('Oak House', 'Caregiver', 'Helped 3 residents with a disability every day for 200 days.'),
      ),
    ).toMatchObject({ deep: [], plain: [] });
    expect(bestClause('Book a demo at tinylamps.com to join 500+ customers')).toBeUndefined();
  });

  it('names a place both have been, once', () => {
    const p = { experience: [job('Kite Club', 'Treasurer', 'Raised $5,000 for new kites')] };
    expect(profileLines(p, at, { employers: ['Kite Club'] })).toMatchObject({
      shared: ['Also at Kite Club, 2021'],
      deep: [],
    });
    // the company they are at now is on the card
    expect(profileLines({ experience: [job('Acme', 'PM')] }, at, { employers: ['Acme'] }).shared).toEqual([]);
  });

  it('puts something else before a third company they founded', () => {
    const { deep } = lines(
      job('One Co', 'Founder', 'Sold 400+ kits to schools'),
      job('Two Co', 'Founder', 'Sold 500+ kits to schools'),
      job('Three Co', 'Founder', 'Sold 600+ kits to schools'),
      job('Big Fund', 'Investor', 'Assessed 1k+ startups worldwide'),
    );
    expect(deep[2]).toBe('At Big Fund: assessed 1k+ startups worldwide');
    expect(deep).toHaveLength(4);
  });

  it('has the plain facts for a profile with no descriptions', () => {
    const p = {
      experience: [
        job('Acme', 'Product Manager', undefined, { current: true, start: '2024-05', end: undefined }),
        job('Blue Bank', 'Analyst', undefined, { start: '2020-01', end: '2023-02' }),
        job('Red Bank', 'Intern'),
      ],
      education: [{ school: 'Duke University', field: 'Biology' }],
    };
    expect(profileLines(p, at)).toEqual({
      shared: [],
      deep: [],
      plain: [
        'Analyst at Blue Bank for 3 years',
        'Before that: Red Bank',
        'Studied Biology at Duke',
        'There since May 2024',
      ],
    });
  });
});
