/**
 * Schedule send's times: the two quick picks, the words a picked time is said in, and the date and time fields read
 * back into a time. Always the student's own clock (the browser's zone), the way Gmail's Schedule send works.
 */
import { SCHEDULE_MAX_DAYS, SCHEDULE_MIN_LEAD_MS } from '@orbit/core';

/** The question when the student asked to schedule without a time: Orbit never picks one itself. */
export const ASK_SEND_TIME = 'When should they go? Say a day and a time, like Tuesday 9am.';

/**
 * A time named in words ("Tuesday 9am", "tomorrow morning"), read by the chat's own date reader: a day with
 * "morning" and no hour is 8:00 am, a day alone is no time (the student is asked).
 */
export function pickedFromWords(
  when: { at?: Date; dayOnly?: boolean } | undefined,
  text: string,
): Date | undefined {
  if (!when?.at) return undefined;
  if (!when.dayOnly) return when.at;
  if (!/\bmorning\b/i.test(text)) return undefined;
  const d = new Date(when.at);
  d.setHours(MORNING_HOUR, 0, 0, 0);
  return d;
}

/** The hour a "morning" pick goes at. */
export const MORNING_HOUR = 8;

function at(day: Date, hour: number): Date {
  const d = new Date(day);
  d.setHours(hour, 0, 0, 0);
  return d;
}

/** Tomorrow at 8:00 am. */
export function tomorrowMorning(now = new Date()): Date {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  return at(d, MORNING_HOUR);
}

/** The next Monday at 8:00 am (a week on, when today is Monday). */
export function mondayMorning(now = new Date()): Date {
  const d = new Date(now);
  const ahead = (8 - d.getDay()) % 7 || 7;
  d.setDate(d.getDate() + ahead);
  return at(d, MORNING_HOUR);
}

export interface QuickPick {
  key: 'tomorrow' | 'monday';
  label: string;
  at: Date;
}

/** Tomorrow morning, and Monday morning unless tomorrow is Monday. */
export function quickPicks(now = new Date()): QuickPick[] {
  const t = tomorrowMorning(now);
  const m = mondayMorning(now);
  return [
    { key: 'tomorrow', label: 'Tomorrow morning', at: t },
    ...(m.getTime() !== t.getTime() ? [{ key: 'monday' as const, label: 'Monday morning', at: m }] : []),
  ];
}

/** "Tue, Dec 9, 9:00 am" (with the year when it is not this year's). */
export function whenWords(d: Date, now = new Date()): string {
  const day = d.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
  const time = d
    .toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    .replace(/\s?AM$/, ' am')
    .replace(/\s?PM$/, ' pm');
  return `${day}, ${time}`;
}

/** "Sat 8:00 am": a quick pick's time beside its label. */
export function shortWhen(d: Date): string {
  const day = d.toLocaleDateString('en-US', { weekday: 'short' });
  const time = d
    .toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    .replace(/\s?AM$/, ' am')
    .replace(/\s?PM$/, ' pm');
  return `${day} ${time}`;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** A time as the date field's value ("2026-12-09"). */
export function dateValue(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** A time as the time field's value ("09:00"). */
export function timeValue(d: Date): string {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The date and time fields read back as a time on the student's clock, or undefined when either is not a time. */
export function fromFields(date: string, time: string): Date | undefined {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const tm = /^(\d{1,2}):(\d{2})/.exec(time);
  if (!dm || !tm) return undefined;
  const d = new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), Number(tm[1]), Number(tm[2]), 0, 0);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** Why a picked time cannot be used, if it cannot: in the past (or under two minutes away), or too far ahead. */
export function pickProblem(d: Date | undefined, now = new Date()): string | undefined {
  if (!d) return 'Pick a date and a time.';
  if (d.getTime() - now.getTime() < SCHEDULE_MIN_LEAD_MS) return 'Pick a time later than now.';
  if (d.getTime() - now.getTime() > SCHEDULE_MAX_DAYS * 86_400_000)
    return `Pick a time in the next ${SCHEDULE_MAX_DAYS} days.`;
  return undefined;
}
