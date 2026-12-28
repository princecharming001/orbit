/**
 * The first lines of Orbit to run: main.tsx imports this file before anything else, and it imports next to nothing. A browser
 * that opened the signed-in app last time asks for the app's files here, while the rest of the start-up code is still
 * being run (the database's tables, React, the router: tens of milliseconds on a laptop, a quarter of a second on a
 * slow one). Asked for from main.tsx itself, the files waited for all of that first.
 *
 * Only the download starts early. What is drawn, and for whom, is still decided in main.tsx from who is signed in.
 */

// before anything reads this browser's storage: the walkthrough's frame has its own
import './walkFrame';
import { framedByAnotherSite } from './frameGuard';

/** Whether someone was signed in here when Orbit last opened. Only a guess about what to download first. */
const OPENED_APP = 'orbit:app';

export function openedApp(): boolean {
  try {
    return localStorage.getItem(OPENED_APP) === '1';
  } catch {
    return false;
  }
}

export function rememberApp(is: boolean): void {
  try {
    if (is) localStorage.setItem(OPENED_APP, '1');
    else localStorage.removeItem(OPENED_APP);
  } catch {}
}

/** The address inside Orbit ("/people"), without the folder the site is served from. */
export function appPath(): string {
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  return location.pathname.startsWith(base) ? location.pathname.slice(base.length) || '/' : location.pathname;
}

/** The pages that never draw the app or the landing page: API/MCP, log in, setup, unsubscribe and the sign-in hand-backs. */
export const OWN_PAGE = /^\/(api|login|remove-me|email|auth|onboarding)(\/|$)/;

/**
 * Whether this opening is going to ask for the signed-in app at once (main.tsx's `firstScreen` decides the same way).
 * Never without a connection: the browser remembers a download that failed for as long as the tab is open.
 */
export function appComesFirst(path = appPath()): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  // inside another site's frame Orbit never starts (frameGuard.ts)
  if (framedByAnotherSite()) return false;
  if (OWN_PAGE.test(path) || path === '/welcome') return false;
  return openedApp();
}

/** The app's files, asked for early. A file that cannot be had is left to main.tsx, which asks again and says so. */
export const appEarly: Promise<unknown> | undefined = appComesFirst()
  ? import('./components/AppShellRoot').catch(() => undefined)
  : undefined;
