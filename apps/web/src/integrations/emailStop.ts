import { orbitApiBase } from './orbitApi';

/** POST /notify/stop: turns "Bring your friends" off with the signed code from its Unsubscribe link, no sign-in. */
export async function stopFriendsEmails(token: string): Promise<boolean> {
  const base = orbitApiBase()?.replace(/\/orbit-api$/, '/orbit-notify');
  if (!base || !token) return false;
  try {
    const r = await fetch(`${base}/notify/stop?t=${encodeURIComponent(token)}`, {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
    });
    return r.ok;
  } catch {
    return false;
  }
}
