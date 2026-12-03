import { describe, expect, it } from 'vitest';
import {
  BIG_SCHOOLS,
  domainFollowsSchool,
  emailHost,
  loadSchools,
  schoolOrgDomain,
  suggestSchools,
  TOP_SCHOOLS,
} from './schools';

const top = async (q: string, email?: string, n = 6) =>
  (await suggestSchools(q, n, { email })).map((s) => s.value);

describe('school suggestions rank by size', () => {
  it('puts the school a student means first, not the one with the nicest-fitting name', async () => {
    expect((await top('University of Michigan'))[0]).toBe('University of Michigan - Ann Arbor');
    // "mich": the two big Michigan schools come before the small and the technical ones
    expect((await top('mich')).slice(0, 2)).toEqual([
      'University of Michigan - Ann Arbor',
      'Michigan State University',
    ]);
    expect((await top('Boston')).slice(0, 2)).toEqual(['Boston University', 'Boston College']);
    const boston = await top('Boston', undefined, 12);
    expect(boston.indexOf('Boston Baptist College')).toBeGreaterThan(1);
    const northeastern = await top('Northeastern', undefined, 12);
    expect(northeastern[0]).toBe('Northeastern University');
    expect(northeastern.indexOf('Northeastern Junior College')).toBeGreaterThan(0);
    expect((await top('Rutgers'))[0]).toBe('Rutgers University, New Brunswick');
  });

  it('puts the school the typed email belongs to first', async () => {
    expect((await top('Michigan'))[0]).toBe('University of Michigan - Ann Arbor');
    expect((await top('Michigan', 'sam@msu.edu'))[0]).toBe('Michigan State University');
    expect((await top('univ', 'sam@cornell.edu'))[0]).toBe('Cornell University');
    expect((await top('univ'))[0]).not.toBe('Cornell University');
    // a subdomain of the school's own domain is the school's
    expect((await top('univ', 'sam@mail.cornell.edu'))[0]).toBe('Cornell University');
    expect((await top('new', 'sam@rutgers.edu'))[0]).toBe('Rutgers University, New Brunswick');
  });

  it('leaves the ranking alone for an address that says nothing about a school', async () => {
    const plain = await top('mich');
    expect(await top('mich', 'sam@gmail.com')).toEqual(plain);
    expect(await top('mich', 'not an email')).toEqual(plain);
    expect(await top('mich', '')).toEqual(plain);
  });

  it('ranks an office or an online arm below the campus', async () => {
    const found = await suggestSchools('university system', 40);
    const names = found.map((s) => s.value);
    for (const [i, n] of names.entries()) {
      if (/system (office|administration)/i.test(n)) {
        expect(i, n).toBeGreaterThan(names.findIndex((m) => !/system (office|administration)/i.test(m)));
      }
    }
  });

  it('names only schools that are in the list, once each', async () => {
    const names = new Set((await loadSchools()).map((s) => s.name));
    const all = [...TOP_SCHOOLS, ...BIG_SCHOOLS];
    expect(all.filter((n) => !names.has(n))).toEqual([]);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('school domains', () => {
  it('reduces an address or a host to the part that names the school', () => {
    expect(schoolOrgDomain('mail.cornell.edu')).toBe('cornell.edu');
    expect(schoolOrgDomain('sam@newbrunswick.rutgers.edu')).toBe('rutgers.edu');
    expect(schoolOrgDomain('ox.ac.uk')).toBe('ox.ac.uk');
    expect(schoolOrgDomain('student.unsw.edu.au')).toBe('unsw.edu.au');
    expect(schoolOrgDomain('berkeley.edu')).toBe('berkeley.edu');
  });

  it('reads the host of an email', () => {
    expect(emailHost('Sam@UMich.edu ')).toBe('umich.edu');
    expect(emailHost('nobody')).toBe('');
  });

  it('moves the school email domain with the school unless the student typed it', () => {
    // empty, the old school's own domain, and the one the email implies were all filled in by Orbit
    expect(domainFollowsSchool('', 'sam@umich.edu', 'umich.edu')).toBe(true);
    expect(domainFollowsSchool(undefined, 'sam@gmail.com', undefined)).toBe(true);
    expect(domainFollowsSchool('umich.edu', 'sam@gmail.com', 'umich.edu')).toBe(true);
    expect(domainFollowsSchool('UMich.edu', 'sam@gmail.com', 'umich.edu')).toBe(true);
    expect(domainFollowsSchool('umich.edu', 'sam@umich.edu', undefined)).toBe(true);
    // a domain the student wrote is kept
    expect(domainFollowsSchool('alumni.umich.edu', 'sam@umich.edu', 'umich.edu')).toBe(false);
  });
});
