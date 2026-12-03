import { db } from './schema';

// Who is signed in in this browser. In a file of its own, apart from db/repo.ts (which carries the closeness and
// connector scoring), because the first screen asks it before anything else and needs none of that.
export const CURRENT_USER_KEY = 'currentUserId';

export async function getCurrentUserId(): Promise<string | undefined> {
  const row = await db.kv.get(CURRENT_USER_KEY);
  return row?.value as string | undefined;
}
export async function setCurrentUserId(id: string): Promise<void> {
  await db.kv.put({ key: CURRENT_USER_KEY, value: id });
}
