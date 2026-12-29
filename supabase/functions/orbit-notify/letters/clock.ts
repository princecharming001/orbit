/** The student's own clock. Everything the letters decide is in their days and hours, wherever the server runs. */
const HOUR = 3_600_000;
export const DAY_MS = 24 * HOUR;
/** Monday, 5 January 1970 */
const MONDAY = 4 * DAY_MS;

const kept = new Map<string, Intl.DateTimeFormat>();
function reader(timeZone: string): Intl.DateTimeFormat {
  const had = kept.get(timeZone);
  if (had) return had;
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  });
  kept.set(timeZone, f);
  return f;
}

export interface Clock {
  /** the clock on their wall as if it were UTC, in ms */
  wall(t: number): number;
  /** hours from a Monday at midnight on their wall (when.ts) */
  hours(t: number): number;
  /** their date, YYYY-MM-DD */
  day(t: number): string;
}

export function clockIn(timeZone: string | null | undefined): Clock {
  let f: Intl.DateTimeFormat;
  try {
    f = reader(timeZone || 'America/New_York');
  } catch {
    f = reader('America/New_York');
  }
  // the distance from UTC changes twice a year, so it is read once for each hour asked about
  const off = new Map<number, number>();
  const wall = (t: number) => {
    const h = Math.floor(t / HOUR);
    let d = off.get(h);
    if (d === undefined) {
      const p = Object.fromEntries(f.formatToParts(h * HOUR).map((x) => [x.type, Number(x.value)]));
      d = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!) - h * HOUR;
      off.set(h, d);
    }
    return t + d;
  };
  return {
    wall,
    hours: (t) => (wall(t) - MONDAY) / HOUR,
    day: (t) => new Date(wall(t)).toISOString().slice(0, 10),
  };
}
