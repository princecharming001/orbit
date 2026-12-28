/**
 * Where this build of the extension points. scripts/build.mjs writes the four values in at build time: the store's
 * build knows only Orbit's own addresses, and a development build (`--dev`) also accepts a web app on this machine.
 */
declare const __ORBIT_API__: string;
declare const __ORBIT_APP__: string;
declare const __ORBIT_DEV__: boolean;
declare const __ORBIT_MIN_GAP_MS__: number;

/** Orbit's server, without a slash at the end. Only the background calls it. */
export const API_BASE: string = __ORBIT_API__;
/** Orbit's web app, without a slash at the end. */
export const APP_BASE: string = __ORBIT_APP__;
/**
 * The shortest wait between two requests to LinkedIn, whatever the server asks for. 2000 in every build but the one
 * the end-to-end tests load, where a stand-in LinkedIn answers.
 */
export const MIN_GAP_MS: number = __ORBIT_MIN_GAP_MS__;

const appOrigin = new URL(APP_BASE).origin;
const siblings = appOrigin === 'https://tryorbit.today' ? ['https://www.tryorbit.today'] : [];

/** Whether a page with this origin is Orbit's web app: the only pages the background answers. */
export function isOrbitOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  if (origin === appOrigin || siblings.includes(origin)) return true;
  if (__ORBIT_DEV__) return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  return false;
}

export const LINKEDIN = 'https://www.linkedin.com';
export const LINKEDIN_CONNECTIONS = `${LINKEDIN}/mynetwork/invite-connect/connections/`;

export function onLinkedIn(url: string | undefined): boolean {
  return !!url && url.startsWith(`${LINKEDIN}/`);
}
