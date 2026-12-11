/**
 * Membership, for every function that does work for a student: a paid, code or grandfathered membership that no refund
 * or dispute took back (orbit.memberships with revoked_at null), or the owner (ORBIT_OWNER_ID), who is always a member.
 * Someone signed in without one gets nothing that costs money or does work for them: orbit-api answers its paid routes
 * 402 `membership_required` (api.ts FREE_ROUTES), orbit-claude, orbit-connectors, orbit-research and orbit-notify do
 * the same (requestMember below), and orbit-worker drops their background jobs as skipped (worker.ts).
 *
 * The functions that reach the database over PostgREST rather than SQL (orbit-claude, orbit-connectors,
 * orbit-research) ask through public.orbit_is_member (service role only; 20270106_orbit_members_only.sql). Kept free of
 * Deno APIs and npm packages, so orbit-claude, deployed from source, can import it.
 */
import type { Db } from './db.ts';

/** What a refused paid feature says; the app sends the student to the pay step. */
export const MEMBERSHIP_REQUIRED = 'Orbit needs a membership to do this. Become a member to keep going.';

/** Whether `userId` is the owner's id (ORBIT_OWNER_ID), compared without case. */
export function isOwnerId(ownerId: string | undefined | null, userId: string | undefined | null): boolean {
  const owner = ownerId?.trim().toLowerCase();
  return !!owner && !!userId && userId.toLowerCase() === owner;
}

/** Whether the student is a member: a membership not taken back, or the owner. */
export async function isMember(db: Db, userId: string, ownerId?: string): Promise<boolean> {
  if (isOwnerId(ownerId, userId)) return true;
  const rows = await db.sql<{ n: number }>`
    select count(*)::int as n from orbit.memberships where user_id = ${userId}::uuid and revoked_at is null`;
  return (rows[0]?.n ?? 0) > 0;
}

/** A membership lookup by user id: SQL, PostgREST, or a test's own. */
export type MemberLookup = (userId: string) => Promise<boolean>;

/** isMember over SQL, with the owner's id. */
export function sqlMember(db: Db, ownerId?: string): MemberLookup {
  return (userId) => isMember(db, userId, ownerId);
}

/** isMember over PostgREST with the service role key (public.orbit_is_member). A lookup that fails throws. */
export function postgrestMember(
  url: string,
  serviceKey: string,
  ownerId?: string | (() => Promise<string | undefined>),
  doFetch: typeof fetch = fetch,
): MemberLookup {
  return async (userId) => {
    const owner = typeof ownerId === 'function' ? await ownerId().catch(() => undefined) : ownerId;
    if (isOwnerId(owner, userId)) return true;
    const r = await doFetch(`${url}/rest/v1/rpc/orbit_is_member`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      },
      body: JSON.stringify({ p_user: userId }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      await r.body?.cancel();
      throw new Error(`orbit_is_member ${r.status}`);
    }
    return (await r.json()) === true;
  };
}

/** How long a yes is remembered: a refund takes at most this long to reach a warm instance. */
export const MEMBER_YES_MS = 5 * 60_000;

/**
 * A lookup that remembers each yes for MEMBER_YES_MS, so a chat turn or a page of logos does not ask the database
 * every time. A no is never remembered: someone who has just paid is let in on their next request.
 */
export function cachedMember(lookup: MemberLookup, now: () => number = Date.now): MemberLookup {
  const yes = new Map<string, number>();
  return async (userId) => {
    const at = yes.get(userId);
    if (at !== undefined && now() - at < MEMBER_YES_MS) return true;
    const ok = await lookup(userId);
    if (ok) {
      if (yes.size > 5000) yes.clear();
      yes.set(userId, now());
    } else yes.delete(userId);
    return ok;
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function b64urlBytes(s: string): Uint8Array | undefined {
  try {
    const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
    return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  } catch {
    return undefined;
  }
}

/** The HMAC key the way orbit-api signs with it: base64 of 32+ bytes as bytes, anything else as UTF-8. */
function sessionKeyBytes(secret: string): Uint8Array {
  const t = secret.trim();
  if (/^[A-Za-z0-9+/=_-]+$/.test(t)) {
    const decoded = b64urlBytes(t.replace(/=+$/, ''));
    if (decoded && decoded.length >= 32) return decoded;
  }
  return new TextEncoder().encode(secret);
}

/**
 * The user id in a valid Orbit access token (HS256, audience "orbit", not expired), else undefined. The same check as
 * orbit-api's, without the jose package, so the functions deployed from source can make it.
 */
export async function verifyOrbitSession(
  token: string,
  secret: string,
  now = new Date(),
): Promise<string | undefined> {
  const parts = token.split('.');
  if (parts.length !== 3 || secret.trim().length < 32) return undefined;
  const [h, p, sig] = parts as [string, string, string];
  try {
    const header = JSON.parse(new TextDecoder().decode(b64urlBytes(h)));
    if (header?.alg !== 'HS256') return undefined;
    const key = await crypto.subtle.importKey(
      'raw',
      sessionKeyBytes(secret) as BufferSource,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const sigBytes = b64urlBytes(sig);
    if (!sigBytes) return undefined;
    const ok = await crypto.subtle.verify(
      'HMAC',
      key,
      sigBytes as BufferSource,
      new TextEncoder().encode(`${h}.${p}`),
    );
    if (!ok) return undefined;
    const claims = JSON.parse(new TextDecoder().decode(b64urlBytes(p)));
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes('orbit')) return undefined;
    if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now.getTime()) return undefined;
    return typeof claims.sub === 'string' && UUID.test(claims.sub) ? claims.sub.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/** What a function that serves the browser directly needs to hold a request to a member. */
export interface MemberGate {
  /** ORBIT_SESSION_SECRET (or a lookup for it, cached by the caller) */
  sessionSecret: string | undefined | (() => Promise<string | undefined>);
  member: MemberLookup;
}

export type MemberVerdict =
  | { ok: true; userId: string }
  /** no valid session (401 `signed_out`), no membership (402 `membership_required`), or the check failed (503) */
  | { ok: false; status: 401 | 402 | 503; code: 'signed_out' | 'membership_required' | 'unavailable' };

/**
 * Who a browser request is for and whether they are a member. The session is the student's Orbit access token, sent as
 * `x-orbit-session` (or `Authorization: Bearer`). Nothing here is ever fail-open: no secret to check the token with,
 * or a membership lookup that fails, is a refusal.
 */
export async function requestMember(
  req: Request,
  gate: MemberGate,
  now = new Date(),
): Promise<MemberVerdict> {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
  const token = req.headers.get('x-orbit-session') || bearer;
  if (!token) return { ok: false, status: 401, code: 'signed_out' };
  let secret: string | undefined;
  try {
    secret = typeof gate.sessionSecret === 'function' ? await gate.sessionSecret() : gate.sessionSecret;
  } catch {
    secret = undefined;
  }
  if (!secret) return { ok: false, status: 503, code: 'unavailable' };
  const userId = await verifyOrbitSession(token, secret, now);
  if (!userId) return { ok: false, status: 401, code: 'signed_out' };
  try {
    if (!(await gate.member(userId))) return { ok: false, status: 402, code: 'membership_required' };
  } catch {
    return { ok: false, status: 503, code: 'unavailable' };
  }
  return { ok: true, userId };
}
