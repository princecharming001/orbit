/**
 * What a route card needs to know of a route and of the student's tie to its first person. Pure, with no database, so
 * the Map's cards and the Chrome extension's sidebar read a route the same way (engine/graph finds the routes, and
 * hands these on).
 */
import type { Person, ReachPath } from '@orbit/core';
import { MEDIUM_TIE } from '@orbit/core';

/** Lowest weight for a LinkedIn connection with no other history: accepted, so not a stranger, but no more. */
export const LINKEDIN_ONLY_WEIGHT = 0.12;

export function userTieWeight(p: Person): number {
  return Math.max(p.strength > 0.02 ? p.strength : 0, p.linkedinConnectedOn ? LINKEDIN_ONLY_WEIGHT : 0);
}

/** A route as the Reach panels read it, with what the v2 ranking (plan 16 §4.2) says about it. */
export interface WarmReachPath extends ReachPath {
  /** core's plain reason, e.g. "Through Mia, a faint tie (12): Mia is connected to Kenji on LinkedIn." */
  reason?: string;
  /** kept only because its first hop is a LinkedIn mutual of the target: a weaker route, but a real connection */
  weak?: boolean;
  /** where the last hop's evidence came from, when it is from outside Orbit's own records */
  via?: 'linkedin_mutual' | 'village_path' | 'friend_path';
  /** a route through a friend on Orbit (plan 29 §A5): who the friend is */
  friend?: { userId: string; name: string };
  /**
   * After a direct tie the student writes to first: the routes through others are "Other ways in". `first` opens
   * the group (the panel puts its heading above it), `more` follows.
   */
  other?: 'first' | 'more';
}

/** True when a route is the student writing straight to someone they barely know: a cold note. */
export function isColdDirect(p: ReachPath): boolean {
  return p.hops.length === 1 && p.hops[0]!.weight < MEDIUM_TIE;
}
