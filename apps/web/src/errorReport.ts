/**
 * Error visibility (launch audit item 3, the browser half): a crash in a student's browser is reported to Orbit's
 * server so somebody sees it, instead of nobody.
 *
 * What is caught: an error nothing handled (`window` 'error'), a promise nothing handled ('unhandledrejection'), and
 * a page that threw while drawing (the ErrorBoundary calls `reportError`).
 *
 * What is sent, to POST `${orbit-api}/client-error` with no session and no cookies:
 *   { name, message, stack, route, build, userAgent }
 * and nothing else. Before anything leaves the browser:
 *   - the message is cut to 500 characters and scrubbed: email addresses, tokens and keys, ids, long numbers, long
 *     quoted text and the query or fragment of any address are replaced;
 *   - the stack is its top five frames, scrubbed the same way (they name Orbit's own files and lines);
 *   - the route is the page's path as a pattern ("/people/:id"), never its query, fragment, ids or codes;
 *   - no message text, draft, name, email address or token is read from the app at all.
 *
 * It cannot flood: at most five reports per page load, each distinct error once. A server that does not know the
 * route (404) or cannot be reached is ignored. Without an Orbit server (a copy that lives only in this browser)
 * nothing is sent anywhere.
 */
import { noteStorageError } from './db/storageHealth';
import { orbitApiBase } from './integrations/orbitApi';

export const MAX_REPORTS = 5;
export const MAX_MESSAGE = 500;
export const MAX_FRAMES = 5;
const MAX_FRAME = 200;
const MAX_NAME = 80;
const MAX_UA = 200;

export interface ErrorReport {
  name: string;
  message: string;
  stack: string[];
  route: string;
  build: string;
  userAgent: string;
}

const EMAIL = /[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const JWT = /\beyJ[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]+){1,2}/g;
const BEARER = /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const KEYED =
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{8,}|\b(?:gh[pousr]|xox[abprs])[-_][A-Za-z0-9_-]{8,}|\bAIza[A-Za-z0-9_-]{10,}|\bya29\.[A-Za-z0-9._-]{10,}/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const NAMED =
  /((?:access|refresh|id)?_?(?:token|secret|password|passwd|api_?key|apikey|authorization)["']?\s*[:=]\s*["']?)[^\s"'&,;)}]{4,}/gi;
