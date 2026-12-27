/**
 * Which browser origins may call Orbit's functions, and the caller's IP. Shared by orbit-claude, orbit-connectors
 * and the account-mode functions. Kept free of Deno APIs so it runs under Node tests.
 */

/** Orbit's published app: its own domain and the GitHub Pages address. */
const PUBLISHED = new Set([
  'https://tryorbit.today',
  'https://www.tryorbit.today',
  'https://princecharming001.github.io',
]);

/** The setting that lets a local dev server call the functions and receive a sign-in: ORBIT_ALLOW_LOCALHOST=1. */
export const ALLOW_LOCALHOST_ENV = 'ORBIT_ALLOW_LOCALHOST';

/**
 * Whether a page served from this machine (http://localhost, http://127.0.0.1) is treated as Orbit's own: only when
 * ORBIT_ALLOW_LOCALHOST is exactly `1`. It is not set in production, so there a page on someone's own computer
 * cannot call the functions with a student's browser or be handed a sign-in. Set it as a function secret on a
 * project used for development; the tests set it in their harness. Read on every call (it is one lookup), from Deno's
 * environment on the server and from process.env under Node.
 */
export function localhostAllowed(): boolean {
  const g = globalThis as {
    Deno?: { env?: { get?: (name: string) => string | undefined } };
    process?: { env?: Record<string, string | undefined> };
  };
  try {
    const value = g.Deno?.env?.get?.(ALLOW_LOCALHOST_ENV) ?? g.process?.env?.[ALLOW_LOCALHOST_ENV];
    return value === '1';
  } catch {
    return false;
  }
}

/** `http://localhost[:port]` or `http://127.0.0.1[:port]`. */
export function isLocalOrigin(origin: string): boolean {
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

/** Orbit's published origins, and a local dev server only while ORBIT_ALLOW_LOCALHOST=1. */
export function defaultOrigins(origin: string): boolean {
  if (PUBLISHED.has(origin)) return true;
  return isLocalOrigin(origin) && localhostAllowed();
}

/**
 * The caller's address for rate limits: the headers the platform sets itself come first. The first
 * x-forwarded-for entry is whatever the caller sent, so it is only a last resort (the last hop, added by a proxy).
 */
export function clientIp(req: Pick<Request, 'headers'>): string {
  const set = req.headers.get('cf-connecting-ip') ?? req.headers.get('x-real-ip');
  if (set) return set.trim();
  const xff = req.headers.get('x-forwarded-for');
  return xff ? xff.split(',').at(-1)!.trim() : 'unknown';
}
