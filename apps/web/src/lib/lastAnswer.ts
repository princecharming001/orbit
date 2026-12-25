/**
 * The last answer a page got from the server, kept so the page opens with it at once and is brought up to date behind.
 * In memory for this visit, and in this browser's database (`kv`) for the next one; clearing Orbit's data here clears
 * it too. What is kept is only ever shown, never acted on: the fresh answer always follows.
 */
import { db } from '../db/schema';

const memory = new Map<string, unknown>();
const rowKey = (key: string) => `last:${key}`;

/** What the page showed last, if it was open earlier in this visit. */
export function lastAnswer<T>(key: string): T | undefined {
  return memory.get(key) as T | undefined;
}

/** The same, from the visit before when this one has none yet. Never an error. */
export async function readLastAnswer<T>(key: string): Promise<T | undefined> {
  if (memory.has(key)) return lastAnswer<T>(key);
  const row = await db.kv.get(rowKey(key)).catch(() => undefined);
  // an answer that came from the server meanwhile stands
  if (row && !memory.has(key)) memory.set(key, row.value);
  return lastAnswer<T>(key);
}

/** Keep an answer. A browser with no room left keeps it for this visit only. */
export function keepAnswer<T>(key: string, value: T): void {
  memory.set(key, value);
  void db.kv.put({ key: rowKey(key), value }).catch(() => undefined);
}

/**
 * Keep an answer for this visit only: never written to the browser's database. For what belongs to someone else and
 * can be taken back (the people a friend shares, the members of a group), so it is gone with the tab.
 */
export function keepForVisit<T>(key: string, value: T): void {
  memory.set(key, value);
}

/** Drop an answer kept for this visit: the server said it is no longer there to see. */
export function forgetForVisit(key: string): void {
  memory.delete(key);
}

/** Test hook. */
export function resetLastAnswersForTests(): void {
  memory.clear();
}
