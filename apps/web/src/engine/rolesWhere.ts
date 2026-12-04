/**
 * Where Roles starts looking (audit F-14). The profile Orbit reads comes back with no places, so "Places you would work"
 * said Anywhere and "Remote roles too" was off while the student's goals already held New York, San Francisco and
 * Remote: the same question twice with two answers. The places in their goals are the first answer; with none there,
 * the city they are in, and remote too, so the first search is not left with one small town. The student can change
 * every chip; a profile that came back with places of its own is left alone.
 */
import type { RecruitingGoals, RoleProfile, User } from '@orbit/core';
import { CITY_OPTIONS } from '../data/options';

const isRemote = (place: string) => /^remote\b/i.test(place.trim());

/** A place as the Where field spells it ("New York" is "New York, NY"); one it has no spelling for stays as typed. */
export function spellPlace(place: string): string {
  const text = place.trim().replace(/\s+/g, ' ');
  const lower = text.toLowerCase();
  return (
    CITY_OPTIONS.find((o) => o.toLowerCase() === lower) ??
    CITY_OPTIONS.find((o) => o.split(',')[0]!.toLowerCase() === lower) ??
    text
  );
}

/** The places and remote the student's goals and city say, each place once. */
export function whereFromGoals(
  goals: Pick<RecruitingGoals, 'targetLocations'> | undefined,
  user: Pick<User, 'currentCity' | 'homeCity'>,
): { places: string[]; remote: boolean; from: 'goals' | 'city' | 'none' } {
  const said = (goals?.targetLocations ?? []).map((l) => l.trim()).filter(Boolean);
  const named = said.filter((l) => !isRemote(l));
  const remote = said.some(isRemote);
  const city = (user.currentCity || user.homeCity || '').trim();
  const list = named.length ? named : remote || !city ? [] : [city];
  const places = [...new Map(list.map((l) => [spellPlace(l).toLowerCase(), spellPlace(l)])).values()];
  if (named.length || remote) return { places, remote, from: 'goals' };
  // no places in the goals: their city, and remote, so the first search finds roles
  return places.length ? { places, remote: true, from: 'city' } : { places, remote: false, from: 'none' };
}

/** The profile just read, with Where filled in from the goals and city when the read came back with no places. */
export function withWhere(
  profile: RoleProfile,
  goals: Pick<RecruitingGoals, 'targetLocations'> | undefined,
  user: Pick<User, 'currentCity' | 'homeCity'>,
): RoleProfile {
  if (profile.wants.places.length) return profile;
  const where = whereFromGoals(goals, user);
  if (where.from === 'none') return profile;
  return {
    ...profile,
    wants: { ...profile.wants, places: where.places, remote: profile.wants.remote || where.remote },
  };
}
