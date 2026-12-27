/**
 * Connecting an assistant to Orbit, and the apps a student has connected.
 *
 * The connector (apps/mcp) starts a sign-in and stores what is asked (`openRequest`). The student answers on Orbit's
 * own page, signed in to Orbit (`decideRequest`), and goes back to the connector with a ticket that works once, for two
 * minutes, and only in the browser that started the sign-in (the connector checks its own cookie against the ticket's
 * request). So a link someone else sends can never connect their assistant to the student's account.
 */
import { randomToken, sha256Hex } from '../crypto.ts';
import type { Db } from '../db.ts';
import { HttpError } from '../http.ts';

export type ConnectScope = 'read' | 'draft' | 'send';
export const CONNECT_SCOPES: readonly ConnectScope[] = ['read', 'draft', 'send'];
export type ConnectHost = 'claude' | 'chatgpt' | 'other';

/** Long enough to become a member on the way. The connector's own sign-in waits as long. */
export const REQUEST_TTL_MS = 30 * 60_000;
export const TICKET_TTL_MS = 2 * 60_000;

/**
 * Which assistant a sign-in goes back to. Only an address the assistant's own company serves counts, never the name an
 * app gives itself; these are the ones whose Send box may send without opening Orbit.
 */
export function hostOf(redirectUri: string): ConnectHost {
  let u: URL;
  try {
    u = new URL(redirectUri);
  } catch {
    return 'other';
  }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return 'other';
  if ((u.hostname === 'claude.ai' || u.hostname === 'claude.com') && u.pathname === '/api/mcp/auth_callback')
    return 'claude';
  if (
    u.hostname === 'chatgpt.com' &&
    (u.pathname === '/connector_platform_oauth_redirect' ||
      /^\/connector\/oauth\/[A-Za-z0-9_-]+$/.test(u.pathname))
  )
    return 'chatgpt';
  return 'other';
}

/**
 * Whether an answer may go back there: a site over https, or a program on the student's own computer. An app's own kind
 * of link (`some.app://claude.ai/…`) can be opened by any program that claims it, and reads like a site it is not.
 */
