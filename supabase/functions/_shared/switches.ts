/**
 * Per-provider kill switches (plan 34 A5): orbit_private.provider_switches, read through public.orbit_providers_off()
 * (service role only) and kept 5 minutes per database handle, so flipping a row stops a provider within 5 minutes and
 * with no deploy. A provider with no row is on; when the switches cannot be read at all, everything stays on.
 * Names: anthropic, hunter, apollo, exa, unipile_reads, village, web_search, enrow, icypeas, reoon.
 *
 * The owner's stop buttons for what Orbit does to the outside world live in the same table and are read through the
 * same function (20261217_orbit_action_switches.sql): `sends`, `auto_sends`, `warmups`, `signups`. They are read
 * every ACTION_TTL_MS, so one flipped on the owner's Launch screen holds everywhere within half a minute. All are on
 * until the owner turns one off; when they cannot be read, everything stays on.
 */
import type { Db } from './db.ts';

export type SwitchedProvider =
  | 'anthropic'
  | 'hunter'
  | 'apollo'
  | 'exa'
  | 'unipile_reads'
  | 'village'
  | 'web_search'
  /** the email finders and verifier behind Hunter (plan 35 E6) */
  | 'enrow'
  | 'icypeas'
  | 'reoon';

export const SWITCH_TTL_MS = 5 * 60_000;

interface Entry {
  at: number;
  off: Promise<Set<string>>;
}
const cache = new WeakMap<object, Entry>();

/** The providers switched off, cached SWITCH_TTL_MS per database handle. */
export function providersOff(db: Db, clock: () => number = Date.now): Promise<Set<string>> {
  const hit = cache.get(db);
  if (hit && clock() - hit.at < SWITCH_TTL_MS) return hit.off;
  const off = db.sql<{ off: string[] | null }>`select public.orbit_providers_off() as off`
    .then((rows) => new Set(rows[0]?.off ?? []))
    .catch(() => new Set<string>());
  cache.set(db, { at: clock(), off });
  return off;
}

/** A gate for one provider: resolves false while its switch is off. */
export function switchGate(
  db: Db | undefined,
  provider: SwitchedProvider,
  clock?: () => number,
): (() => Promise<boolean>) | undefined {
  if (!db) return undefined;
  return async () => !(await providersOff(db, clock)).has(provider);
}

/** Forget the cached switches (tests, and a route that has just flipped one). */
export function forgetSwitches(db: Db): void {
  cache.delete(db);
  actionCache.delete(db);
}

// ---- the owner's stop buttons for outbound actions -----------------------------------------------------------------

/**
 * `sends`: any message Orbit sends (email, LinkedIn, Instagram, X), by tap or on its own. `auto_sends`: what Orbit
 * sends on its own (autopilot first messages, automatic replies, the trust ladder's kinds). `warmups`: the automated
 * LinkedIn warm-up steps. `signups`: new accounts.
 */
export const ACTION_SWITCHES = ['sends', 'auto_sends', 'warmups', 'signups'] as const;
export type ActionSwitch = (typeof ACTION_SWITCHES)[number];
export const isActionSwitch = (s: string): s is ActionSwitch =>
  (ACTION_SWITCHES as readonly string[]).includes(s);

/** How long the stop buttons are kept per database handle: off holds everywhere within this long. */
export const ACTION_TTL_MS = 30_000;

const actionCache = new WeakMap<object, Entry>();

/** The switches that are off, read at most every ACTION_TTL_MS per database handle (none when unreadable). */
export function actionsOff(db: Db, clock: () => number = Date.now): Promise<Set<string>> {
  const hit = actionCache.get(db);
  if (hit && clock() - hit.at < ACTION_TTL_MS) return hit.off;
  const off = Promise.resolve()
    .then(() => db.sql<{ off: string[] | null }>`select public.orbit_providers_off() as off`)
    .then((rows) => new Set(rows[0]?.off ?? []))
    .catch(() => new Set<string>());
  actionCache.set(db, { at: clock(), off });
  return off;
}

/** Whether one outbound action is on. */
export async function actionOn(db: Db, action: ActionSwitch, clock?: () => number): Promise<boolean> {
  return !(await actionsOff(db, clock)).has(action);
}

/** The draft's `error` while the owner's `sends` switch holds it: approved, queued, and sent when it is on again. */
export const SENDS_PAUSED = 'sends_paused';
/** As above for what Orbit approved itself, held by `auto_sends`. */
export const AUTO_SENDS_PAUSED = 'auto_sends_paused';
/**
 * A LinkedIn, Instagram or X message stopped by `sends`: those go only on a fresh tap, never later on Orbit's own,
 * so it goes back to a draft for the student to send again.
 */
export const SENDS_PAUSED_TAP = 'sends_paused_tap';
/** What the student reads for a held send. */
export const SENDS_PAUSED_TEXT =
  'Sending is paused by Orbit for a moment. Your message is kept and will go out.';
export const SENDS_PAUSED_TAP_TEXT =
  'Sending is paused by Orbit for a moment. Your message is kept. Send it again in a little while.';
/** What the student reads when Connect in a people search is stopped by `sends`: the person is saved all the same. */
export const SENDS_PAUSED_CONNECT_TEXT =
  'Sending is paused by Orbit for a moment, so no request was sent. Saved to People instead.';
/** What someone without an account reads while `signups` is off. */
export const SIGNUPS_CLOSED_TEXT = 'Orbit is not taking new sign-ups right now.';
/** A send held by a switch is looked at again this often, and at once when the owner turns the switch back on. */
export const SWITCH_RECHECK_SEC = 5 * 60;
