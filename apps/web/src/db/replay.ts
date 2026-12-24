/**
 * The demo's season is replayed one email at a time (engine/demo.ts), and what is worked out from the whole of it is
 * worked out once, after its last step: how close each person is (as of the last step they were part of), and whether
 * two people are the same one. Both ran after every step, and only the last answer was ever kept.
 */
let later: Map<string, Date> | undefined;

/** Whether a replay is running, so work that is done once after it is left out of its steps. */
export const replaying = (): boolean => !!later;

/** During a replay: this person is scored after it, as of `now`. */
export function scoreLater(personId: string, now: Date): boolean {
  if (!later) return false;
  later.delete(personId); // kept in the order of their last step
  later.set(personId, now);
  return true;
}

/** Runs the replay, and gives back who is still to be scored, and as of when. */
export async function replay(work: () => Promise<void>): Promise<[string, Date][]> {
  const mine = new Map<string, Date>();
  later = mine;
  try {
    await work();
  } finally {
    later = undefined;
  }
  return [...mine];
}
