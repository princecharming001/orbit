/**
 * A campus of a university system is written many ways, and the school list has only some of them. Every way means the
 * same school, in a search and in a person's own line. The rows are the list's own shape; the people are made up.
 */
import { describe, expect, it } from 'vitest';
import { buildFactsIndex } from '../search/companies';
import { buildPersonDoc } from '../search/doc';
import { lintSpec } from '../search/lint';
import type { SearchContext } from '../search/predicates';
import { runSpec } from '../search/run';
import { buildSchoolIndex, knownSchool, type SchoolRow } from '../search/schools';

const row = (name: string, domain: string, aliases: string[] = [], kind: 1 | 2 | 3 = 1): SchoolRow => ({
  name,
  domain,
  aliases,
  kind,
});
const schools = buildSchoolIndex([
  // two names run together in one alias, as the list has it
  row('University of California, San Diego', 'ucsd.edu', ['UCSD UC San Diego', 'UCSD']),
  row('University of California, Santa Barbara', 'ucsb.edu', ['UCSB', 'UCSB  UC Santa Barbara']),
  row('University of California, San Francisco', 'ucsf.edu', ['San Francisco']),
  row('University of California, Los Angeles', 'ucla.edu', ['UCLA']),
  row('University of California, Office of the President', 'ucop.edu', ['UCOP']),
  row('California State University, Long Beach', 'csulb.edu', ['Cal State Long Beach']),
  row('California State University, Fresno', 'fresnostate.edu'),
  row('San Diego State University', 'sdsu.edu', ['SDSU']),
  row('California Polytechnic State University, Pomona', 'cpp.edu'),
  row('Binghamton University', 'binghamton.edu'),
  row('Stony Brook University', 'stonybrook.edu'),
  row('State University of New York College at New Paltz', 'newpaltz.edu'),
  row('CUNY Hunter College', 'hunter.cuny.edu', ['Hunter College']),
  row('The University of Texas at Austin', 'utexas.edu', ['UT Austin', 'UT']),
  row('The University of Texas at Dallas', 'utdallas.edu', ['UT Dallas']),
  row('The University of Texas at San Antonio', 'utsa.edu', ['UTSA']),
  row('The University of Texas System Office', 'utsystem.edu'),
  row('The University of Tennessee, Knoxville', 'utk.edu'),
  row('Pennsylvania State University', 'psu.edu', ['Penn State', 'PSU']),
  row('Pennsylvania State University, Penn State Altoona', 'altoona.psu.edu'),
  row('University of Illinois Urbana-Champaign', 'illinois.edu', ['UIUC']),
  row('University of Illinois Chicago', 'uic.edu', ['UIC']),
  row('Georgia Institute of Technology', 'gatech.edu', ['Georgia Tech']),
  row('University of Michigan - Ann Arbor', 'umich.edu', ['UMich']),
  row('University of Michigan - Dearborn', 'umdearborn.edu'),
  row('University of Massachusetts at Amherst', 'umass.edu', ['UMass Amherst']),
  row('University of Massachusetts Boston', 'umb.edu'),
  row('University of Wisconsin - Madison', 'wisc.edu'),
  row('University of Washington', 'washington.edu', ['UW', 'UW-Seattle']),
  row('Washington State University', 'wsu.edu', ['WSU']),
  row('Washington State Community College', 'wscc.edu', ['Washington State'], 2),
]);

