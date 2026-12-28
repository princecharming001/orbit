/**
 * Google through Composio: some students connect Gmail and Calendar through Composio's own Google app instead of
 * Orbit's (integration_accounts.via = 'composio'). Composio keeps the tokens and never hands them out, so every call
 * for such an account goes through its proxy.
 *
 * The seam is one wrapped fetch. The token source (google.ts) answers a Composio account with a ticket in place of an
 * access token; every caller goes on sending `Authorization: Bearer <that>` to Google's address as before, and
 * `composioFetch` sees the ticket, sends the call through the proxy and hands back Google's own answer. A real token is
 * passed straight through, so accounts connected with Orbit's app are untouched.
 *
 * What the proxy's failures become, so the callers' existing rules hold:
 *   Google's answer (any status)              the same status and body
 *   Composio's own rate limit (429)           429 with its Retry-After; Google was never asked
 *   the connection is gone, expired, revoked  401, which makes the caller mark the account needs_reauth
 *   Orbit's own key refused, anything else    502 or 503: the student's connection is not to blame
 * A call is sent once. Nothing here retries, so a send can never go out twice from here.
 */
import type { Db } from './db.ts';
import { DailyCallsSpent } from './googleApi.ts';

export const COMPOSIO_BASE = 'https://backend.composio.dev/api/v3.1';

export type ConnectService = 'google' | 'mail' | 'calendar';

/** The Composio connection for each part of a student's Google (one id twice when one connection covers both). */
export interface ConnectionIds {
  mail?: string;
  calendar?: string;
  /** who the mail connection was made for at Composio, when it was made at sign-in, before the student was known */
  mailOwner?: string;
}

export interface ComposioConfig {
  /** COMPOSIO_API_KEY */
  apiKey: string;
  /** COMPOSIO_GOOGLE_AUTH_CONFIG: one connection for mail and calendar together, when set */
  googleConfig?: string;
  /** COMPOSIO_GMAIL_AUTH_CONFIG and COMPOSIO_CALENDAR_AUTH_CONFIG: a connection each */
  mailConfig?: string;
  calendarConfig?: string;
}

/** The parts of the agent env this file reads (services.ts AgentEnv). */
export interface ComposioEnv {
  composioKey?: string;
  composioGoogleConfig?: string;
  composioMailConfig?: string;
  composioCalendarConfig?: string;
}

/** The config, or undefined until there is a key and a way to connect mail. */
export function composioConfigOf(env: ComposioEnv): ComposioConfig | undefined {
  if (!env.composioKey || !(env.composioGoogleConfig || env.composioMailConfig)) return undefined;
  return {
    apiKey: env.composioKey,
    googleConfig: env.composioGoogleConfig,
    mailConfig: env.composioMailConfig,
    calendarConfig: env.composioCalendarConfig,
  };
}

// ---- the ticket -----------------------------------------------------------------------------------------------------

const TICKET = 'orbit-composio.';

export interface Ticket {
  userId: string;
  ids: ConnectionIds;
  /** the most calls background work may make for this student today */
  cap: number;
}

export const composioTicket = (t: Ticket): string => `${TICKET}${btoa(JSON.stringify(t))}`;

export function readTicket(authorization: string | null | undefined): Ticket | undefined {
  const m = authorization?.match(/^Bearer orbit-composio\.(.+)$/);
  if (!m) return undefined;
  try {
    return JSON.parse(atob(m[1]!)) as Ticket;
  } catch {
    return undefined;
  }
}

/** Background calls a day for one student, and while their first import is running. */
export const DAILY_CALLS = 150;
export const IMPORT_DAILY_CALLS = 2000;

// ---- Composio's API -------------------------------------------------------------------------------------------------

export class ComposioError extends Error {
  constructor(
    readonly status: number,
    readonly slug: string,
  ) {
    super(`composio ${status} ${slug}`);
    this.name = 'ComposioError';
  }
}

