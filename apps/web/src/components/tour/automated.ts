/**
 * Whether the first-run tour (and the checklist) stay out of the way: in a browser driven by tests and under the unit
 * tests, they appear only when the test asks (`globalThis.__ORBIT_TOUR__ = 'on'`), so they cover and change nothing
 * else. The same rule the other first-run prompts follow.
 */
export function heldBack(): boolean {
  const g = globalThis as { __ORBIT_TOUR__?: unknown };
  if (g.__ORBIT_TOUR__ === 'on') return false;
  return (typeof navigator !== 'undefined' && !!navigator.webdriver) || import.meta.env.MODE === 'test';
}
