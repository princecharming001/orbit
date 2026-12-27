/**
 * The connector's off switches (orbit_private.connect_switches), read at most every 15 seconds: everything, sending,
 * reading email, LinkedIn, one tool, one app or one student. When the table cannot be read, the last answer stands.
 */
import type { Db } from '../db.ts';

const TTL_MS = 15_000;
const cache = new WeakMap<object, { at: number; off: Set<string> }>();

export async function connectOff(db: Db, clock: () => number = Date.now): Promise<ReadonlySet<string>> {
  const hit = cache.get(db);
  if (hit && clock() - hit.at < TTL_MS) return hit.off;
  try {
    const rows = await db.sql<{ name: string }>`
      select name from orbit_private.connect_switches where not enabled`;
    const off = new Set(rows.map((r) => r.name));
    cache.set(db, { at: clock(), off });
    return off;
  } catch {
    return hit?.off ?? new Set();
  }
}

export function forgetConnectSwitches(db: Db): void {
  cache.delete(db);
}

/** What the student's assistant is told when something is switched off; undefined when it may go on. */
export function switchedOff(
  off: ReadonlySet<string>,
  what: { userId: string; clientId?: string; tool?: string; needs?: readonly string[] },
): string | undefined {
  if (off.has('all') || off.has(`user:${what.userId}`) || (what.clientId && off.has(`app:${what.clientId}`)))
    return 'Orbit is not available here right now. The Orbit site still works.';
  if (what.tool && off.has(`tool:${what.tool}`))
    return 'This part of Orbit is switched off for the moment. The Orbit site still works.';
  for (const n of what.needs ?? []) {
    if (!off.has(n)) continue;
    if (n === 'sending') return 'Sending from here is paused for the moment. Drafts are kept in Orbit.';
    if (n === 'reading_email') return 'Reading email from here is paused for the moment.';
    if (n === 'linkedin') return 'LinkedIn from here is paused for the moment.';
  }
  return undefined;
}
