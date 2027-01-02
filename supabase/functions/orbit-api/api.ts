/**
 * orbit-api: account mode's HTTP surface (§11.2, §12.1, §17 P1). Orbit's own Google sign-in and sessions, the
 * sync endpoints the SPA fills its Dexie cache from, and account export/deletion. All JSON; CORS for Orbit's
 * origins; rate limits per IP and per signed-in user. Every route except /auth/google/*, /auth/session,
 * /auth/refresh and /client-error needs an Orbit access token, and every one of those outside FREE_ROUTES a
 * membership (402 `membership_required` without one). Missing secrets → 503 with
 * `x-orbit-connector: unconfigured`. POST /client-error (clientError.ts) takes a browser's crash report without a
 * session, tightly limited per IP, always answers 204, and becomes one `kind: 'client_error'` log line. The Chrome
 * extension's routes (/extension/*, routes/extension.ts) take its own token instead of a session, and a call from its
 * origin is let in there and nowhere else.
 * Kept free of Deno APIs: main.ts wires the environment.
 */
import type { OptionalSource } from '@orbit/core/sources';
import type { JWTVerifyGetKey } from 'jose';
import { behindOf } from '../_shared/behind.ts';
import { sha256Hex } from '../_shared/crypto.ts';
import type { Db } from '../_shared/db.ts';
import { checkExtensionToken, extensionBearer, extensionOrigin } from '../_shared/extension.ts';
import type { GoogleConfig } from '../_shared/google.ts';
import {
  badRequest,
  corsHeaders,
  errorResponse,
  type Headers_,
  HttpError,
  json,
  type Logger,
  notFound,
  originPolicy,
  preflight,
  readJson,
  requestId,
  silentLogger,
  unauthorized,
  unconfigured,
} from '../_shared/http.ts';
import { MEMBERSHIP_REQUIRED } from '../_shared/membership.ts';
import { notifyStatusOf, type Secret } from '../_shared/notifyStatus.ts';
import { clientIp } from '../_shared/origins.ts';
import { ipBuckets, memoryTake, sqlTake, type Take, userBuckets } from '../_shared/ratelimit.ts';
import type { RoleSources } from '../_shared/roles/contracts.ts';
import { type AgentConfig, makeServices, type Services } from '../_shared/services.ts';
import { checkSession, type SessionConfig, sessionSecretUsable, verifyBearer } from '../_shared/session.ts';
import type { XConfig } from '../_shared/social/x/config.ts';
import type { ZoomEnv } from '../_shared/zoom.ts';
import { accountDelete, accountExport } from './account.ts';
import { googleCallback, logout, me, refresh, session } from './auth.ts';
import {
  CLIENT_ERROR_MAX_BYTES,
  CLIENT_ERROR_PER_DAY,
  CLIENT_ERROR_PER_MINUTE,
  type ClientErrorReport,
  parseClientError,
  readCapped,
} from './clientError.ts';
import { adminPatternRoute, adminRoutes } from './routes/admin.ts';
import { bountyChatRoutes } from './routes/bountyChats.ts';
import { cadenceRoutes } from './routes/cadence.ts';
import { calendarRoutes } from './routes/calendar.ts';
import { callRoutes } from './routes/calls.ts';
import { chatFeedbackRoutes } from './routes/chatFeedback.ts';
import { commentsRoutes } from './routes/comments.ts';
import { communityRoutes } from './routes/community.ts';
import { composioSignInRoutes } from './routes/composioSignIn.ts';
import { connectRoutes } from './routes/connect.ts';
import { discoverRoutes } from './routes/discover.ts';
import { draftRoutes } from './routes/drafts.ts';
import { extensionRoutes } from './routes/extension.ts';
import { feedbackRoutes } from './routes/feedback.ts';
import { friendPatternRoute, friendRoutes } from './routes/friends.ts';
import { friendDiscoverRoutes } from './routes/friendsDiscover.ts';
import { goalRoutes } from './routes/goals.ts';
import { GOOGLE_ACCOUNT_ROUTES } from './routes/googleAccounts.ts';
import { googleConnectRoutes } from './routes/googleConnect.ts';
import { groupRoutes } from './routes/groups.ts';
import { historyRoutes } from './routes/history.ts';
import { inboxRoutes } from './routes/inbox.ts';
import { INTEGRATION_ROUTES } from './routes/integrations.ts';
import { isMember, membershipRoutes } from './routes/membership.ts';
import { memoryRoutes } from './routes/memory.ts';
import { mergeRoutes } from './routes/merges.ts';
import { messageRoutes } from './routes/messages.ts';
import { outreachRoutes } from './routes/outreach.ts';
import { overviewRoutes } from './routes/overview.ts';
import { pathRoutes } from './routes/paths.ts';
import { replyRoutes } from './routes/replies.ts';
import { researchRoutes } from './routes/research.ts';
import { rolesRoutes } from './routes/roles.ts';
import { scoreRoutes } from './routes/scores.ts';
import { searchRoutes } from './routes/search.ts';
import { settingsRoutes } from './routes/settings.ts';
import { socialPatternRoute, socialRoutes } from './routes/social.ts';
import { sourceRoutes } from './routes/source.ts';
import { sourcesPatternRoute, sourcesRoutes } from './routes/sources.ts';
import { textsRoutes } from './routes/texts.ts';
import { voiceRoutes } from './routes/voice.ts';
import { warmupRoutes } from './routes/warmups.ts';
import { xRoutes } from './routes/x.ts';
import { syncPull, syncPush, syncStatus } from './sync.ts';

