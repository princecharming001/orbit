import type { User } from '@orbit/core';
import { db } from '../db/schema';

// in a file of its own, apart from the rest of engine/account.ts, so the landing page can list them without the engine
/**
 * The Orbit profiles saved in this browser, for Log in: everyone who got as far as giving a name, newest first. The
 * demo is not one (the landing page has its own button for it).
 */
export async function savedProfiles(demoUserId: string): Promise<User[]> {
  const users = await db.users.toArray();
  return users
    .filter((u) => u.id !== demoUserId && !!(u.fullName.trim() || u.email.trim()))
    .sort((a, b) =>
      (b.onboardingCompletedAt ?? b.createdAt).localeCompare(a.onboardingCompletedAt ?? a.createdAt),
    );
}