/** a long run of letters and digits that mixes both: a key, a hash, an opaque id (a bundle's file hash is shorter) */
const OPAQUE = /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/g;
const LONG_NUMBER = /\+?\d[\d\s().-]{7,}\d/g;
/** the query and fragment of an address or path: where search words, codes and ids travel */
const QUERY = /((?:https?:\/\/|\/)[^\s"')?#]*)[?#][^\s"')]*/g;
/** quoted text long enough to be something a person wrote (a short quoted word is a property or a tag name) */
const QUOTED = /(["'`])(?:(?!\1).){41,}\1/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes
const CONTROL = /[\u0000-\u001f\u007f]+/g;

/** One string with everything that could name a person or open an account replaced, cut to `max`. */
export function scrub(value: unknown, max = MAX_MESSAGE): string {
  if (typeof value !== 'string') return '';
  return value
    .slice(0, max * 4)
    .replace(CONTROL, ' ')
    .replace(EMAIL, '[email]')
    .replace(QUERY, '$1')
    .replace(JWT, '[token]')
    .replace(BEARER, '$1 [token]')
    .replace(NAMED, '$1[redacted]')
    .replace(KEYED, '[token]')
    .replace(UUID, '[id]')
    .replace(OPAQUE, '[token]')
    .replace(LONG_NUMBER, (m) => (m.replace(/\D/g, '').length >= 9 ? '[number]' : m))
    .replace(QUOTED, '$1[text]$1')
    .trim()
    .slice(0, max);
}

/**
 * The page's path as a pattern: no origin, query or fragment, and every part that is not a plain word (an id, a
 * join code, a person's handle) replaced, so "/people/p_8f2c…" reads "/people/:id".
 */
export function routePattern(pathname: string, base = '/'): string {
  let path = pathname.split(/[?#]/)[0] ?? '/';
  const root = base.replace(/\/+$/, '');
  if (root && (path === root || path.startsWith(`${root}/`))) path = path.slice(root.length);
  const parts = path
    .split('/')
    .filter(Boolean)
    .slice(0, 4)
    .map((p) => (/^[a-z][a-z-]{0,23}$/.test(p) || /^\d{1,2}$/.test(p) ? p : ':id'));
  return `/${parts.join('/')}`;
}

/** The top frames of a stack: Orbit's files and lines, with addresses cut to their path. */
export function stackFrames(stack: unknown): string[] {
  if (typeof stack !== 'string') return [];
  return (
    stack
      .split('\n')
      .map((l) => l.trim())
      // Chrome's first line repeats the message; frames start with "at", Firefox and Safari write "fn@file:line"
      .filter((l) => /^at\s/.test(l) || /@.*:\d+/.test(l))
      .slice(0, MAX_FRAMES)
      .map((l) => scrub(l.replace(/https?:\/\/[^/\s)]+/g, ''), MAX_FRAME))
      .filter(Boolean)
  );
}

/** This build: the hash in the name of the bundle the page loaded, the same on every browser running it. */
export function buildId(): string {
  try {
    const el = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]');
    const hash = el?.src.match(/\/assets\/index-([A-Za-z0-9_-]+)\.js/)?.[1];
    if (hash) return hash.slice(0, 32);
  } catch {
    // no document (a test, a worker)
  }
  return (import.meta.env.MODE as string | undefined) ?? 'unknown';
}

/** Errors that are not Orbit's to fix, or that the app already handles in plain words. */
function ignorable(name: string, message: string, stack: string): boolean {
  // a tab left open across a deploy: main.tsx and the ErrorBoundary reload it
  if (
    /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError/i.test(
      `${name} ${message}`,
    )
  )
    return true;
  // the student pressed Stop, or a request was cancelled on purpose
  if (name === 'AbortError' || name === 'APIUserAbortError') return true;
  // a browser's own noise, and scripts from other origins that say nothing
  if (/^ResizeObserver loop/.test(message) || message === 'Script error.') return true;
  // an extension's code, not Orbit's
  return /(?:chrome|moz|safari(?:-web)?)-extension:\/\//.test(stack);
}

/** The report for an error, or undefined for one that is not reported. Pure: nothing is sent. */
export function buildReport(
  error: unknown,
  where: { pathname?: string; base?: string; userAgent?: string; build?: string } = {},
): ErrorReport | undefined {
  const e = error as { name?: unknown; message?: unknown; stack?: unknown } | null | undefined;
  const isObject = !!e && typeof e === 'object';
  const rawName = isObject && typeof e.name === 'string' && e.name ? e.name : 'Error';
  const rawMessage =
    isObject && typeof e.message === 'string' ? e.message : typeof error === 'string' ? error : '';
  const rawStack = isObject && typeof e.stack === 'string' ? e.stack : '';
  if (!rawMessage && !rawStack) return undefined;
  if (ignorable(rawName, rawMessage, rawStack)) return undefined;
  return {
    name: scrub(rawName, MAX_NAME) || 'Error',
    message: scrub(rawMessage, MAX_MESSAGE),
    stack: stackFrames(rawStack),
    route: routePattern(
      where.pathname ?? (typeof location === 'undefined' ? '/' : location.pathname),
      where.base ?? (import.meta.env.BASE_URL as string | undefined) ?? '/',
    ),
    build: where.build ?? buildId(),
    userAgent: (where.userAgent ?? (typeof navigator === 'undefined' ? '' : navigator.userAgent)).slice(
      0,
      MAX_UA,
    ),
  };
}

let sent = 0;
const seen = new Set<string>();
let installed = false;
let fetchImpl: typeof fetch | undefined;

/**
 * Report an error to Orbit's server. Returns true when a report was sent. Never throws, never waits, and never
 * reports the same error twice or more than `MAX_REPORTS` in one page load.
 */
export function reportError(error: unknown): boolean {
  try {
    // out of space is the browser's state, not a bug: the app says so itself (db/storageHealth.ts)
    if (noteStorageError(error)) return false;
    const base = orbitApiBase();
    if (!base) return false;
    const report = buildReport(error);
    if (!report) return false;
    const key = `${report.name}:${report.message}`;
    if (seen.has(key) || sent >= MAX_REPORTS) return false;
    seen.add(key);
    sent++;
    const doFetch = fetchImpl ?? (typeof fetch === 'undefined' ? undefined : fetch);
    if (!doFetch) return false;
    // keepalive: the report still goes if the page is closing or reloading; no cookies and no session header
    void doFetch(`${base}/client-error`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(report),
      keepalive: true,
      credentials: 'omit',
      cache: 'no-store',
    }).then(
      (res) => {
        // an older server without the route (404), or any refusal: nothing to do, and nothing to say
        void res.body?.cancel().catch(() => undefined);
      },
      () => undefined,
    );
    return true;
  } catch {
    return false;
  }
}

/** Listen for errors and promise rejections nothing else handled. Called once, before the app draws. */
export function installErrorReporting(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', (ev) => {
    // a resource that failed to load (an image, a script tag) arrives here too, with no error: not a crash
    if (ev.error === undefined && !ev.message) return;
    reportError(ev.error ?? { name: 'Error', message: ev.message });
  });
  window.addEventListener('unhandledrejection', (ev) => {
    reportError(ev.reason);
  });
}

/** Tests: forget what was sent, and optionally swap the fetch. */
export function resetErrorReportingForTests(f?: typeof fetch): void {
  sent = 0;
  seen.clear();
  fetchImpl = f;
}