export const DEFAULT_APP_URL = 'https://tryorbit.today';

export interface ApiEnv {
  googleClientId?: string;
  googleClientSecret?: string;
  /** defaults to <SUPABASE_URL>/functions/v1/orbit-api/auth/google/callback; ORBIT_GOOGLE_REDIRECT_URI (a function secret or
   *  orbit_private.secrets) moves it to the site page that passes sign-in on (apps/web/public/auth/google/callback) */
  googleRedirectUri?: string;
  sessionSecret?: string;
  /** where the SPA lives; sign-in finishes at <app>/auth/done */
  appUrl?: string;
  unipileKey?: string;
  unipileBase?: string;
  /** ORBIT_UNIPILE_WEBHOOK_SECRET when set as an environment variable (else read from Vault) */
  unipileWebhookSecret?: string;
  /** <SUPABASE_URL>/functions/v1, for the URLs providers call back (Unipile's notify_url) */
  functionsUrl?: string;
  /** what orbit-connectors signs account tokens with (SUPABASE_SERVICE_ROLE_KEY), for /linkedin/reader */
  connectorsSigningKey?: string;
  /** ORBIT_OWNER_ID: the one account that may read /admin/costs (plan 34 E3) */
  ownerId?: string;
  /** ORBIT_CONNECT_URL: where the connector for other assistants runs; https://mcp.tryorbit.today when unset */
  connectUrl?: string;
  /** the project's address and its public key, for the browser's live channel (sync.ts); unset leaves it to the poll */
  liveUrl?: string;
  liveKey?: string;
  /** plan 43 §5: X's app, limits and the owner's switch (ORBIT_X_*, ORBIT_EXTRA_SOURCES) */
  x?: XConfig;
  /**
   * Zoom's app (ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET, ZOOM_REDIRECT_URI as function secrets); a key missing here is read
   * from orbit_private.secrets when a Zoom route runs (_shared/zoom.ts zoomKeys)
   */
  zoom?: ZoomEnv;
  /** ORBIT_EXTRA_SOURCES (plan 43 §3.1), read once at cold start: the optional sources the owner offers */
  extraSources?: OptionalSource[];
  /** ORBIT_FEATURES (plan 44 §9.4), read once at cold start: features offered whatever the owner's switch says */
  features?: string[];
  /**
   * ORBIT_WAIVER_CODE_HASH: the codes that waive the membership fee, as "<salt>:<hmac>" entries (routes/membership.ts).
   * Unset here, the Vault entry orbit_waiver_code_hash is read; with neither, no code is accepted.
   */
  waiverCodeHash?: string;
  /** Stripe's key, used only to make the membership's checkout page (routes/membership.ts); unset, the app uses the plan's link */
  stripeKey?: string;
  /** ORBIT_FREE_TIER=1: a student without a membership also gets the routes that cost nothing (FREE_TIER_ROUTES) */
  freeTier?: boolean;
  /** ORBIT_EXTENSION_READER: how the Chrome extension's reader paces itself, as JSON (_shared/extension.ts); unset, the
   *  value stored in orbit_private.secrets is read */
  extensionReader?: string;
}

