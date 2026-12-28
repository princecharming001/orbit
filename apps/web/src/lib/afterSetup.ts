/**
 * A friend's invite link opened before the student has an account (or before setup is finished): kept for this tab,
 * through Google's sign-in and every step of setup, and opened once setup is done.
 */
const KEY = 'orbit.afterSetup';
const KEEP_MS = 24 * 60 * 60_000;
const JOIN = /^\/friends\/join\/[^/?#]+$/;

export function keepAfterSetup(path: string): void {
  if (!JOIN.test(path)) return;
  try {
    sessionStorage.setItem(KEY, `${Date.now()} ${path}`);
  } catch {
    // storage is off: the invite is opened again from the link
  }
}

/** That page, once. */
export function takeAfterSetup(): string | undefined {
  try {
    const [, at, path] = /^(\d+) (.*)$/.exec(sessionStorage.getItem(KEY) ?? '') ?? [];
    sessionStorage.removeItem(KEY);
    if (!path || Date.now() - Number(at) > KEEP_MS || !JOIN.test(path)) return undefined;
    return path;
  } catch {
    return undefined;
  }
}
