import { zonedInstant } from '@orbit/core/compose/window';
import { HttpError } from './db.ts';
import type { Call } from './tool.ts';

export async function timeZoneOf(c: Call): Promise<string> {
  const [u] = await c.db.sql<{ timezone: string | null }>`
    select timezone from orbit.users where id = ${c.userId}::uuid`;
  return zoneOf(u?.timezone);
}

/** A time zone that can be used, whatever was stored. */
export function zoneOf(stored: string | null | undefined): string {
  const tz = stored || 'America/New_York';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'America/New_York';
  }
}

/** A day ("2027-01-15", at 9 in the morning) or a day and time ("2027-01-15 14:30"), in the student's own time zone. */
export function readTime(s: string, tz: string): Date {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(
    s.trim(),
  );
  // a day that does not exist (February 30) would quietly become another one
  const [y, mo, d] = (m?.[1] ?? '').split('-').map(Number) as [number, number, number];
  const real = !!m && new Date(Date.UTC(y, mo - 1, d)).toISOString().startsWith(m[1]!);
  const at = !real
    ? new Date(Number.NaN)
    : m[4]
      ? new Date(s.trim().replace(' ', 'T'))
      : zonedInstant(m[1]!, Number(m[2] ?? 9), Number(m[3] ?? 0), tz);
  if (Number.isNaN(at.getTime()) || Number(m?.[2] ?? 0) > 23 || Number(m?.[3] ?? 0) > 59)
    throw new HttpError(400, 'bad_request', 'Give a real day, as 2027-01-15 or 2027-01-15 14:30.');
  return at;
}