export interface ApiLimits {
  ipPerMinute: number;
  userPerMinute: number;
  userPerDay: number;
}
export const DEFAULT_LIMITS: ApiLimits = { ipPerMinute: 120, userPerMinute: 240, userPerDay: 20_000 };

export interface ApiDeps {
  env: ApiEnv;
  /** undefined when SUPABASE_DB_URL is not available: every route is unconfigured */
  db: Db | undefined;
  fetch?: typeof fetch;
  /** Google's JWKS (tests pass a local set) */
  jwks?: JWTVerifyGetKey;
  now?: () => Date;
  take?: Take;
  /**
   * How long a session and a membership found good are taken as good without asking the database again (ms); unset asks
   * every time. A no is never remembered.
   */
  rememberMs?: number;
  limits?: ApiLimits;
  log?: Logger;
  /** salt for hashed IPs and user ids in counters and logs */
  salt?: string;
  /** how far behind "now" /sync/pull reads, so rows from transactions still committing are not skipped */
  pullLagMs?: number;
  /** provider keys and test fakes for the agent routes (goals … cadence); Google and Unipile default from env */
  agent?: AgentConfig;
  /**
   * reads the Unipile key and base again (a function secret, or the value stored in orbit_private.secrets), for
   * when they were missing at cold start: one stored later is picked up without waiting for a new isolate
   */
  refreshProviderSecrets?: () => Promise<Pick<ApiEnv, 'unipileKey' | 'unipileBase'>>;
  /** plan 44: where roles come from (tests pass fakes); the source side's by default */
  roleSources?: RoleSources;
  /** a provider key by name (orbit-notify's own lookup), for the ways a student can be told; unset is none */
  secret?: Secret;
  /** EdgeRuntime.waitUntil: work that carries on after the answer has gone (Roles reads); absent in tests */
  waitUntil?: (p: Promise<unknown>) => void;
}

/** The values that are set: an undefined one never overwrites a value from somewhere else. */
const defined = <T extends object>(o: T | undefined): Partial<T> =>
  Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined)) as Partial<T>;

/** How often a missing provider secret is looked up again. */
const SECRET_RETRY_MS = 60_000;

/** What a route handler gets. */
export interface Ctx {
  req: Request;
  url: URL;
  db: Db;
  env: Required<Pick<ApiEnv, 'appUrl'>> & ApiEnv;
  session: SessionConfig;
  google: GoogleConfig | undefined;
  fetch: typeof fetch;
  now: () => Date;
  requestId: string;
  pullLagMs: number;
  /** set once the caller is authenticated */
  userId?: string;
  sessionId?: string;
  /** the signed-in user's hashed id, as the rate limit counters key it (set with userId) */
  who?: string;
  /** the caller's network, hashed, as the rate limit counters key it */
  visitor?: string;
  /** the Chrome extension's token this request came with (set with userId on an /extension/* route) */
  extensionTokenId?: string;
  /**
   * The student has no membership and is here on a route that is free to them: nothing it does may cost money (no
   * Unipile, no model, no mail through a provider). Not set where a membership was not asked about (FREE_ROUTES).
   */
  unpaid?: boolean;
  /** the rate limit counters, for a route that counts more than the request itself (POST /messages/fill) */
  take: Take;
  /** the agent services (Claude, providers, Google tokens, embeddings, queue), built on first use */
  services: () => Services;
  /** the optional sources the owner offers (ORBIT_EXTRA_SOURCES, plan 43 §3.1); empty by default */
  offered: OptionalSource[];
  /** plan 44: where roles come from, when not the source side's own (tests) */
  roleSources?: RoleSources;
  /** a provider key by name */
  secret: Secret;
  /** work that carries on after the answer has gone, when the runtime allows it */
  waitUntil?: (p: Promise<unknown>) => void;
}

type Handler = (ctx: Ctx) => Promise<Response>;

export interface Route {
  method: 'GET' | 'POST' | 'GET|POST' | 'DELETE' | 'PUT';
  /**
   * true: the student's session. 'extension': the Chrome extension's own token and nothing else. 'either': one or the
   * other. false: nobody signed in.
   */
  auth: boolean | 'extension' | 'either';
  google?: boolean;
  run: Handler;
}

