import { dateFormat } from './memo';

export function newId(prefix = ''): string {
  const rnd =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return prefix ? `${prefix}_${rnd}` : rnd;
}

export async function sha256Hex(text: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // fallback (non-cryptographic) for environments without subtle crypto
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h.toString(16);
}

/** Days already worked out, by zone and quarter hour (every zone's midnight falls on one): lists ask for everyone's. */
const days = new Map<string, string>();
const QUARTER = 15 * 60_000;

export function todayKey(d: Date, tz?: string): string {
  // no zone means the device's, which can change under an open page
  if (!tz) return dayOf(d, tz);
  const key = `${tz}|${Math.floor(d.getTime() / QUARTER)}`;
  let day = days.get(key);
  if (day === undefined) {
    day = dayOf(d, tz);
    if (days.size > 5_000) days.clear();
    days.set(key, day);
  }
  return day;
}

function dayOf(d: Date, tz?: string): string {
  try {
    const parts = dateFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
    return parts; // en-CA gives YYYY-MM-DD
  } catch {
    return d.toISOString().slice(0, 10);
  }
}