export function goodRedirect(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  return (
    u.protocol === 'https:' ||
    (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
  );
}

/** The app's own name for itself, made safe to show; the known assistants are named by Orbit. */
export function appName(host: ConnectHost, said: string | null | undefined): string {
  if (host === 'claude') return 'Claude';
  if (host === 'chatgpt') return 'ChatGPT';
  const clean = (said ?? '')
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return clean || 'An app';
}

const scopesOf = (list: readonly string[]): ConnectScope[] => CONNECT_SCOPES.filter((s) => list.includes(s));

// ---- the page ------------------------------------------------------------------------------------------------------

export async function openRequest(
  db: Db,
  r: {
    uid: string;
    clientId: string;
    clientName?: string | null;
    redirectUri: string;
    scopes: string[];
    now: Date;
  },
): Promise<void> {
  if (!goodRedirect(r.redirectUri))
    throw new HttpError(400, 'bad_redirect', 'Orbit cannot send an answer back to this app.');
  const host = hostOf(r.redirectUri);
  await db.sql`
    insert into orbit_private.connect_requests (uid, client_id, client_name, redirect_uri, scopes, expires_at)
    values (${r.uid}, ${r.clientId}, ${appName(host, r.clientName)}, ${r.redirectUri}, ${scopesOf(r.scopes)}::text[],
            ${new Date(r.now.getTime() + REQUEST_TTL_MS)}::timestamptz)
    on conflict (uid) do nothing`;
}

export interface ConnectRequestView {
  app: string;
  host: ConnectHost;
  /** where the answer goes, for an app Orbit does not know: "localhost", "example.com" */
  returnsTo: string;
  scopes: ConnectScope[];
}

const GONE = () =>
  new HttpError(
    404,
    'request_expired',
    'This page has expired. Start again from the app you were connecting.',
  );

type RequestRow = {
  uid: string;
  client_name: string;
  redirect_uri: string;
  scopes: string[];
};

async function openRow(db: Db, uid: unknown, now: Date): Promise<RequestRow> {
  if (typeof uid !== 'string' || !/^[A-Za-z0-9_-]{10,100}$/.test(uid)) throw GONE();
  const [r] = await db.sql<RequestRow>`
    select uid, client_name, redirect_uri, scopes from orbit_private.connect_requests
     where uid = ${uid} and decision is null and expires_at > ${now}::timestamptz`;
  if (!r) throw GONE();
  return r;
}

export async function viewRequest(db: Db, uid: unknown, now: Date): Promise<ConnectRequestView> {
  const r = await openRow(db, uid, now);
  return {
    app: r.client_name,
    host: hostOf(r.redirect_uri),
    returnsTo: new URL(r.redirect_uri).hostname,
    scopes: scopesOf(r.scopes),
  };
}

/** The student's answer. Returns the ticket their browser carries back to the connector. */
export async function decideRequest(
  db: Db,
  userId: string,
  uid: unknown,
  allow: boolean,
  now: Date,
): Promise<{ uid: string; ticket: string }> {
  await openRow(db, uid, now);
  const ticket = randomToken();
  const [done] = await db.sql<{ uid: string }>`
    update orbit_private.connect_requests
       set user_id = ${userId}::uuid, decision = ${allow ? 'allowed' : 'denied'},
           ticket_hash = ${await sha256Hex(ticket)},
           ticket_expires_at = ${new Date(now.getTime() + TICKET_TTL_MS)}::timestamptz
     where uid = ${uid as string} and decision is null
    returning uid`;
  if (!done) throw GONE();
  return { uid: done.uid, ticket };
}

/** The connector takes the ticket: once, in time, and only for the sign-in this browser started. */
export async function takeTicket(
  db: Db,
  ticket: string,
  uid: string,
  now: Date,
): Promise<{ userId: string; allowed: boolean } | undefined> {
  const [r] = await db.sql<{ user_id: string; decision: string }>`
    update orbit_private.connect_requests set ticket_used_at = ${now}::timestamptz
     where ticket_hash = ${await sha256Hex(ticket)} and uid = ${uid} and ticket_used_at is null
       and ticket_expires_at > ${now}::timestamptz
    returning user_id, decision`;
  return r ? { userId: r.user_id, allowed: r.decision === 'allowed' } : undefined;
}

// ---- the apps ------------------------------------------------------------------------------------------------------

export interface ConnectedApp {
  id: string;
  userId: string;
  clientId: string;
  name: string;
  host: ConnectHost;
  scopes: ConnectScope[];
}

/** Connects an app. The same app connected again takes the place of its earlier connection. */
export async function connectApp(
  db: Db,
  a: {
    userId: string;
    grantId: string;
    clientId: string;
    clientName?: string | null;
    redirectUri: string;
    scopes: string[];
  },
): Promise<string> {
  return db.begin((tx) => connectIn(tx, a));
}

async function connectIn(db: Db, a: Parameters<typeof connectApp>[1]): Promise<string> {
  // the same app finishing its sign-in twice at once: the second takes the place of the first
  await db.sql`select pg_advisory_xact_lock(hashtextextended(${`connect.app:${a.userId}:${a.clientId}`}::text, 0))`;
  const host = hostOf(a.redirectUri);
  const old = await db.sql<{ id: string }>`
    select id from orbit.connected_apps
     where user_id = ${a.userId}::uuid and client_id = ${a.clientId} and redirect_uri = ${a.redirectUri}
       and grant_id <> ${a.grantId} and disconnected_at is null`;
  for (const o of old) await disconnectApp(db, a.userId, o.id);
  const [row] = await db.sql<{ id: string }>`
    insert into orbit.connected_apps (user_id, grant_id, client_id, client_name, host, redirect_uri, scopes)
    values (${a.userId}::uuid, ${a.grantId}, ${a.clientId}, ${appName(host, a.clientName)}, ${host}, ${a.redirectUri},
            ${scopesOf(a.scopes)}::text[])
    on conflict (grant_id) do update set scopes = excluded.scopes
    returning id`;
  await db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${a.userId}::uuid, 'user', 'connect.app', 'connected_apps', ${row!.id},
            ${{ host, scopes: scopesOf(a.scopes) }}::jsonb)`;
  return row!.id;
}

export interface ConnectedAppView {
  id: string;
  name: string;
  host: ConnectHost;
  scopes: ConnectScope[];
  connectedAt: string;
  lastUsedAt: string | null;
}

export async function listApps(db: Db, userId: string): Promise<ConnectedAppView[]> {
  const rows = await db.sql<{
    id: string;
    client_name: string;
    host: ConnectHost;
    scopes: string[];
    connected_at: Date | string;
    last_used_at: Date | string | null;
  }>`
    select id, client_name, host, scopes, connected_at, last_used_at from orbit.connected_apps
     where user_id = ${userId}::uuid and disconnected_at is null
     order by connected_at desc limit 50`;
  return rows.map((r) => ({
    id: r.id,
    name: r.client_name,
    host: r.host,
    scopes: scopesOf(r.scopes),
    connectedAt: new Date(r.connected_at).toISOString(),
    lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : null,
  }));
}

/** Ends an app's access at once: its tokens go, and any Send box it had open is closed. */
export async function disconnectApp(db: Db, userId: string, id: string): Promise<boolean> {
  const [row] = await db.sql<{ id: string }>`
    with app as (
      update orbit.connected_apps set disconnected_at = now()
       where id = ${id}::uuid and user_id = ${userId}::uuid and disconnected_at is null
      returning id, grant_id, host),
    tokens as (
      delete from orbit_private.connect_oauth o using app where o.grant_id = app.grant_id),
    boxes as (
      update orbit_private.connect_sends s set state = 'cancelled', finished_at = now()
        from app where s.app_id = app.id and s.state = 'open'),
    logged as (
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      select ${userId}::uuid, 'user', 'connect.disconnect', 'connected_apps', app.id::text,
             jsonb_build_object('host', app.host) from app)
    select id from app`;
  return !!row;
}
