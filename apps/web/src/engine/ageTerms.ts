/**
 * "I am 18 or older and agree to the Terms and Privacy Policy": Orbit is not for anyone under 18 (the privacy policy
 * says so), so setup asks, once, on the first step a student sees, and does not go on without it.
 *
 * The time they confirmed is kept on their settings in this browser (`adultConfirmedAt`). The account on Orbit's
 * server has no field for it yet, so it is not sent anywhere. A student who ticks the box and then signs in with
 * Google becomes a different profile in this browser (the account's): the confirmation they just gave follows them
 * through that hop, for an hour, and is not asked for a second time.
 */
import type { UserSettings } from '@orbit/core';
import { db } from '../db/schema';

export const AGE_TERMS_TEXT = 'I am 18 or older and agree to the Terms and Privacy Policy';

type WithAge = UserSettings & { adultConfirmedAt?: string };

const HOP_KEY = 'orbit:adult-confirmed';
const HOP_MS = 60 * 60_000;

function hop(now: Date): string | undefined {
  try {
    const at = localStorage.getItem(HOP_KEY);
    if (!at) return undefined;
    const age = now.getTime() - Date.parse(at);
    if (!(age >= 0 && age < HOP_MS)) {
      localStorage.removeItem(HOP_KEY);
      return undefined;
    }
    return at;
  } catch {
    return undefined;
  }
}

/**
 * When this student confirmed, or undefined if they have not, counting a confirmation carried through Google sign-in.
 * It only reads, so a live query can call it (a write inside one throws); `adultConfirmedAt` keeps what was carried.
 */
export async function adultConfirmation(userId: string, now = new Date()): Promise<string | undefined> {
  const settings = (await db.settings.get(userId)) as WithAge | undefined;
  if (settings?.adultConfirmedAt) return settings.adultConfirmedAt;
  return settings ? hop(now) : undefined;
}

/**
 * When this student confirmed, or undefined if they have not. A confirmation carried through Google sign-in is
 * written to this profile's settings here, and the carry ends. It writes, so never call it inside a live query.
 */
export async function adultConfirmedAt(userId: string, now = new Date()): Promise<string | undefined> {
  const settings = (await db.settings.get(userId)) as WithAge | undefined;
  if (settings?.adultConfirmedAt) return settings.adultConfirmedAt;
  // ticked a moment ago, before signing in with Google made them this profile
  const carried = hop(now);
  if (!carried || !settings) return undefined;
  await db.settings.update(userId, { adultConfirmedAt: carried } as Partial<UserSettings>);
  try {
    localStorage.removeItem(HOP_KEY);
  } catch {
    // nothing to clear
  }
  return carried;
}

/**
 * Record that the student ticked the box. Safe to call again: the first time stands. `carry` is for the moment
 * before Google sign-in, which gives them another profile in this browser: the confirmation goes with them.
 */
export async function confirmAdult(
  userId: string,
  opts: { carry?: boolean; now?: Date } = {},
): Promise<string> {
  const settings = (await db.settings.get(userId)) as WithAge | undefined;
  const at = settings?.adultConfirmedAt ?? (opts.now ?? new Date()).toISOString();
  if (settings && !settings.adultConfirmedAt)
    await db.settings.update(userId, { adultConfirmedAt: at } as Partial<UserSettings>);
  if (opts.carry)
    try {
      localStorage.setItem(HOP_KEY, at);
    } catch {
      // storage blocked: they are asked once more after signing in
    }
  return at;
}
