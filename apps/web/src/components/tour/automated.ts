/**
 * Whether the first-run tour (and the checklist) stay out of the way: in a browser driven by tests and under the unit
 * tests, they appear only when the test asks (`globalThis.__ORBIT_TOUR__ = 'on'`), so they cover and change nothing
 * else. The same rule the other first-run prompts follow.
 */
export function heldBack(): boolean {
  const g = globalThis as { __ORBIT_TOUR__?: unknown };
  return g.__ORBIT_TOUR__ !== 'on' && automated();
}
const automated = (): boolean =>
  (typeof navigator !== 'undefined' && !!navigator.webdriver) || import.meta.env.MODE === 'test';

/** Orbi does not start its questions by itself on the live site until this is true: they are being redone. */
const GOALS_LIVE = false;

/** The same for the questions Orbi asks once: a test that wants them asks (`globalThis.__ORBIT_GOALS__ = 'on'`). */
export const goalsHeldBack = (): boolean =>
  (globalThis as { __ORBIT_GOALS__?: unknown }).__ORBIT_GOALS__ !== 'on' &&
  (automated() || !(GOALS_LIVE || import.meta.env.DEV));