/** Every fixed route. The connector (apps/mcp) runs some of these for a student whose sign-in it has checked. */
export const ROUTES: Record<string, Route> = {
  ...composioSignInRoutes,
  '/auth/google/callback': { method: 'GET', auth: false, google: true, run: googleCallback },
  '/auth/session': { method: 'POST', auth: false, run: session },
  '/auth/refresh': { method: 'POST', auth: false, run: refresh },
  '/auth/logout': { method: 'POST', auth: true, run: logout },
  '/auth/me': { method: 'GET', auth: true, run: me },
  '/open': { method: 'POST', auth: true, run: openOrbit },
  '/notify/status': { method: 'POST', auth: true, run: notifyStatus },
  '/sync/status': { method: 'GET|POST', auth: true, run: syncStatus },
  '/sync/pull': { method: 'POST', auth: true, run: syncPull },
  '/sync/push': { method: 'POST', auth: true, run: syncPush },
  '/account/export': { method: 'POST', auth: true, run: accountExport },
  '/account/delete': { method: 'POST', auth: true, run: accountDelete },
  ...INTEGRATION_ROUTES,
  // several Google accounts per student: add (consent screen) and disconnect
  ...GOOGLE_ACCOUNT_ROUTES,
  // mail and calendar through Composio, for a student the owner's switch shows it to
  ...googleConnectRoutes,
  ...goalRoutes,
  ...scoreRoutes,
  ...historyRoutes,
  // People, "Merged for you": the merges Orbit made on its own, and taking one back
  ...mergeRoutes,
  ...messageRoutes,
  ...researchRoutes,
  ...sourceRoutes,
  ...discoverRoutes,
  ...pathRoutes,
  ...draftRoutes,
  ...outreachRoutes,
  ...replyRoutes,
  ...inboxRoutes,
  ...calendarRoutes,
  ...searchRoutes,
  ...memoryRoutes,
  ...settingsRoutes,
  ...cadenceRoutes,
  ...friendRoutes,
  ...friendDiscoverRoutes,
  ...groupRoutes,
  ...communityRoutes,
  ...bountyChatRoutes,
  ...voiceRoutes,
  // the thumbs under a chat answer
  ...chatFeedbackRoutes,
  ...feedbackRoutes,
  ...overviewRoutes,
  ...adminRoutes,
  ...xRoutes,
  // Zoom and Google Meet: notes from the call, and Zoom meetings for booked calls
  ...callRoutes,
  ...socialRoutes,
  // plan 43: the optional sources' switches (PUT /sources/:source is matched by pattern) and texts' day counts
  ...sourcesRoutes,
  ...textsRoutes,
  // plan 44: Roles for you, behind the owner's feature switch
  ...rolesRoutes,
  ...commentsRoutes,
  ...membershipRoutes,
  ...warmupRoutes,
  // Orbit inside other assistants: the connect page, the connected apps, the page that approves a send
  ...connectRoutes,
  // the Chrome extension: its own sign-in, the import it sends, and the ways in to the profile on screen
  ...extensionRoutes,
};

/**
 * What a signed-in student without a membership may still do (trust T1): sign in and out, set up (About you and
 * goals come before the pay step), keep their own data in sync, pay or use a code, change the settings around paying,
 * see and switch off what is connected, and export or delete their account. Every other signed-in route is a paid
 * feature and answers 402 `membership_required` until they are a member (routes/membership.ts isMember: a paid,
 * code or grandfathered membership not taken back, or the owner). A new route is paid unless it is listed here.
 */
export const FREE_ROUTES: ReadonlySet<string> = new Set([
  '/auth/logout',
  '/auth/me',
  // each read inside it keeps its own rule
  '/open',
  '/sync/status',
  '/sync/pull',
  '/sync/push',
  '/account/export',
  '/account/delete',
  '/membership',
  '/membership/checkout',
  '/membership/code',
  // what they think of the app, said by anyone signed in
  '/feedback',
  '/settings/profile',
  '/settings/pause',
  '/goals/list',
  '/goals/upsert',
  '/goals/archive',
  '/sources',
  '/linkedin/status',
  '/zoom/status',
  '/zoom/disconnect',
  '/meet/status',
  '/meet/disconnect',
  '/instagram/status',
  '/instagram/disconnect',
  '/x/status',
  '/x/disconnect',
  '/google/accounts/disconnect',
  '/memory/list',
  '/memory/forget',
  '/friends/end',
  '/friends/block',
  '/friends/unblock',
  // seeing who asks to connect, saying no and ending it; saying yes checks the membership itself (routes/connect.ts)
  '/connect/request',
  '/connect/decide',
  '/connect/apps',
  '/connect/apps/disconnect',
  '/connect/sends/get',
  '/connect/sends/edit',
  '/connect/sends/cancel',
  // the Chrome extension: connecting it, taking out what it brought, and what a remove leaves
  '/extension/pair',
  '/extension/remove',
  '/extension/keep',
]);

