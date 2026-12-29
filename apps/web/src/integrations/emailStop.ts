import { orbitApiBase } from './orbitApi';

/**
 * POST /notify/stop: turns off what the signed code in an email's Unsubscribe link is for, no sign-in: the one about
 * inviting friends, or every email.
 */
export async function stopEmails(token: string): Promise<'friends' | 'emails' | false> {
  const base = orbitApiBase()?.replace(/\/orbit-api$/, '/orbit-notify');
  if (!base || !token) return false;
  try {
    const r = await fetch(`${base}/notify/stop?t=${encodeURIComponent(token)}`, {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) return false;
    const { what } = (await r.json().catch(() => ({}))) as { what?: string };
    return what === 'emails' ? 'emails' : 'friends';
  } catch {
    return false;
  }
}
