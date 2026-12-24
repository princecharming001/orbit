/**
 * Time zones in words a student would say (audit PL-19). A message never says "UTC" or "(EDT)": it says "Eastern" when
 * the other person may be somewhere else, and nothing when they share a zone with the student (or the student's own
 * zone is not known well enough to name). `zoneFromPlace` reads a zone off a place a person lists ("Ithaca, NY").
 */
import { zoneForCity } from '../email/when';
import { dateFormat } from '../util/memo';

function valid(tz: string | undefined): tz is string {
  if (!tz) return false;
  try {
    dateFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Day, hour and minute on the wall clock in `tz`. */
function wall(at: Date, tz: string): string {
  return dateFormat('en-US', {
    timeZone: tz,
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
}

/** Utc and its look-alikes: a zone nobody writes a message in. */
const NOT_A_PLACE = /^(?:utc|gmt|etc\/.*|z|zulu|universal)$/i;

const US_WORDS = /^(Eastern|Central|Mountain|Pacific|Alaska|Hawaii)/;

/**
 * The zone as it is said at `at`: "Eastern", "Central", "Mountain", "Pacific", "Alaska", "Hawaii" for North America
 * (summer or winter time alike), the city elsewhere ("Paris time", "Kolkata time": an abbreviation such as IST means
 * three different places). Undefined for UTC, GMT and a zone that is not one.
 */
export function zoneWords(tz: string | undefined, at: Date): string | undefined {
  if (!valid(tz) || NOT_A_PLACE.test(tz)) return undefined;
  const name = () =>
    dateFormat('en-US', { timeZone: tz, timeZoneName: 'long' })
      .formatToParts(at)
      .find((p) => p.type === 'timeZoneName')?.value ?? '';
  if (tz.startsWith('America/') || tz === 'Pacific/Honolulu' || tz.startsWith('US/')) {
    const long = name();
    const m = US_WORDS.exec(long.replace(/^Hawaii-Aleutian/, 'Hawaii'));
    if (m && !/European|Africa|Australia/.test(long)) return m[1];
  }
  const city = tz.split('/').at(-1)?.replace(/_/g, ' ');
  return city ? `${city} time` : undefined;
}

/** Whether two zones read the same on the wall: both known, and said the same way (Eastern is Eastern in July and January). */
export function sameZone(a: string | undefined, b: string | undefined, at: Date): boolean {
  if (!valid(a) || !valid(b)) return false;
  if (a === b) return true;
  const wa = zoneWords(a, at);
  const wb = zoneWords(b, at);
  if (!wa || wa !== wb) return false;
  // the same name on the same wall clock
  return wall(at, a) === wall(at, b);
}

/**
 * The zone to say beside a time written in the student's zone, or undefined to say none: none when the student's own
 * zone has no plain name (UTC, or not set), none when the other person is known to share it, otherwise the student's
 * zone in plain words, since the other person may be somewhere else.
 */
export function zoneNote(studentTz: string | undefined, at: Date, contactTz?: string): string | undefined {
  const mine = zoneWords(studentTz, at);
  if (!mine) return undefined;
  if (contactTz && sameZone(studentTz, contactTz, at)) return undefined;
  return mine;
}

/** "Tuesday, Oct 27 at 2pm" with the zone beside it when one is to be said ("... at 2pm Eastern"). */
export function withZone(text: string, studentTz: string | undefined, at: Date, contactTz?: string): string {
  const note = zoneNote(studentTz, at, contactTz);
  return note ? `${text} ${note}` : text;
}

const STATES: [abbr: string, name: string, zone: string][] = [
  ['CT', 'connecticut', 'America/New_York'],
  ['DE', 'delaware', 'America/New_York'],
  ['DC', 'district of columbia', 'America/New_York'],
  ['FL', 'florida', 'America/New_York'],
  ['GA', 'georgia', 'America/New_York'],
  ['IN', 'indiana', 'America/New_York'],
  ['KY', 'kentucky', 'America/New_York'],
  ['ME', 'maine', 'America/New_York'],
  ['MD', 'maryland', 'America/New_York'],
  ['MA', 'massachusetts', 'America/New_York'],
  ['MI', 'michigan', 'America/New_York'],
  ['NH', 'new hampshire', 'America/New_York'],
  ['NJ', 'new jersey', 'America/New_York'],
  ['NY', 'new york', 'America/New_York'],
  ['NC', 'north carolina', 'America/New_York'],
  ['OH', 'ohio', 'America/New_York'],
  ['PA', 'pennsylvania', 'America/New_York'],
  ['RI', 'rhode island', 'America/New_York'],
  ['SC', 'south carolina', 'America/New_York'],
  ['VT', 'vermont', 'America/New_York'],
  ['VA', 'virginia', 'America/New_York'],
  ['WV', 'west virginia', 'America/New_York'],
  ['AL', 'alabama', 'America/Chicago'],
  ['AR', 'arkansas', 'America/Chicago'],
  ['IL', 'illinois', 'America/Chicago'],
  ['IA', 'iowa', 'America/Chicago'],
  ['KS', 'kansas', 'America/Chicago'],
  ['LA', 'louisiana', 'America/Chicago'],
  ['MN', 'minnesota', 'America/Chicago'],
  ['MS', 'mississippi', 'America/Chicago'],
  ['MO', 'missouri', 'America/Chicago'],
  ['NE', 'nebraska', 'America/Chicago'],
  ['ND', 'north dakota', 'America/Chicago'],
  ['OK', 'oklahoma', 'America/Chicago'],
  ['SD', 'south dakota', 'America/Chicago'],
  ['TN', 'tennessee', 'America/Chicago'],
  ['TX', 'texas', 'America/Chicago'],
  ['WI', 'wisconsin', 'America/Chicago'],
  ['CO', 'colorado', 'America/Denver'],
  ['ID', 'idaho', 'America/Denver'],
  ['MT', 'montana', 'America/Denver'],
  ['NM', 'new mexico', 'America/Denver'],
  ['UT', 'utah', 'America/Denver'],
  ['WY', 'wyoming', 'America/Denver'],
  ['AZ', 'arizona', 'America/Phoenix'],
  ['CA', 'california', 'America/Los_Angeles'],
  ['NV', 'nevada', 'America/Los_Angeles'],
  ['OR', 'oregon', 'America/Los_Angeles'],
  ['WA', 'washington', 'America/Los_Angeles'],
  ['AK', 'alaska', 'America/Anchorage'],
  ['HI', 'hawaii', 'Pacific/Honolulu'],
];
const BY_ABBR = new Map(STATES.map(([a, , z]) => [a, z]));
const BY_NAME = new Map(STATES.map(([, n, z]) => [n, z]));

/**
 * The zone of a place as a person lists it: "Ithaca, NY", "Austin, Texas, United States", "Greater Boston", "San
 * Francisco Bay Area". A US state (abbreviation or name) after a comma decides it, else a city Orbit knows. A state
 * that spans two zones is read as its larger part. Undefined when the place says nothing Orbit can place.
 */
export function zoneFromPlace(place: string | undefined): string | undefined {
  const text = place?.trim();
  if (!text) return undefined;
  const parts = text
    .split(',')
    .map((p) => p.replace(/\./g, '').trim())
    .filter(Boolean);
  const tail = parts.filter((p) => !/^(?:united states|usa|us|u s a|u s)$/i.test(p));
  const state = tail.length > 1 ? tail.at(-1)! : undefined;
  if (state) {
    const z = BY_ABBR.get(state.toUpperCase()) ?? BY_NAME.get(state.toLowerCase());
    if (z) return z;
  }
  return zoneForCity(text);
}
