import type { RoleProfile } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { spellPlace, whereFromGoals, withWhere } from './rolesWhere';

const read = (places: string[] = [], remote = false): RoleProfile => ({
  level: 'student',
  courses: [],
  experience: [],
  projects: [],
  skills: [],
  kinds: [],
  wants: { levels: ['intern'], places, notPlaces: [], remote },
  eligibility: {},
  sources: ['linkedin'],
  fullTimeMonths: 0,
});

describe('Roles: Where starts from the goals and the city (audit F-14)', () => {
  it('spells a goal place the way the Where field does', () => {
    expect(spellPlace('New York')).toBe('New York, NY');
    expect(spellPlace('san francisco')).toBe('San Francisco, CA');
    expect(spellPlace('Ann Arbor, MI')).toBe('Ann Arbor, MI');
    expect(spellPlace('Fargo')).toBe('Fargo');
  });

  it('takes the places in the goals, and Remote turns remote on instead of being a place', () => {
    expect(
      whereFromGoals(
        { targetLocations: ['New York', 'San Francisco', 'Remote'] },
        { currentCity: 'Ithaca, NY' },
      ),
    ).toEqual({ places: ['New York, NY', 'San Francisco, CA'], remote: true, from: 'goals' });
    // a place named twice is one chip
    expect(whereFromGoals({ targetLocations: ['New York', 'New York, NY'] }, {}).places).toEqual([
      'New York, NY',
    ]);
  });

  it('only Remote in the goals is remote and no place, not the city', () => {
    expect(whereFromGoals({ targetLocations: ['Remote'] }, { currentCity: 'Ithaca, NY' })).toEqual({
      places: [],
      remote: true,
      from: 'goals',
    });
  });

  it('no places in the goals: the city, and remote too so the first search finds roles', () => {
    expect(whereFromGoals({ targetLocations: [] }, { currentCity: 'Ithaca, NY' })).toEqual({
      places: ['Ithaca, NY'],
      remote: true,
      from: 'city',
    });
    expect(whereFromGoals(undefined, { homeCity: 'Chicago' }).places).toEqual(['Chicago, IL']);
    expect(whereFromGoals(undefined, {})).toEqual({ places: [], remote: false, from: 'none' });
  });

  it('fills a profile that came back with no places, and leaves one with places of its own', () => {
    const goals = { targetLocations: ['New York', 'Remote'] };
    const filled = withWhere(read(), goals, {});
    expect(filled.wants.places).toEqual(['New York, NY']);
    expect(filled.wants.remote).toBe(true);
    const own = read(['Austin, TX']);
    expect(withWhere(own, goals, {})).toBe(own);
    // nothing to go on: the profile is as it was
    const bare = read();
    expect(withWhere(bare, undefined, {})).toBe(bare);
  });
});
