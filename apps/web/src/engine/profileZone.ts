/**
 * The time zone a profile should have. A zone that was never set reads as UTC (what a browser reports when it was
 * never told where it is), and a message or a send time worked out in UTC is hours off for a student in Ithaca. So an
 * unset zone is filled from what the student told Orbit: the city they live in, else this browser's own zone, else
 * the place their school is. A zone they chose is never moved. Nothing here reads the network or the database.
 */
import { zoneFromPlace } from '@orbit/core';
import { schoolPlaceFor } from '../data/schools';

/** UTC and its look-alikes: what a computer reports when it was never told where it is. */
export const isUnsetZone = (z: string | undefined): boolean => !z || /^(?:utc|gmt|etc\/.*)$/i.test(z);

/**
 * The zone the profile should have, or undefined to leave it: the zone of the city it names when Orbit knows the city
 * ("Ithaca, NY" is Eastern), else the browser's own when the saved one was never set (UTC), else as it is.
 */
export function zoneForProfile(
  city: string | undefined,
  current: string | undefined,
  host: string | undefined,
): string | undefined {
  const known = zoneFromPlace(city);
  if (known) return known === current ? undefined : known;
  if (isUnsetZone(current) && host && !isUnsetZone(host)) return host;
  return undefined;
}

/**
 * The zone for a profile that has none: its city's, else this browser's when it knows where it is, else the place the
 * school is ("Cornell University" is in Ithaca, NY). Undefined when nothing says.
 */
export async function inferredZone(
  profile: { currentCity?: string; school?: string },
  host: string | undefined = Intl.DateTimeFormat().resolvedOptions().timeZone,
): Promise<string | undefined> {
  const byCity = zoneFromPlace(profile.currentCity);
  if (byCity) return byCity;
  if (host && !isUnsetZone(host)) return host;
  const school = profile.school?.trim();
  if (!school) return undefined;
  return zoneFromPlace(await schoolPlaceFor(school).catch(() => undefined));
}
