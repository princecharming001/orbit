import { inWalkFrame } from '../walkFrame';
import { llmFeatures, ownKey, readPrefs, writePrefs } from './prefs';

/**
 * Orbit's shared Claude access: a small server function (see supabase/functions/orbit-claude) that holds an
 * Anthropic key and forwards the chat's requests, with per-visitor limits. Visitors with their own key never use it.
 * The URL is set at build time; without it the chat falls back to commands as before. It is off in automated
 * browsers, so end-to-end runs never spend from it.
 */

let override: string | null | undefined;

/** Test hook: a proxy URL to use, null for none, or undefined to restore the build-time setting. */
export function setSharedClaudeUrlForTests(url: string | null | undefined): void {
  override = url;
}

export function sharedClaudeUrl(): string | undefined {
  if (override !== undefined) return override ?? undefined;
  if (inWalkFrame) return undefined;
  if (typeof navigator !== 'undefined' && navigator.webdriver) return undefined;
  const url = (import.meta.env.VITE_ORBIT_CLAUDE_PROXY as string | undefined)?.trim();
  return url ? url.replace(/\/+$/, '') : undefined;
}

/** The active pause, or undefined once it has passed. */
export function sharedClaudePause(
  now = new Date(),
): { until: string; reason: string; scope?: 'month' } | undefined {
  const stored = readPrefs().sharedClaudePause;
  // a day's allowance ends at the next UTC midnight (a pause kept from the old one-time allowance included); the
  // monthly allowance runs to the date the server named
  const p =
    stored?.reason === 'budget' &&
    stored.scope !== 'month' &&
    Date.parse(stored.until) > nextUtcMidnight(now).getTime()
      ? { ...stored, until: nextUtcMidnight(now).toISOString() }
      : stored;
  return p && new Date(p.until).getTime() > now.getTime() ? p : undefined;
}

/** The chat may use the shared access: no own key that works, configured, chat on, and not paused. */
export function sharedClaudeAvailable(now = new Date()): boolean {
  const p = readPrefs();
  return !ownKey(p) && !!sharedClaudeUrl() && llmFeatures(p).chat && !sharedClaudePause(now);
}

/**
 * Pause the shared access after it refused: until the next UTC midnight for a daily limit, an hour when the server
 * is not set up, and until the next UTC day once this student has used the day's allowance ($3 a day).
 */
function nextUtcMidnight(now: Date): Date {
  const d = new Date(now);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + 1);
  return d;
}

export function pauseSharedClaude(
  reason: 'day' | 'global' | 'unconfigured' | 'budget',
  now = new Date(),
  month?: { until: string },
): void {
  // the month's allowance: until the date the server named (the first of next month), never more than 32 days
  const back = month ? Date.parse(month.until) : Number.NaN;
  if (reason === 'budget' && Number.isFinite(back) && back > now.getTime()) {
    const until = new Date(Math.min(back, now.getTime() + 32 * 86_400_000));
    writePrefs({ sharedClaudePause: { until: until.toISOString(), reason, scope: 'month' } });
    return;
  }
  const until = new Date(now);
  if (reason === 'unconfigured') until.setTime(now.getTime() + 60 * 60_000);
  else {
    until.setUTCHours(0, 0, 0, 0);
    until.setUTCDate(until.getUTCDate() + 1);
  }
  writePrefs({ sharedClaudePause: { until: until.toISOString(), reason } });
}

/** "December 1": the day a monthly pause ends, for what the chat says. */
export function pauseEndsOn(until: string): string {
  return new Date(until).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
}

/** What the student has used of Orbit's included AI, as its server counts it (dollars of AI at Anthropic's prices). */
export interface SharedUsage {
  day: { spentUsd: number; capUsd: number; resetsAt: string };
  /** only for a signed-in student with a monthly allowance */
  month: { spentUsd: number; capUsd: number; resetsAt: string } | null;
}

/**
 * Today's and this month's use of Orbit's included AI, from its server (GET .../usage). Undefined when there is no
 * included AI in this copy or the server cannot say (an older server without the route, offline).
 */
export async function fetchSharedUsage(
  token: string | undefined,
  signal?: AbortSignal,
): Promise<SharedUsage | undefined> {
  const base = sharedClaudeUrl();
  if (!base) return undefined;
  try {
    const r = await fetch(`${base}/usage`, {
      headers: { 'x-orbit-client': sharedClientId(), ...(token ? { 'x-orbit-session': token } : {}) },
      ...(signal ? { signal } : {}),
    });
    if (!r.ok) return undefined;
    const j = (await r.json()) as Partial<SharedUsage>;
    const ok = (v: unknown): v is SharedUsage['day'] =>
      !!v &&
      typeof (v as SharedUsage['day']).spentUsd === 'number' &&
      typeof (v as SharedUsage['day']).capUsd === 'number' &&
      (v as SharedUsage['day']).capUsd > 0;
    if (!ok(j.day)) return undefined;
    return { day: j.day, month: ok(j.month) ? j.month : null };
  } catch {
    return undefined;
  }
}

const CLIENT_KEY = 'orbit.sharedClient';

/**
 * This browser's id for Orbit's shared access: random, made once and kept in localStorage, so the server can hold
 * each student to their own allowance instead of sharing one with everyone behind the same campus network.
 */
export function sharedClientId(): string {
  try {
    const kept = localStorage.getItem(CLIENT_KEY);
    if (kept && /^[A-Za-z0-9_-]{16,64}$/.test(kept)) return kept;
    const bytes = crypto.getRandomValues(new Uint8Array(18));
    const id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(CLIENT_KEY, id);
    return id;
  } catch {
    return 'no-storage-available-0';
  }
}