/**
 * What the app asks as it opens, answered by one request (plan 56): POST /open {asks: {route: body}} →
 * {answers: {route: {status, body}}}. Only these plain reads; anything else asked for is left out of the answer, and the
 * browser asks it by itself. Each runs its own handler under its own rules: a paid read answers 402 to someone without a
 * membership, and one that fails fails alone.
 */
export const OPEN_READS = [
  '/auth/me',
  '/sync/status',
  '/notify/status',
  '/replies/list',
  '/linkedin/status',
  '/zoom/status',
  '/meet/status',
] as const;

async function openOrbit(ctx: Ctx): Promise<Response> {
  const { asks } = (await readJson(ctx.req, { optional: true })) as { asks?: unknown };
  if (!asks || typeof asks !== 'object' || Array.isArray(asks)) throw badRequest('asks is required');
  const wanted = OPEN_READS.filter((r) => Object.hasOwn(asks, r));
  const member = wanted.every(freeRoute) ? undefined : isMember(ctx, ctx.userId!);
  const answers = await Promise.all(
    wanted.map(async (path) => {
      const res = await (async () => {
        if (!freeRoute(path) && !(await member))
          throw new HttpError(402, 'membership_required', MEMBERSHIP_REQUIRED);
        const post = ROUTES[path]!.method.includes('POST');
        const body = post ? JSON.stringify((asks as Record<string, unknown>)[path] ?? {}) : undefined;
        const headers = { 'content-type': 'application/json' };
        const req = new Request(ctx.req.url, { method: post ? 'POST' : 'GET', headers, body });
        return ROUTES[path]!.run({ ...ctx, req });
      })().catch((e) => {
        // what a request of its own would have logged as an exception
        if (!(e instanceof HttpError))
          console.error(
            JSON.stringify({
              fn: 'orbit-api',
              route: `/open${path}`,
              error: e instanceof Error ? e.name : 'error',
            }),
          );
        return errorResponse(e, {});
      });
      return [path, { status: res.status, body: await res.json().catch(() => ({})) }] as const;
    }),
  );
  return json(200, { answers: Object.fromEntries(answers) });
}

/** POST /notify/status here as well as in orbit-notify, for /open: the same rows, the same answer. */
async function notifyStatus(ctx: Ctx): Promise<Response> {
  return json(200, await notifyStatusOf(ctx.secret, ctx.db, ctx.userId!));
}

/** Whether a signed-in route is free (FREE_ROUTES, and PUT /sources/:source, which switches a source off). */
export function freeRoute(path: string): boolean {
  return FREE_ROUTES.has(path) || path.startsWith('/sources/');
}

/**
 * What the free tier adds (ORBIT_FREE_TIER; off, these stay paid): friends, and searching the people Orbit already has.
 * Each of these reads and writes Orbit's own database only. The three that could do more for a member know the student
 * has not paid (ctx.unpaid): an invite is a link to pass on rather than a message or an email Orbit sends, and an ask
 * stays in Orbit rather than going out on LinkedIn too. Anything that calls LinkedIn, a model or a paid source is left
 * out: /friends/asks/send, /search/lookup, /search/read, /linkedin/search, /source/search, /paths/find.
 */
export const FREE_TIER_ROUTES: ReadonlySet<string> = new Set([
  '/friends',
  '/friends/invite',
  '/friends/accept',
  '/friends/decline',
  '/friends/settings',
  '/friends/preview',
  '/friends/shares',
  '/friends/network',
  '/friends/find',
  '/friends/routes',
  '/friends/asks',
  '/friends/asks/respond',
  '/friends/suggest',
  '/friends/search',
  '/friends/request',
  '/friends/link',
  '/companies/facts',
  '/search/facets',
  '/search/labels',
  '/search/profiles',
]);

/** Whether the free tier opens this route (the two friends routes with an id in them included). */
export function freeTierRoute(path: string): boolean {
  return (
    FREE_TIER_ROUTES.has(path) ||
    /^\/friends\/shares\/[0-9a-f-]{36}$/i.test(path) ||
    /^\/friends\/asks\/[0-9a-f-]{36}\/respond$/i.test(path)
  );
}

