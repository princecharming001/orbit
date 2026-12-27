/**
 * The owner's Launch switch for features (plan 44 §9.4), beside the source switches (sources/states.ts). A feature is
 * offered when ORBIT_FEATURES names it (a comma list, read once by each function's entry and passed in) or its row in
 * orbit_private.feature_launch is on (20261211_orbit_roles.sql), read through public.orbit_features_offered() and kept
 * a minute per database handle, so the owner turns a tab on or off with no redeploy, everywhere within a minute.
 * Off by default everywhere, except for the owner, who is shown every feature (`featuresShownTo`) to try it first.
 */
import type { Db } from './db.ts';

export const KNOWN_FEATURES = ['roles', 'comments', 'assistants', 'google_via_composio'] as const;
export type Feature = (typeof KNOWN_FEATURES)[number];

export const isFeature = (s: string): s is Feature => (KNOWN_FEATURES as readonly string[]).includes(s);

/**
 * Features switched off for good: offered to nobody and shown to nobody, the owner included, whatever ORBIT_FEATURES
 * or a launch row says. Their routes answer `not_offered`, their jobs and batch answers do nothing, and their timers
 * are unscheduled, so a retired feature makes no call of any kind. Their tables and code stay.
 *
 * Comments (plan 46): its tab was already put away in the browser (engine/features SHELVED_FEATURES) while its
 * scheduled looks went on searching for posts and writing comments nobody read.
 */
const retired = new Set<Feature>(['comments']);
export const isRetired = (f: Feature): boolean => retired.has(f);
/** Test hook: bring a retired feature back for the tests of how it works (true), or put it away again (false). */
export function reviveForTests(f: Feature, on: boolean): void {
  if (on) retired.delete(f);
  else retired.add(f);
}

/** ORBIT_FEATURES: the known names it lists, in order, once each; unset or empty is none. */
export function featuresFromEnv(raw: string | undefined | null): Feature[] {
  const out: Feature[] = [];
  for (const part of (raw ?? '').split(',')) {
    const f = part.trim().toLowerCase();
    if (isFeature(f) && !out.includes(f)) out.push(f);
  }
  return out;
}

/** How long the launch switches are kept per database handle. */
export const FEATURES_TTL_MS = 60_000;

interface Entry {
  at: number;
  launched: Promise<Feature[]>;
}
const cache = new WeakMap<object, Entry>();

/** The features the owner launched (the switch rows that are on); none when they cannot be read. */
export function launchedFeatures(db: Db, clock: () => number = Date.now): Promise<Feature[]> {
  const hit = cache.get(db);
  if (hit && clock() - hit.at < FEATURES_TTL_MS) return hit.launched;
  const launched = Promise.resolve()
    .then(() => db.sql<{ offered: string[] | null }>`select public.orbit_features_offered() as offered`)
    .then((rows) => KNOWN_FEATURES.filter((f) => (rows[0]?.offered ?? []).includes(f)))
    .catch(() => [] as Feature[]);
  cache.set(db, { at: clock(), launched });
  return launched;
}

/** What is offered right now: the env list, then every launched feature it does not name. */
export async function featuresOffered(
  db: Db,
  envList: readonly string[] = [],
  clock?: () => number,
): Promise<Feature[]> {
  const out = envList.filter(isFeature);
  for (const f of await launchedFeatures(db, clock)) if (!out.includes(f)) out.push(f);
  return out.filter((f) => !isRetired(f));
}

/**
 * What one account is shown (`features` beside the user on /auth/session and /auth/me): what is offered to everyone,
 * and for the owner every known feature besides, so the owner can try one before it is launched. The owner's Launch
 * row reads the public switch itself (GET /admin/features), which this never changes.
 */
export async function featuresShownTo(
  db: Db,
  envList: readonly string[] = [],
  owner = false,
): Promise<Feature[]> {
  const out = await featuresOffered(db, envList);
  if (!owner) return out;
  return [...out, ...KNOWN_FEATURES.filter((f) => !out.includes(f) && !isRetired(f))];
}

export async function featureOffered(
  db: Db,
  feature: Feature,
  envList: readonly string[] = [],
): Promise<boolean> {
  return (await featuresOffered(db, envList)).includes(feature);
}

/** Forget the cached switches (tests, and the owner's route that has just flipped one). */
export function forgetFeatures(db: Db): void {
  cache.delete(db);
}