describe('a campus by any of its names', () => {
  it.each([
    [
      'University of California, San Diego',
      [
        'UC San Diego',
        'UCSD',
        'U.C. San Diego',
        'uc san diego',
        'University of California San Diego',
        'University of California - San Diego',
        'University of California at San Diego',
      ],
    ],
    [
      'University of California, Santa Barbara',
      ['UC Santa Barbara', 'UCSB', 'University of California Santa Barbara'],
    ],
    ['University of California, San Francisco', ['UC San Francisco', 'UCSF']],
    ['University of California, Los Angeles', ['UC Los Angeles', 'UCLA']],
    [
      'California State University, Long Beach',
      ['CSU Long Beach', 'CSULB', 'Cal State University, Long Beach'],
    ],
    ['California State University, Fresno', ['Fresno State', 'Cal State Fresno']],
    ['San Diego State University', ['San Diego State', 'SDSU']],
    ['California Polytechnic State University, Pomona', ['Cal Poly Pomona']],
    ['Binghamton University', ['SUNY Binghamton', 'State University of New York at Binghamton']],
    ['Stony Brook University', ['SUNY Stony Brook', 'Stony Brook']],
    ['State University of New York College at New Paltz', ['SUNY New Paltz']],
    ['CUNY Hunter College', ['CUNY Hunter', 'Hunter College']],
    ['The University of Texas at Austin', ['UT Austin', 'University of Texas', 'University of Texas Austin']],
    ['The University of Texas at Dallas', ['UT Dallas', 'UTD', 'University of Texas Dallas']],
    ['The University of Texas at San Antonio', ['UT San Antonio', 'UTSA']],
    ['The University of Tennessee, Knoxville', ['UT Knoxville', 'University of Tennessee']],
    ['Pennsylvania State University', ['Penn State', 'Penn State University', 'Penn State University Park']],
    ['Pennsylvania State University, Penn State Altoona', ['Penn State Altoona', 'PSU Altoona']],
    [
      'University of Illinois Urbana-Champaign',
      ['UIUC', 'University of Illinois', 'University of Illinois at Urbana-Champaign'],
    ],
    ['University of Illinois Chicago', ['University of Illinois at Chicago', 'UI Chicago']],
    ['Georgia Institute of Technology', ['Georgia Tech']],
    [
      'University of Michigan - Ann Arbor',
      ['UMich', 'University of Michigan', 'University of Michigan, Ann Arbor'],
    ],
    ['University of Michigan - Dearborn', ['UM-Dearborn', 'University of Michigan Dearborn']],
    ['University of Massachusetts at Amherst', ['UMass', 'UMass Amherst']],
    ['University of Massachusetts Boston', ['UMass Boston']],
    ['University of Wisconsin - Madison', ['UW-Madison', 'UW Madison', 'University of Wisconsin']],
    ['Washington State University', ['Washington State']],
  ])('%s', (school, forms) => {
    for (const f of [school, ...forms]) expect(`${f}: ${schools.lookup(f)}`).toBe(`${f}: ${school}`);
  });

  it('never a school from a place, a system or an office', () => {
    for (const t of [
      'San Diego',
      'San Francisco',
      'Long Beach',
      'UC',
      'University of California',
      'UT System',
      'Dallas',
    ])
      expect(schools.lookup(t)).toBeUndefined();
  });

  it('a search by one name finds people who wrote another', () => {
    const people = {
      a: 'Biology @ UC San Diego',
      b: 'Biology @ UCSD',
      c: 'Economics at University of California, San Diego',
      d: 'Student at University of California San Diego',
      e: 'History @ UC Santa Barbara',
      f: 'Barista in San Diego',
    };
    const docs = Object.entries(people).map(([id, headline]) =>
      buildPersonDoc({ id, displayName: id, headline, tags: [] }, [], { isSchool: (t) => schools.lookup(t) }),
    );
    const off = { connected: false };
    const ctx: SearchContext = {
      facts: buildFactsIndex([]),
      schools,
      rel: () => undefined,
      channels: { email: off, meeting: off, text: off, linkedin: off },
      mySchools: [],
      now: Date.parse('2026-12-31'),
    };
    for (const name of ['UC San Diego', 'UCSD', 'University of California, San Diego']) {
      const { rows } = runSpec(lintSpec({ ask: name, schools: [{ names: [name] }] }).spec, docs, ctx);
      const found = rows.filter((r) => r.band === 'strong').map((r) => r.id);
      expect(found.sort()).toEqual(['a', 'b', 'c', 'd']);
    }
  });

  it('knows every University of California campus before the list has loaded', () => {
    expect(knownSchool('UC San Diego')).toBe('University of California, San Diego');
    expect(knownSchool('University of California, Santa Cruz')).toBe('University of California, Santa Cruz');
    expect(knownSchool('UC')).toBeUndefined();
  });
});
