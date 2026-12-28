/**
 * A friend's invite link opened signed out (or before setup is finished): kept in this browser for a day, through
 * Google's sign-in and every step of setup, and opened once they are in: right after sign-in for an account set up
 * before, at the end of setup for a new one. Kept across tabs too, so a sign-in finished in another tab, or a tab
 * closed and opened again later, still lands on the invite.
 */
const KEY = 'orbit.afterSetup';
const KEEP_MS = 24 * 60 * 60_000;
const JOIN = /^\/friends\/join\/[^/?#]+$/;

export function keepAfterSetup(path: string): void {
  if (!JOIN.test(path)) return;
  try {
    localStorage.setItem(KEY, `${Date.now()} ${path}`);
  } catch {
    // storage is off: the invite is opened again from the link
  }
}

/** That page, once. */
export function takeAfterSetup(): string | undefined {
  try {
    const [, at, path] = /^(\d+) (.*)$/.exec(localStorage.getItem(KEY) ?? '') ?? [];
    localStorage.removeItem(KEY);
    if (!path || Date.now() - Number(at) > KEEP_MS || !JOIN.test(path)) return undefined;
    return path;
  } catch {
    return undefined;
  }
}
