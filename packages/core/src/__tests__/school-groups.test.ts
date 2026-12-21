import { describe, expect, it } from 'vitest';
import { emailInSchoolGroup, SCHOOL_GROUPS, schoolGroup, schoolGroupFor } from '../text/schoolGroups';

const berkeley = schoolGroup('berkeley')!;
const stanford = schoolGroup('stanford')!;

describe('school groups', () => {
  it('are Berkeley, Stanford and the open Hustlers group, found by slug and nothing else', () => {
    expect(SCHOOL_GROUPS.map((g) => g.slug)).toEqual(['berkeley', 'stanford', 'hustlers']);
    expect(schoolGroup('berkeley')?.name).toBe('UC Berkeley');
    expect(schoolGroup('mit')).toBeUndefined();
    expect(schoolGroup(null)).toBeUndefined();
  });

  it('an address proves the school by its domain or a department under it, never by a look-alike', () => {
    expect(emailInSchoolGroup('oski@berkeley.edu', berkeley)).toBe(true);
    expect(emailInSchoolGroup(' Oski@EECS.Berkeley.edu ', berkeley)).toBe(true);
    expect(emailInSchoolGroup('tree@cs.stanford.edu', stanford)).toBe(true);
    expect(emailInSchoolGroup('tree@alumni.stanford.edu', stanford)).toBe(true);
    for (const bad of [
      'oski@notberkeley.edu',
      'oski@berkeley.edu.evil.com',
      'oski@gmail.com',
      'berkeley.edu',
      '@berkeley.edu',
      'a@b@berkeley.edu',
      '',
      null,
      undefined,
    ])
      expect(emailInSchoolGroup(bad, berkeley), String(bad)).toBe(false);
    expect(emailInSchoolGroup('oski@berkeley.edu', stanford)).toBe(false);
  });

  it('reads a school name the way LinkedIn and Settings write it', () => {
    for (const name of [
      'University of California, Berkeley',
      'UC Berkeley',
      'University of California, Berkeley - Walter A. Haas School of Business',
      'University of California, Berkeley, Haas School of Business',
      'UC Berkeley College of Engineering',
      'Berkeley Haas',
      'Berkeley College of Chemistry',
      'Berkeley',
      'Cal',
      'Haas School of Business',
    ])
      expect(schoolGroupFor(name)?.slug, name).toBe('berkeley');
    for (const name of [
      'Stanford University',
      'Stanford',
      'Stanford University Graduate School of Business',
      'Stanford Graduate School of Business',
      'Stanford Law School',
      'Stanford University School of Medicine',
    ])
      expect(schoolGroupFor(name)?.slug, name).toBe('stanford');
  });

  it('is strict: another school, a course or a high school is not a degree there', () => {
    for (const name of [
      'Berkeley College',
      'Berkeley College, New York',
      'Berkeley City College',
      'Berklee College of Music',
      'Berkeley High School',
      'UC Berkeley Extension',
      'University of California, Berkeley Extension',
      'UC Berkeley Coding Boot Camp',
      'Stanford Online',
      'Stanford Online High School',
      'Stanford Continuing Studies',
      'Stanford University Summer Session',
      'Stanford Pre-Collegiate Studies',
      'University of California, Los Angeles',
      'UC Davis',
      'California State University, East Bay',
      'Stamford University',
      'Harvard University',
      'California Polytechnic State University',
      '',
      null,
      undefined,
    ])
      expect(schoolGroupFor(name), String(name)).toBeUndefined();
  });
});
