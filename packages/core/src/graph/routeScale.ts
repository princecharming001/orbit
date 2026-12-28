/**
 * The scale a route reads on, the same on the Map, in the chat and in the Chrome extension's sidebar: the bands and
 * the limits on the number a route through someone shows.
 */
import type { ReachPath } from '../types';

/** The most a route through someone else reads (out of 100, as a fraction): an introduction is never certain. */
export const ROUTE_SCORE_CAP = 0.9;
/** A route under this chance is left out of the list, unless the student asks for all of them. */
export const ROUTE_FLOOR = 0.15;
/** Out of 100, as it reads: under 25 a route is a long shot, 25 to 49 possible, 50 and up strong. */
export const ROUTE_LONG_SHOT = 0.25;
export const ROUTE_STRONG = 0.5;

/** The band a route through someone reads in, from the number it shows (the scale is on the badge's hover). */
export function routeBand(score: number): ReachPath['band'] {
  return score >= ROUTE_STRONG ? 'strong' : score >= ROUTE_LONG_SHOT ? 'possible' : 'long_shot';
}