async function api(
  apiKey: string,
  doFetch: typeof fetch,
  method: string,
  path: string,
  body?: unknown,
): Promise<Record<string, unknown>> {
  const res = await doFetch(`${COMPOSIO_BASE}${path}`, {
    method,
    headers: {
      'x-api-key': apiKey,
      accept: 'application/json',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const slug = (json.error as { slug?: unknown } | undefined)?.slug;
    throw new ComposioError(res.status, typeof slug === 'string' ? slug : 'error');
  }
  return json;
}

/** A link to Google's consent screen for one service. The connection id is known before the student leaves. */
export async function startConnection(
  cfg: ComposioConfig,
  doFetch: typeof fetch,
  p: { userId: string; service: ConnectService; callbackUrl: string },
): Promise<{ url: string; connectionId: string }> {
  const authConfig =
    p.service === 'google' ? cfg.googleConfig : p.service === 'mail' ? cfg.mailConfig : cfg.calendarConfig;
  if (!authConfig) throw new ComposioError(503, 'no_auth_config');
  const j = await api(cfg.apiKey, doFetch, 'POST', '/connected_accounts/link', {
    auth_config_id: authConfig,
    user_id: p.userId,
    callback_url: p.callbackUrl,
  });
  if (typeof j.redirect_url !== 'string' || typeof j.connected_account_id !== 'string')
    throw new ComposioError(502, 'no_link');
  return { url: j.redirect_url, connectionId: j.connected_account_id };
}

/**
 * The browser is back from Google, and it is the one that left: Composio finishes the connection it was holding for
 * `userId` and says which one. The session is spent whatever the answer.
 */
export async function completeAuth(
  apiKey: string,
  doFetch: typeof fetch,
  sessionUri: string,
  userId: string,
): Promise<string | undefined> {
  const j = await api(apiKey, doFetch, 'POST', '/connected_accounts/complete_auth', {
    session_uri: sessionUri,
    user_id: userId,
  });
  return typeof j.connected_account_id === 'string' ? j.connected_account_id : undefined;
}

export type ConnectionState = 'active' | 'waiting' | 'ended' | 'gone';

/** Where one connection stands: usable, not finished yet, ended (expired, revoked, failed, off), or not there. */
export async function connectionState(
  apiKey: string,
  doFetch: typeof fetch,
  id: string,
): Promise<ConnectionState> {
  try {
    const j = await api(apiKey, doFetch, 'GET', `/connected_accounts/${encodeURIComponent(id)}`);
    if (j.status === 'ACTIVE') return j.is_disabled === true ? 'ended' : 'active';
    return ['INITIALIZING', 'INITIATED'].includes(String(j.status)) ? 'waiting' : 'ended';
  } catch (e) {
    if (e instanceof ComposioError && e.status === 404) return 'gone';
    throw e;
  }
}

/**
 * Deletes a connection. True when it is gone. `revoke` also gives the access back to Google, which ends every connection
 * this Google account has through Composio's app, in Orbit and elsewhere: only for a full disconnect, never for one
 * connection that was replaced or refused.
 */
export async function deleteConnection(
  apiKey: string,
  doFetch: typeof fetch,
  id: string,
  revoke = false,
): Promise<boolean> {
  try {
    await api(
      apiKey,
      doFetch,
      'DELETE',
      `/connected_accounts/${encodeURIComponent(id)}${revoke ? '?revoke_on_delete=true' : ''}`,
    );
    return true;
  } catch (e) {
    return e instanceof ComposioError && e.status === 404;
  }
}

/** A full disconnect: every connection in `ids` deleted once each, and the access given back to Google. */
export async function deleteConnections(
  apiKey: string | undefined,
  doFetch: typeof fetch,
  ids: ConnectionIds | null | undefined,
): Promise<'done' | 'skipped' | 'failed'> {
  const all = [...new Set([ids?.mail, ids?.calendar].filter((x): x is string => !!x))];
  if (!all.length) return 'skipped';
  if (!apiKey) return 'failed';
  const gone = await Promise.all(
    all.map((id) => deleteConnection(apiKey, doFetch, id, true).catch(() => false)),
  );
  return gone.every(Boolean) ? 'done' : 'failed';
}

// ---- what a connection may do ---------------------------------------------------------------------------------------

const G = 'https://www.googleapis.com/auth/';

/**
 * Google's narrow permission names for what was granted. Composio's app asks for the broad ones (all of Gmail, all of
 * Calendar); the rest of Orbit, its crons and the browser look for the narrow ones, so those are stored.
 */
export function narrowScopes(granted: readonly string[]): string[] {
  const out = new Set<string>();
  for (const s of granted) {
    if (s === 'https://mail.google.com/') {
      out.add(`${G}gmail.readonly`);
      out.add(`${G}gmail.send`);
    } else if (s === `${G}gmail.modify`) {
      out.add(`${G}gmail.readonly`);
      out.add(`${G}gmail.send`);
    } else if (s === `${G}calendar`) {
      out.add(`${G}calendar.readonly`);
      out.add(`${G}calendar.events`);
    } else out.add(s);
  }
  return [...out].sort();
}

// ---- the proxy ------------------------------------------------------------------------------------------------------

const answer = (status: number, body: unknown, headers?: Record<string, string>) =>
  new Response(status === 204 || status === 304 ? null : JSON.stringify(body ?? {}), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const refusal = (status: number, reason: string, headers?: Record<string, string>) =>
  answer(status, { error: { code: status, status: reason, errors: [{ reason }] } }, headers);

const isCalendar = (u: URL) => u.pathname.startsWith('/calendar/');

/** UTF-8 text as base64, in pieces (a message with files is several megabytes). */
function base64Utf8(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export interface ComposioFetchDeps {
  apiKey?: string;
  /** where the day's calls are counted; without it nothing is counted or capped */
  db?: Db;
  /** background work stops at the day's cap; what a student asked for is counted and never stopped */
  capped?: boolean;
}

/** One more call today for this student; the day's count so far. */
async function countCall(db: Db, userId: string): Promise<number> {
  const [r] = await db.sql<{ calls: number }>`
    insert into orbit.composio_calls (user_id, day, calls)
    values (${userId}::uuid, (now() at time zone 'utc')::date, 1)
    on conflict (user_id, day) do update set calls = orbit.composio_calls.calls + 1
    returning calls`;
  return Number(r?.calls ?? 0);
}

/** fetch, with calls that carry a Composio ticket sent through Composio's proxy. */
export function composioFetch(doFetch: typeof fetch, deps: ComposioFetchDeps): typeof fetch {
  return async (input, init) => {
    const headers = new Headers(init?.headers);
    const auth = headers.get('authorization');
    const ticket = readTicket(auth);
    if (!ticket) {
      // a ticket that cannot be read must not reach Google as if it were a token
      if (auth?.startsWith(`Bearer ${TICKET}`)) return refusal(503, 'bad_ticket');
      return doFetch(input, init);
    }
    if (!deps.apiKey) return refusal(503, 'composio_unconfigured');
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const id = isCalendar(url) ? ticket.ids.calendar : ticket.ids.mail;
    // that part was never connected: what Google says to a token without the permission
    if (!id) return refusal(403, 'insufficientPermissions');

    if (deps.db) {
      const calls = await countCall(deps.db, ticket.userId);
      if (deps.capped && calls > ticket.cap) throw new DailyCallsSpent();
    }

    const type = headers.get('content-type') ?? '';
    const text = typeof init?.body === 'string' ? init.body : undefined;
    const json = text !== undefined && type.startsWith('application/json');
    const res = await doFetch(`${COMPOSIO_BASE}/tools/execute/proxy`, {
      method: 'POST',
      headers: { 'x-api-key': deps.apiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        connected_account_id: id,
        user_id: (id === ticket.ids.mail && ticket.ids.mailOwner) || ticket.userId,
        endpoint: url.href,
        method: (init?.method ?? 'GET').toUpperCase(),
        ...(json ? { body: JSON.parse(text) } : {}),
        // anything that is not JSON (Gmail's upload of a message with files) goes as its exact bytes
        ...(text !== undefined && !json
          ? { binary_body: { base64: base64Utf8(text), content_type: type } }
          : {}),
      }),
      signal: init?.signal,
    });

    if (res.ok) {
      const out = (await res.json().catch(() => null)) as {
        status?: unknown;
        data?: unknown;
        headers?: Record<string, string>;
      } | null;
      const status = Number(out?.status);
      if (!Number.isInteger(status) || status < 200 || status > 599) return refusal(502, 'composio_answer');
      const retry = out?.headers?.['retry-after'];
      return answer(status, out?.data, retry ? { 'retry-after': String(retry) } : undefined);
    }
    await res.body?.cancel();
    if (res.status === 429) {
      const retry = res.headers.get('retry-after');
      return refusal(429, 'rateLimitExceeded', retry ? { 'retry-after': retry } : undefined);
    }
    if (res.status === 401 || res.status === 403) return refusal(503, 'composio_key');
    if (res.status < 500) {
      // refused before Google was asked: say whether the student has to connect again
      const state = await connectionState(deps.apiKey, doFetch, id).catch(() => undefined);
      if (state === 'ended' || state === 'gone') return refusal(401, 'connection_ended');
    }
    return refusal(502, `composio_${res.status}`);
  };
}
