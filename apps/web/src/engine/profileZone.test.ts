/**
 * The zone a profile gets when it has none (audit F-6): a student in Ithaca whose browser says UTC is Eastern, so no
 * message names UTC and no send is planned for the small hours.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { createLocalUser } from './account';
import { inferredZone, isUnsetZone, zoneForProfile } from './profileZone';
import { updateProfile } from './settings';

describe('inferredZone', () => {
  it('takes the zone of the city the student lives in, before anything else', async () => {
    expect(await inferredZone({ currentCity: 'Austin, TX', school: 'Cornell University' }, 'UTC')).toBe(
      'America/Chicago',
    );
    expect(await inferredZone({ currentCity: 'Ithaca, NY' }, 'America/Los_Angeles')).toBe('America/New_York');
  });

  it('else takes the browser zone when it knows where it is', async () => {
    expect(await inferredZone({ school: 'Cornell University' }, 'America/Chicago')).toBe('America/Chicago');
  });

  it('else takes the place the school is, which is what a browser that reports UTC leaves', async () => {
    expect(await inferredZone({ school: 'Cornell University' }, 'UTC')).toBe('America/New_York');
    expect(await inferredZone({ school: 'Stanford University' }, 'Etc/UTC')).toBe('America/Los_Angeles');
    expect(await inferredZone({ school: 'University of Michigan - Dearborn' }, 'UTC')).toBe(
      'America/New_York',
    );
    expect(await inferredZone({ school: 'Austin College' }, 'UTC')).toBe('America/Chicago');
  });

  it('says nothing when nothing says: no city, no school Orbit knows, a browser with no zone', async () => {
    expect(await inferredZone({}, 'UTC')).toBeUndefined();
    expect(await inferredZone({ school: 'No Such College' }, 'UTC')).toBeUndefined();
    // a school outside the United States has no state to read a zone from
    expect(await inferredZone({ school: 'University of Oxford' }, 'UTC')).toBeUndefined();
  });

  it('keeps zoneForProfile as the Settings page asks it', () => {
    expect(zoneForProfile('Ithaca, NY', 'UTC', 'UTC')).toBe('America/New_York');
    expect(isUnsetZone('UTC')).toBe(true);
  });
});

describe('updateProfile fills a zone that was never set', () => {
  beforeEach(async () => {
    await wipeDatabase();
  });
  const make = (timezone: string) =>
    createLocalUser({ fullName: 'Sam Okafor', email: 'sam@cornell.edu', school: '', timezone });
  const zoneOf = async (id: string) => (await db.users.get(id))?.timezone;

  it('from the school when the About you step saves it, for a browser that reports UTC', async () => {
    const u = await make('UTC');
    await updateProfile(u.id, { school: 'Cornell University', graduationYear: 2029 });
    expect(await zoneOf(u.id)).toBe('America/New_York');
  });

  it('from the city when Settings saves it, and the city wins over the school', async () => {
    const u = await make('UTC');
    await updateProfile(u.id, { school: 'Cornell University', currentCity: 'San Francisco, CA' });
    expect(await zoneOf(u.id)).toBe('America/Los_Angeles');
  });

  it('never moves a zone the student has: one saved, one chosen now, one a browser knew', async () => {
    const chosen = await make('America/Denver');
    await updateProfile(chosen.id, { school: 'Cornell University', currentCity: 'Ithaca, NY' });
    expect(await zoneOf(chosen.id)).toBe('America/Denver');
    const unset = await make('UTC');
    await updateProfile(unset.id, { school: 'Cornell University', timezone: 'America/Chicago' });
    expect(await zoneOf(unset.id)).toBe('America/Chicago');
  });

  it('leaves UTC alone when the profile gives nothing to go on', async () => {
    const u = await make('UTC');
    await updateProfile(u.id, { degree: 'BS' });
    expect(await zoneOf(u.id)).toBe('UTC');
    await updateProfile(u.id, { school: 'Some College Nobody Lists' });
    expect(await zoneOf(u.id)).toBe('UTC');
  });
});
