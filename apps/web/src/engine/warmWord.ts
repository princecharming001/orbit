/**
 * What "warm" means on the Map, in one place: someone the student knows at least moderately well (a warm tie or
 * closer). The legend line ("11 people at Stripe, 2 warm"), the chip on the map and the panel's own list of the people
 * the student knows there all count with this, so the number never changes between them (audit F-7). It counts people
 * the student knows. A route through an introducer is not a warm person: the intros list says "could ask", not "warm".
 */
import { MEDIUM_TIE } from '@orbit/core';

export function isWarmTie(strength: number): boolean {
  return strength >= MEDIUM_TIE;
}

/** How many of these people the student knows warmly. */
export function warmCount(people: readonly { strength: number }[]): number {
  let n = 0;
  for (const p of people) if (isWarmTie(p.strength)) n++;
  return n;
}

/** "2 warm", for after a count of people; nothing when nobody is. */
export function warmNote(n: number): string | undefined {
  return n > 0 ? `${n} warm` : undefined;
}