/** What a paid route says to someone without a membership; the app sends them to the pay step. */
export { MEMBERSHIP_REQUIRED };

/** The secrets a route needs that are not set. */
export function missingSecrets(deps: ApiDeps, google: boolean): string[] {
  const m: string[] = [];
  if (!deps.db) m.push('SUPABASE_DB_URL');
  if (!sessionSecretUsable(deps.env.sessionSecret)) m.push('ORBIT_SESSION_SECRET');
  if (google) {
    if (!deps.env.googleClientId) m.push('ORBIT_GOOGLE_CLIENT_ID');
    if (!deps.env.googleClientSecret) m.push('ORBIT_GOOGLE_CLIENT_SECRET');
    if (!deps.env.googleRedirectUri) m.push('ORBIT_GOOGLE_REDIRECT_URI');
  }
  return m;
}

export function makeApiHandler(deps: ApiDeps): (req: Request) => Promise<Response> {
  const now = deps.now ?? (() => new Date());
  const doFetch = deps.fetch ?? fetch;
  const log = deps.log ?? silentLogger;
  const limits = deps.limits ?? DEFAULT_LIMITS;
  const salt = deps.salt ?? 'orbit';
  const appUrl = (deps.env.appUrl || DEFAULT_APP_URL).replace(/\/+$/, '');
  const origins = originPolicy(appUrl);
  const rememberMs = deps.rememberMs ?? 0;
  const goodSessions = new Map<string, number>();
  const goodMembers = new Map<string, number>();
  /** who went over a limit, and until when their requests wait for the count */
  const refusals = new Map<string, number>();
  const take = deps.take ?? (deps.db ? sqlTake(deps.db) : memoryTake(() => now().getTime()));
  const google: GoogleConfig | undefined =
    deps.env.googleClientId && deps.env.googleClientSecret && deps.env.googleRedirectUri
      ? {
          clientId: deps.env.googleClientId,
          clientSecret: deps.env.googleClientSecret,
          redirectUri: deps.env.googleRedirectUri,
          fetch: doFetch,
          jwks: deps.jwks,
          now,
        }
      : undefined;
  const agent: AgentConfig = {
    ...deps.agent,
    fetch: deps.agent?.fetch ?? deps.fetch,
    env: {
      googleClientId: deps.env.googleClientId,
      googleClientSecret: deps.env.googleClientSecret,
      googleRedirectUri: deps.env.googleRedirectUri,
      unipileKey: deps.env.unipileKey,
      unipileBase: deps.env.unipileBase,
      ...(deps.env.extraSources ? { extraSources: deps.env.extraSources } : {}),
      ...(deps.env.x ? { x: deps.env.x } : {}),
      ...(deps.env.zoom ? { zoom: deps.env.zoom } : {}),
      ...defined(deps.agent?.env),
    },
  };
  // plan 43 §3.1: the owner's list, read once; empty unless ORBIT_EXTRA_SOURCES names something
  const offered = [...(agent.env.extraSources ?? [])];
  let secretsTriedAt = 0;
  async function providerSecrets() {
    if ((deps.env.unipileKey && deps.env.unipileBase) || !deps.refreshProviderSecrets) return;
    if (Date.now() - secretsTriedAt < SECRET_RETRY_MS) return;
    secretsTriedAt = Date.now();
    const fresh = defined(await deps.refreshProviderSecrets().catch(() => undefined));
    Object.assign(deps.env, fresh);
    Object.assign(agent.env ?? {}, fresh);
  }

  return async (req) => {
    const started = Date.now();
    const rid = requestId(req);
    const url = new URL(req.url);
    const path = url.pathname.replace(/^.*\/orbit-api(?=\/|$)/, '') || '/';
    const origin = req.headers.get('origin');
    // Orbit's Chrome extension calls its own routes and no others
    const allowedOrigin =
      !!origin && (origins(origin) || (path.startsWith('/extension/') && extensionOrigin(origin)));
    const h: Headers_ = { ...corsHeaders(origin, allowedOrigin), 'x-request-id': rid };
    let userId: string | undefined;
    // a browser's crash report this request carried (POST /client-error), for the request's one log line
    let reported: ClientErrorReport | undefined;
    let res: Response;
    try {
      res = await route();
    } catch (e) {
      res = errorResponse(e, h);
      if (!(e instanceof HttpError))
        await log.log({
          fn: 'orbit-api',
          route: path,
          request_id: rid,
          status: 'exception',
          duration_ms: 0,
          error: e instanceof Error ? e.name : 'error',
          // where it broke, and the engine's own words for range and type errors (never the request's data)
          error_message:
            e instanceof RangeError || e instanceof TypeError ? e.message.slice(0, 160) : undefined,
          error_at:
            e instanceof Error
              ? (e.stack ?? '')
                  .split('\n')
                  .slice(1, 4)
                  .map((l) => l.trim().replace(/https?:\/\/\S+\//, ''))
                  .join(' | ')
                  .slice(0, 400)
              : undefined,
          userId,
        });
    }
    await log.log({
      fn: 'orbit-api',
      route: path,
      request_id: rid,
      status: res.status,
      duration_ms: Date.now() - started,
      userId,
      ...(reported ? { kind: 'client_error', client: reported } : {}),
    });
    return res;

    async function route(): Promise<Response> {
      if (req.method === 'OPTIONS') {
        if (!allowedOrigin) return new Response(null, { status: 403, headers: h });
        return preflight(req, h, 'GET, POST, PUT, DELETE, OPTIONS');
      }
      // browsers send Origin on fetches; other callers (curl, server code) send none and rely on their token
      if (origin && !allowedOrigin) throw new HttpError(403, 'forbidden', 'origin not allowed');
      // a browser's crash report: no session, no database needed, and never an error back (clientError.ts)
      if (path === '/client-error') {
        if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'POST');
        return clientError();
      }
      // the fixed table first; the few routes with an id in the path (plan 29: /friends/shares/:id,
      // /friends/asks/:id/respond) are matched by pattern
      const r =
        ROUTES[path] ??
        friendPatternRoute(path) ??
        socialPatternRoute(path) ??
        sourcesPatternRoute(path) ??
        adminPatternRoute(path);
      if (!r) throw notFound();
      if (!r.method.split('|').includes(req.method)) throw new HttpError(405, 'method_not_allowed', r.method);
      await providerSecrets();
      const missing = missingSecrets(deps, !!r.google);
      if (missing.length) return unconfigured(h, missing);
      const db = deps.db!;

      const visitor = (await sha256Hex(`${salt}:${clientIp(req)}`)).slice(0, 32);
      const ipLimit = ipBuckets('api', visitor, now(), limits.ipPerMinute);

      let services: Services | undefined;
      const ctx: Ctx = {
        req,
        url,
        db,
        env: { ...deps.env, appUrl },
        session: { secret: deps.env.sessionSecret!, now },
        google,
        fetch: doFetch,
        now,
        requestId: rid,
        // longer than one of a push's transactions takes (sync.ts TOGETHER)
        pullLagMs: deps.pullLagMs ?? 5000,
        services: () => (services ??= makeServices(agent, { db, now, behind: behindOf(deps.waitUntil) })),
        take,
        visitor,
        offered,
        secret: deps.secret ?? (async () => undefined),
        ...(deps.roleSources ? { roleSources: deps.roleSources } : {}),
        ...(deps.waitUntil ? { waitUntil: deps.waitUntil } : {}),
      };
      const extensionToken =
        r.auth === 'extension' || r.auth === 'either'
          ? extensionBearer(req.headers.get('authorization'))
          : undefined;
      if (r.auth === 'extension' || extensionToken) {
        // the extension's own token, which no other route reads; a session is not one. A bad one counts against the IP
        const holder = extensionToken ? await checkExtensionToken(db, extensionToken, now()) : undefined;
        if (!holder) {
          await limit(ipLimit);
          throw unauthorized('connect the extension again');
        }
        ctx.userId = userId = holder.userId;
        ctx.extensionTokenId = holder.tokenId;
        ctx.who = (await sha256Hex(`${salt}:${holder.userId}`)).slice(0, 32);
        // free for everyone signed in, but someone without a membership is never spent on
        const [, member] = await Promise.all([
          limit(
            userBuckets('api', ctx.who, now(), {
              perMinute: limits.userPerMinute,
              perDay: limits.userPerDay,
            }),
          ),
          isMember(ctx, holder.userId),
        ]);
        ctx.unpaid = !member;
      } else if (r.auth) {
        // the token's signature is checked here, without the database; a bad one still counts against the IP
        const claims = await verifyBearer(ctx.session, req.headers.get('authorization')).catch(async (e) => {
          await limit(ipLimit);
          throw e;
        });
        ctx.userId = userId = claims.userId;
        ctx.sessionId = claims.sessionId;
        const who = (await sha256Hex(`${salt}:${claims.userId}`)).slice(0, 32);
        ctx.who = who;
        // then the session check, one write for every rate limit and, for a paid route, the membership go out
        // together: one round trip, not four. A session or a membership this instance found good moments ago is not
        // asked about again (deps.rememberMs), and then the limits are counted beside the request, not before it
        const at = now().getTime();
        const fresh = (m: Map<string, number>, k: string) => at - (m.get(k) ?? -Infinity) < rememberMs;
        const knownSession = fresh(goodSessions, claims.sessionId);
        // counted by the student alone, never by their network: a whole campus can share one address
        const counted = limit(
          userBuckets('api', who, now(), { perMinute: limits.userPerMinute, perDay: limits.userPerDay }),
        );
        const refused = refusals.get(who);
        if (knownSession && !(refused && refused > at)) {
          // over the limit: the next requests of this minute wait for their count, and are refused by it
          const later = counted.catch(() => void refusals.set(who, at + 60_000));
          deps.waitUntil?.(later);
        }
        const [, , member] = await Promise.all([
          knownSession || checkSession(db, ctx.session, claims),
          knownSession && !(refused && refused > at) ? undefined : counted,
          freeRoute(path) || fresh(goodMembers, claims.userId) || isMember(ctx, claims.userId),
        ]);
        if (rememberMs) {
          for (const m of [goodSessions, goodMembers, refusals]) if (m.size > 5000) m.clear();
          if (!knownSession) goodSessions.set(claims.sessionId, at);
          if (member && !freeRoute(path) && !fresh(goodMembers, claims.userId))
            goodMembers.set(claims.userId, at);
          // signing out and deleting the account end the session here at once
          if (path === '/auth/logout' || path === '/account/delete') goodSessions.delete(claims.sessionId);
        }
        if (!member) {
          if (!deps.env.freeTier || !freeTierRoute(path))
            throw new HttpError(402, 'membership_required', MEMBERSHIP_REQUIRED);
          ctx.unpaid = true;
        }
      } else await limit(ipLimit);
      const out = await r.run(ctx);
      // route handlers return bare responses; add CORS and the request id to each
      const headers = new Headers(out.headers);
      for (const [k, v] of Object.entries(h)) if (!headers.has(k)) headers.set(k, v);
      return new Response(out.body, { status: out.status, headers });
    }

    /**
     * POST /client-error: counted against the caller's network first (a tight minute and day of its own), then read,
     * cut and scrubbed. Whatever happens the answer is 204 with nothing in it; only a report that was accepted is
     * kept, as this request's log line.
     */
    async function clientError(): Promise<Response> {
      const done = new Response(null, { status: 204, headers: h });
      try {
        const declared = Number(req.headers.get('content-length') ?? '0');
        if (declared > CLIENT_ERROR_MAX_BYTES) return done;
        const visitor = (await sha256Hex(`${salt}:${clientIp(req)}`)).slice(0, 32);
        const verdict = await take(
          ipBuckets('clienterr', visitor, now(), CLIENT_ERROR_PER_MINUTE, CLIENT_ERROR_PER_DAY),
        );
        if (!verdict.allowed) return done;
        const raw = await readCapped(req);
        if (raw !== undefined) reported = parseClientError(raw, req.headers.get('user-agent'));
      } catch {
        reported = undefined;
      }
      return done;
    }

    async function limit(bs: ReturnType<typeof ipBuckets>) {
      let verdict: { allowed: boolean; over?: string };
      try {
        verdict = await take(bs);
      } catch {
        throw new HttpError(503, 'unavailable', 'unavailable right now');
      }
      if (!verdict.allowed) {
        const minute = verdict.over?.includes(':min:') ?? false;
        throw new HttpError(
          429,
          'rate_limited',
          minute ? 'too many requests, try again shortly' : "today's limit reached",
          {
            'x-orbit-limit': minute ? 'minute' : 'day',
            ...(minute ? { 'retry-after': '30' } : {}),
          },
        );
      }
    }
  };
}
