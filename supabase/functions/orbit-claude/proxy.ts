/**
 * Orbit's shared Claude access: a thin proxy in front of the Messages API so visitors without their own key can use
 * the chat. The key stays on the server (a function secret, or the project's private schema). Every request is
 * checked before it is forwarded:
 *
 * - only POST /v1/messages, from Orbit's own origins
 * - only Orbit's chat model (and its refusal fallback), only Orbit's betas, max_tokens capped
 * - only client tools (deferred or not) plus Claude's own web search (at most five searches a request) and the BM25
 *   tool search that loads deferred tools; no other server tools, MCP servers or containers
 * - a body size cap, and request counters per visitor (hashed IP) per minute and per day, plus a global daily cap
 * - a dollar cap per user per day (ORBIT_USER_CAP_USD, $3 by default, the UTC day): each answer's tokens are priced as
 *   they stream past and added to the user's total for the day; once it reaches the cap the proxy answers 429
 *   `x-orbit-limit: budget` until the next day. A signed-in user's spend is also added to their lifetime total
 *   (`user:<uuid>`), the one the server's own caps read.
 *   The user is the signed-in account when the browser sends a valid Orbit session (`x-orbit-session`), else the
 *   browser's own id (`x-orbit-client`), else the hashed IP.
 * - a small pool of their own for callers without a signed-in session (launch audit item 12): everyone who is not
 *   signed in shares ORBIT_ANON_DAILY_USD a day ($3 by default) and ORBIT_LIMIT_ANON_GLOBAL_PER_DAY requests a day
 *   (20,000 by default), on top of the per-network limits. When either is used up they are told to sign in, and
 *   signed-in students carry on: the day's total across everyone can no longer be spent from outside an account
 * - a switch: when the `anthropic` row of orbit_private.provider_switches is off the proxy answers 503
 *   `x-orbit-limit: unconfigured` until it is on again (read every five minutes)
 * - one usage row per answer (tokens, cache reads and writes, web searches, the turn's iteration from
 *   `x-orbit-iterations`) in orbit_private.claude_usage, so the cache hit rate and the shape of a turn are measured
 *
 * - a call type in `x-orbit-call`: the chat (no header, or `chat`) as above; `memory` (reading what the student said
 *   after a chat turn) and `resume` (reading their resume) are structured-output calls with one message, no tools, no
 *   thinking, a small max_tokens and body, counted in the same minute, day and global counters as the chat and in a
 *   daily counter of their own (resumes 5 a day, memory reads 200, until raised); over that one the proxy answers 429
 *   `x-orbit-limit: call`, which leaves the chat alone. `smalltalk` is the chat's fast path for a greeting or a thanks:
 *   the light model only, no tools, no thinking, a few short messages and a short answer
 * - `GET .../warm`: wakes the function and loads its cached settings while the student is still typing, so the first
 *   message does not wait for them; it answers 204 and calls nothing upstream
 *
 * - a membership: a signed-in student without one (no payment, no code, or one a refund took back) is answered 402
 *   `x-orbit-limit: membership` (`membership_required`) and nothing is forwarded (`member`, _shared/membership.ts)
 *
 * Responses, including the SSE stream, pass through unchanged. Kept free of Deno APIs so it runs under Node tests.
 */

import { MEMBERSHIP_REQUIRED, type MemberLookup, verifyOrbitSession } from '../_shared/membership.ts';
import { clientIp, defaultOrigins } from '../_shared/origins.ts';
import { costUsd, PRICES, type Usage, WEB_SEARCH_USD } from '../_shared/prices.ts';

export { clientIp, defaultOrigins, verifyOrbitSession };

export const UPSTREAM = 'https://api.anthropic.com/v1/messages';
/**
 * The chat's model, and the one before it: a page loaded before a model change keeps working until it is reloaded.
 * Each is priced by its own row of _shared/prices.ts.
 */
export const ALLOWED_MODELS = new Set(['claude-sonnet-5-6', 'claude-opus-5-5']);
/** The light model the background reads (memory, resume) may use; the chat itself never does. */
export const LIGHT_MODELS = new Set(['claude-haiku-5-5']);
/** Where a declined request may be answered instead: Sonnet 5.6 falls back to Sonnet 5.5, Opus 5.5 to Opus 5. */
export const ALLOWED_FALLBACKS = new Set(['claude-sonnet-5-5', 'claude-opus-5']);
export const ALLOWED_BETAS = new Set([
  'compact-2026-01-12',
  'server-side-fallback-2026-06-01',
  'thinking-display-updates-2026-08-18',
  'thinking-binding-controls-2026-08-01',
  // plan 37: Smart, Quick and Auto set the level per message without a cache reset
  'mid-conversation-output-config-2026-07-01',
]);
export const MAX_TOKENS = 16_000;
export const MAX_BODY_BYTES = 1_500_000;

/** The kinds of call the proxy forwards: the chat, and small structured reads. */
export type CallType = 'chat' | 'memory' | 'resume' | 'rapport' | 'judge' | 'style' | 'smalltalk';
export const CALL_TYPES: readonly CallType[] = [
  'chat',
  'memory',
  'resume',
  'rapport',
  'judge',
  'style',
  'smalltalk',
];
/** Per call type: the largest max_tokens and request body allowed (the chat keeps MAX_TOKENS and MAX_BODY_BYTES). */
export const CALL_LIMITS: Record<Exclude<CallType, 'chat'>, { maxTokens: number; maxBytes: number }> = {
  memory: { maxTokens: 1024, maxBytes: 60_000 },
  resume: { maxTokens: 8192, maxBytes: 200_000 },
  // how warm one reply reads (plan 27): the reply and the student's message it answers
  rapport: { maxTokens: 300, maxBytes: 24_000 },
  // network search (plan 32 §6.6): whether up to a dozen people meet an ask, with the words it rests on
  judge: { maxTokens: 2048, maxBytes: 60_000 },
  // Writing style: the example message written again the way the student asked, and what to remember from it
  // (the model thinks a little first, and that counts)
  style: { maxTokens: 3000, maxBytes: 40_000 },
  // the chat's fast path for small talk: the student's context, a few recent lines and a one or two sentence answer
  smalltalk: { maxTokens: 400, maxBytes: 40_000 },
};
/** The most messages a small-talk call may carry: the last few lines of the conversation and the student's own. */
export const SMALLTALK_MAX_MESSAGES = 13;

export interface Limits {
  perMinute: number;
  perDay: number;
  globalPerDay: number;
  /** requests a day across every caller without a signed-in session (DEFAULT_ANON_GLOBAL_PER_DAY when unset) */
  anonGlobalPerDay?: number;
  /** each visitor's daily count for one kind of call, on top of perDay */
  perDayCall?: Partial<Record<Exclude<CallType, 'chat'>, number>>;
}
// the dollar cap per user per day is the real limit; the counts only stop a runaway loop
export const DEFAULT_CALL_PER_DAY: Record<Exclude<CallType, 'chat'>, number> = {
  memory: 3000,
  resume: 50,
  rapport: 3000,
  judge: 5000,
  style: 300,
  smalltalk: 3000,
};
/**
 * Requests a day across everyone who is not signed in: a fifth of the day's count for everyone, so callers without
 * an account cannot use up the count signed-in students share.
 */
export const DEFAULT_ANON_GLOBAL_PER_DAY = 20_000;
export const DEFAULT_LIMITS: Limits = {
  perMinute: 120,
  perDay: 5000,
  globalPerDay: 100_000,
  anonGlobalPerDay: DEFAULT_ANON_GLOBAL_PER_DAY,
  perDayCall: DEFAULT_CALL_PER_DAY,
};
/** Dollars one user may spend on Orbit's key in a UTC day (plan 34: the whole product's measured peak is $4.35). */
export const DEFAULT_CAP_USD = 3;
/**
 * Dollars a day from one network without a signed-in session. The browser id a request names is the caller's own
 * choice, so a fresh one is a fresh allowance: without this a script rotating it spends Orbit's key until the global
 * request count stops it.
 */
export const DEFAULT_ANON_IP_DAILY_USD = 1;
/** Dollars a day on Orbit's key across everyone: the hard stop on the bill. */
export const DEFAULT_GLOBAL_DAILY_USD = 25;
/**
 * Dollars a day on Orbit's key across everyone who is not signed in (ORBIT_ANON_DAILY_USD). Their spend still counts
 * toward the day's total, but they are stopped here first, so a handful of networks without an account can take at
 * most this much of it and never switch the chat off for signed-in students.
 */
export const DEFAULT_ANON_DAILY_USD = 3;
/**
 * Dollars of Claude a signed-in student may use in a calendar month (UTC), chat and server work together: the
 * allowance the $49 subscription is priced on, so a heavy month cannot take the margin under half. The month's
 * subject `user:<uuid>:m:<YYYY-MM>` is the chat's spend; orbit_spend_total adds the server's Claude spend that month.
 */
export const DEFAULT_MONTHLY_USD = 10;

/** The first instant of the next calendar month, UTC: when a monthly allowance comes back. */
export function nextMonthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/** One answer's shape and price, written once the answer is complete (plan 34 C1). */
export interface UsageRow {
  subject: string;
  call: CallType;
  model: string | undefined;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  webSearches: number;
  /** which model request of the chat turn this was, from `x-orbit-iterations` */
  iterations: number | undefined;
  usd: number;
}

/** Running dollar totals per user (see subjectOf). */
export interface Spend {
  total: (subject: string) => Promise<number>;
  add: (subject: string, usd: number) => Promise<void>;
}

export interface Bucket {
  key: string;
  limit: number;
  expires: string;
}
export type Take = (buckets: Bucket[]) => Promise<{ allowed: boolean; over?: string }>;

export interface ProxyDeps {
  /** the server's Anthropic key, or a lookup for it (read per request, so it can be cached and rotated) */
  apiKey: string | undefined | (() => Promise<string | undefined>);
  origins: (origin: string) => boolean;
  take: Take;
  limits?: Limits;
  fetch?: typeof fetch;
  now?: () => Date;
  /** salt for the visitor hash, so stored buckets never hold a raw IP */
  salt?: string;
  /** the per-user dollar totals; without it nothing is metered (tests that do not need it) */
  spend?: Spend;
  capUsd?: number;
  /** dollars a day from one network for requests without a signed-in session */
  anonIpDailyUsd?: number;
  /** dollars a day across every request without a signed-in session (their own pool) */
  anonDailyUsd?: number;
  /** dollars a day across everyone */
  globalDailyUsd?: number;
  /** dollars a calendar month for one signed-in student, chat and server work together */
  monthlyUsd?: number;
  /** the owner's user id (ORBIT_OWNER_ID): no monthly allowance, so testing never runs out (or a lookup for it) */
  ownerId?: string | (() => Promise<string | undefined>);
  /** ORBIT_SESSION_SECRET, to recognise a signed-in user's access token (or a lookup for it, cached by the caller) */
  sessionSecret?: string | (() => Promise<string | undefined>);
  /**
   * Whether a signed-in user is a member (_shared/membership.ts). Set, a signed-in user without a membership is
   * answered 402 `x-orbit-limit: membership` and nothing is forwarded; unset (a copy without accounts, tests), no one is
   * asked
   */
  member?: MemberLookup;
  /** whether Orbit's Anthropic access is switched on (orbit_private.provider_switches); absent means on */
  enabled?: () => Promise<boolean>;
  /** records one usage row per answer; absent means nothing is recorded */
  usage?: (row: UsageRow) => Promise<void>;
  /** EdgeRuntime.waitUntil: finishes a write after the answer has ended; absent in tests */
  behind?: (work: Promise<unknown>) => void;
}

const EXPOSE = [
  'request-id',
  'retry-after',
  'x-should-retry',
  'x-orbit-limit',
  'x-orbit-budget-remaining',
  'x-orbit-budget-scope',
  'x-orbit-reset',
  'anthropic-ratelimit-requests-remaining',
  'anthropic-ratelimit-tokens-remaining',
].join(', ');

function cors(origin: string | null, allowed: boolean): Record<string, string> {
  if (!origin || !allowed) return { Vary: 'Origin' };
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Expose-Headers': EXPOSE,
    Vary: 'Origin',
  };
}

/** An error in the Messages API's own shape, so the SDK raises its usual typed error. */
function apiError(
  status: number,
  type: string,
  message: string,
  headers: Record<string, string>,
  extra: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify({ type: 'error', error: { type, message } }), {
    status,
    headers: { 'content-type': 'application/json', ...headers, ...extra },
  });
}

/**
 * The one server tool the chat may use: Claude's web search, a few searches a request (each is billed, and counted in
 * the user's cap), with nothing else that changes what it reaches or costs.
 */
export const WEB_SEARCH = { type: 'web_search_20260209', name: 'web_search', maxUses: 5 } as const;
const WEB_SEARCH_KEYS = new Set(['type', 'name', 'max_uses', 'cache_control', 'allowed_callers']);

/** Claude's BM25 tool search: finds the deferred client tools of the same request, costs nothing of its own. */
export const TOOL_SEARCH = { type: 'tool_search_tool_bm25_20251119', name: 'tool_search_tool_bm25' } as const;
const TOOL_SEARCH_KEYS = new Set(['type', 'name']);

function rejectToolSearch(t: Record<string, unknown>): string | undefined {
  if (t.name !== TOOL_SEARCH.name) return 'Server tools are not available here.';
  for (const k of Object.keys(t)) if (!TOOL_SEARCH_KEYS.has(k)) return `${k} is not available here.`;
  return undefined;
}

function rejectWebSearch(t: Record<string, unknown>): string | undefined {
  if (t.name !== WEB_SEARCH.name) return 'Server tools are not available here.';
  if (typeof t.max_uses !== 'number' || t.max_uses < 1 || t.max_uses > WEB_SEARCH.maxUses)
    return `Web search needs max_uses between 1 and ${WEB_SEARCH.maxUses}.`;
  for (const k of Object.keys(t)) if (!WEB_SEARCH_KEYS.has(k)) return `${k} is not available here.`;
  // Left to itself this version of the tool searches from inside code execution, which needs a container on the
  // next request, and containers are refused below. The one setting allowed is the one that turns that off.
  const callers = t.allowed_callers;
  if (callers !== undefined && !(Array.isArray(callers) && callers.length === 1 && callers[0] === 'direct'))
    return 'Web search may only be called directly here.';
  return undefined;
}

/** Why a request body may not be forwarded, or undefined when it may. */
export function rejectBody(body: unknown): string | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return 'The request body must be a JSON object.';
  const b = body as Record<string, unknown>;
  if (typeof b.model !== 'string' || !(ALLOWED_MODELS.has(b.model) || LIGHT_MODELS.has(b.model)))
    return 'That model is not available here.';
  if (typeof b.max_tokens !== 'number' || b.max_tokens < 1 || b.max_tokens > MAX_TOKENS)
    return `max_tokens must be between 1 and ${MAX_TOKENS}.`;
  if (!Array.isArray(b.messages) || b.messages.length === 0) return 'messages must be a non-empty array.';
  for (const k of ['mcp_servers', 'container', 'service_tier', 'inference_geo'])
    if (k in b) return `${k} is not available here.`;
  if (b.fallbacks !== undefined) {
    if (!Array.isArray(b.fallbacks)) return 'fallbacks must be an array.';
    for (const f of b.fallbacks)
      if (!f || typeof f !== 'object' || !ALLOWED_FALLBACKS.has((f as { model?: unknown }).model as string))
        return 'That fallback model is not available here.';
  }
  if (b.tools !== undefined) {
    if (!Array.isArray(b.tools)) return 'tools must be an array.';
    for (const t of b.tools) {
      const type = t && typeof t === 'object' ? (t as { type?: unknown }).type : undefined;
      if (type === WEB_SEARCH.type) {
        const why = rejectWebSearch(t as Record<string, unknown>);
        if (why) return why;
      } else if (type === TOOL_SEARCH.type) {
        const why = rejectToolSearch(t as Record<string, unknown>);
        if (why) return why;
      } else if (type !== undefined && type !== 'custom') return 'Server tools are not available here.';
    }
  }
  return undefined;
}

/** The call type a request names, or undefined for one the proxy does not know. */
export function callOf(req: Request): CallType | undefined {
  const raw = req.headers.get('x-orbit-call')?.trim().toLowerCase();
  if (!raw) return 'chat';
  return (CALL_TYPES as readonly string[]).includes(raw) ? (raw as CallType) : undefined;
}

/** Why a memory or resume read may not be forwarded (on top of rejectBody), or undefined when it may. */
export function rejectCall(call: CallType, body: unknown, bytes: number): string | undefined {
  const b = body as Record<string, unknown>;
  if (call === 'chat')
    return LIGHT_MODELS.has(String(b.model)) ? 'The chat does not run on the light model here.' : undefined;
  const limit = CALL_LIMITS[call];
  if (bytes > limit.maxBytes) return `A ${call} request is at most ${limit.maxBytes} bytes.`;
  if (typeof b.max_tokens !== 'number' || b.max_tokens > limit.maxTokens)
    return `max_tokens for a ${call} request is at most ${limit.maxTokens}.`;
  if (b.tools !== undefined || b.tool_choice !== undefined) return `A ${call} request takes no tools.`;
  const thinking = b.thinking as { type?: unknown } | undefined;
  if (thinking !== undefined && thinking?.type !== 'disabled') return `A ${call} request takes no thinking.`;
  if (call === 'smalltalk') {
    if (!LIGHT_MODELS.has(String(b.model))) return 'Small talk runs on the light model here.';
    if (!Array.isArray(b.messages) || b.messages.length > SMALLTALK_MAX_MESSAGES)
      return `A smalltalk request is at most ${SMALLTALK_MAX_MESSAGES} messages.`;
    return undefined;
  }
  if (!Array.isArray(b.messages) || b.messages.length !== 1) return `A ${call} request is one message.`;
  return undefined;
}

export function filterBetas(header: string | null): string | undefined {
  if (!header) return undefined;
  const kept = header
    .split(',')
    .map((s) => s.trim())
    .filter((s) => ALLOWED_BETAS.has(s));
  return kept.length ? kept.join(',') : undefined;
}

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, '0')).join('');
}

/**
 * The request counters one call takes from, in the order they are counted (the first that is over stops the rest
 * from being counted). `anon`: the caller has no signed-in session, and is counted against the day's count for
 * everyone without one before the day's count for everyone, so those callers cannot use up the shared count.
 */
export function buckets(
  visitor: string,
  now: Date,
  limits: Limits,
  call: CallType = 'chat',
  anon = false,
): Bucket[] {
  const iso = now.toISOString();
  const day = iso.slice(0, 10);
  const minute = iso.slice(0, 16);
  const endOfDay = new Date(`${day}T00:00:00Z`);
  endOfDay.setUTCDate(endOfDay.getUTCDate() + 1);
  const endOfMinute = new Date(`${minute}:00Z`);
  endOfMinute.setUTCMinutes(endOfMinute.getUTCMinutes() + 1);
  const out: Bucket[] = [
    { key: `orbit:min:${minute}:${visitor}`, limit: limits.perMinute, expires: endOfMinute.toISOString() },
    { key: `orbit:day:${day}:${visitor}`, limit: limits.perDay, expires: endOfDay.toISOString() },
    ...(anon
      ? [
          {
            key: `orbit:anon:${day}`,
            limit: limits.anonGlobalPerDay ?? DEFAULT_ANON_GLOBAL_PER_DAY,
            expires: endOfDay.toISOString(),
          },
        ]
      : []),
    { key: `orbit:global:${day}`, limit: limits.globalPerDay, expires: endOfDay.toISOString() },
  ];
  if (call !== 'chat')
    out.push({
      key: `orbit:${call}:${day}:${visitor}`,
      limit: limits.perDayCall?.[call] ?? DEFAULT_CALL_PER_DAY[call],
      expires: endOfDay.toISOString(),
    });
  return out;
}

const CLIENT_ID = /^[A-Za-z0-9_-]{16,64}$/;

/** Whose spend a request counts toward: the signed-in user, else this browser, else the hashed IP. */
export async function subjectOf(
  req: Request,
  visitor: string,
  sessionSecret: string | undefined,
  now = new Date(),
): Promise<string> {
  const token = req.headers.get('x-orbit-session');
  if (token && sessionSecret) {
    const uid = await verifyOrbitSession(token, sessionSecret, now);
    if (uid) return `user:${uid}`;
  }
  const client = req.headers.get('x-orbit-client');
  if (client && CLIENT_ID.test(client)) return `client:${client}`;
  return `ip:${visitor}`;
}

/** An answer's usage as the stream reports it: the cache writes kept for an hour are counted apart. */
export type AnswerUsage = Usage & { cache_creation?: { ephemeral_1h_input_tokens?: number | null } | null };

/**
 * The price of an answer, at the chat model's rates when the model is not one Orbit knows (a fallback model). A
 * cache write kept for an hour costs twice a plain input token, not the 1.25x of a five-minute one. The chat keeps
 * its tools and instructions for an hour, so those tokens (most of every cold start) were booked a third too low
 * until this counted them at their own rate.
 */
export function answerCost(model: string | undefined, u: AnswerUsage): number {
  const known = model && PRICES[model] ? model : 'claude-opus-5-5';
  const p = PRICES[known]!;
  const hourWrites = Math.min(
    u.cache_creation?.ephemeral_1h_input_tokens ?? 0,
    u.cache_creation_input_tokens ?? 0,
  );
  return (
    costUsd(known, u) +
    (hourWrites * (p.input * 2 - p.cacheWrite)) / 1_000_000 +
    (u.server_tool_use?.web_search_requests ?? 0) * WEB_SEARCH_USD
  );
}

/**
 * Passes the answer through untouched while reading its usage: from a stream, the input tokens at message_start and
 * the output tokens at message_delta (each charged as it arrives, so an answer cut short still pays for its
 * prompt); from a JSON answer, everything at the end.
 */
export interface MeterTotals {
  model: string | undefined;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  webSearches: number;
  usd: number;
}

export function meter(
  body: ReadableStream<Uint8Array>,
  stream: boolean,
  charge: (usd: number) => Promise<void>,
  done?: (totals: MeterTotals) => Promise<void>,
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  let pending = '';
  let model: string | undefined;
  let started: AnswerUsage = { input_tokens: 0, output_tokens: 0 };
  let seen = false;
  const totals: MeterTotals = {
    model: undefined,
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    webSearches: 0,
    usd: 0,
  };
  const tally = (u: Usage, usd: number) => {
    seen = true;
    totals.model = model;
    totals.input += u.input_tokens ?? 0;
    totals.cacheRead += u.cache_read_input_tokens ?? 0;
    totals.cacheWrite += u.cache_creation_input_tokens ?? 0;
    totals.output += u.output_tokens ?? 0;
    totals.webSearches += u.server_tool_use?.web_search_requests ?? 0;
    totals.usd += usd;
  };
  // the charges go to the spend store while the answer keeps streaming: awaiting each one here held the next chunk
  // (the first words) back for a round trip to the database. They are all settled before the stream closes.
  const charges: Promise<void>[] = [];
  const priced = (u: AnswerUsage) => {
    const usd = answerCost(model, u);
    tally(u, usd);
    charges.push(safely(usd));
  };
  const finish = async () => {
    const recorded =
      done && seen
        ? done({ ...totals, usd: Math.round(totals.usd * 100_000) / 100_000 }).catch(() => {
            // recording never breaks the answer
          })
        : undefined;
    await Promise.all([...charges, recorded]);
  };
  const safely = async (usd: number) => {
    if (!(usd > 0)) return;
    try {
      await charge(usd);
    } catch {
      // metering never breaks the answer
    }
  };
  const onEvent = (data: string) => {
    let d: {
      type?: string;
      message?: { model?: string; usage?: Partial<AnswerUsage> };
      usage?: Partial<AnswerUsage>;
    };
    try {
      d = JSON.parse(data);
    } catch {
      return;
    }
    if (d.type === 'message_start' && d.message) {
      model = d.message.model;
      const u = d.message.usage ?? {};
      started = {
        input_tokens: u.input_tokens ?? 0,
        output_tokens: 0,
        cache_read_input_tokens: u.cache_read_input_tokens ?? 0,
        cache_creation_input_tokens: u.cache_creation_input_tokens ?? 0,
        cache_creation: { ephemeral_1h_input_tokens: u.cache_creation?.ephemeral_1h_input_tokens ?? 0 },
      };
      priced(started);
    } else if (d.type === 'message_delta' && d.usage) {
      // the totals at the end: the output, the searches, and any input read after the start (a web search's results
      // are read in further passes), less what message_start already charged
      const u = d.usage;
      const more = (n: number | null | undefined, had: number | null | undefined) =>
        Math.max(0, (n ?? 0) - (had ?? 0));
      priced({
        input_tokens: more(u.input_tokens, started.input_tokens),
        output_tokens: u.output_tokens ?? 0,
        cache_read_input_tokens: more(u.cache_read_input_tokens, started.cache_read_input_tokens),
        cache_creation_input_tokens: more(u.cache_creation_input_tokens, started.cache_creation_input_tokens),
        cache_creation: {
          ephemeral_1h_input_tokens: more(
            u.cache_creation?.ephemeral_1h_input_tokens,
            started.cache_creation?.ephemeral_1h_input_tokens,
          ),
        },
        server_tool_use: u.server_tool_use,
      });
    }
  };
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        pending += decoder.decode(chunk, { stream: true });
        if (!stream) return;
        let nl = pending.indexOf('\n');
        while (nl >= 0) {
          const line = pending.slice(0, nl).trim();
          pending = pending.slice(nl + 1);
          if (line.startsWith('data:')) onEvent(line.slice(5).trim());
          nl = pending.indexOf('\n');
        }
      },
      async flush() {
        pending += decoder.decode();
        if (stream) {
          const line = pending.trim();
          if (line.startsWith('data:')) onEvent(line.slice(5).trim());
          await finish();
          return;
        }
        try {
          const d = JSON.parse(pending) as { model?: string; usage?: Usage };
          if (d.usage) {
            model = d.model;
            priced(d.usage);
          }
        } catch {
          // not an answer we can price
        }
        await finish();
      },
    }),
  );
}

/** What a caller without a signed-in session reads when their network's day or the shared pool is used up. */
const ANON_POOL_MESSAGE =
  'Orbit’s shared Claude has done enough for today without a sign-in. Sign in, or add your own Anthropic key in Settings, to keep chatting.';

/** A setting given as a value or a lookup; a lookup that fails reads as unset. */
async function settingOf<T>(v: T | (() => Promise<T>) | undefined): Promise<T | undefined> {
  try {
    return typeof v === 'function' ? await (v as () => Promise<T>)() : v;
  } catch {
    return undefined;
  }
}

export function makeHandler(deps: ProxyDeps): (req: Request) => Promise<Response> {
  const limits = deps.limits ?? DEFAULT_LIMITS;
  const cap = deps.capUsd ?? DEFAULT_CAP_USD;
  const monthCap = deps.monthlyUsd ?? DEFAULT_MONTHLY_USD;
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? (() => new Date());
  // the settings every request reads, together: each lookup is cached for minutes, but on a cold start they were four
  // database round trips one after another before anything else happened
  const settings = () =>
    Promise.all([
      settingOf(deps.apiKey),
      deps.enabled ? deps.enabled().catch(() => true) : Promise.resolve(true),
      settingOf(deps.sessionSecret),
      settingOf(deps.ownerId),
    ]);
  return async (req) => {
    const origin = req.headers.get('origin');
    const allowed = !!origin && deps.origins(origin);
    const h = cors(origin, allowed);

    if (req.method === 'OPTIONS') {
      if (!allowed) return new Response(null, { status: 403, headers: h });
      return new Response(null, {
        status: 204,
        headers: {
          ...h,
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': req.headers.get('access-control-request-headers') ?? '*',
          'Access-Control-Max-Age': '86400',
        },
      });
    }
    if (!allowed)
      return apiError(403, 'permission_error', 'This origin may not use Orbit’s Claude access.', h);
    const path = new URL(req.url).pathname;
    // the composer was focused: wake up and read the settings now, so the first message does not wait for them
    if (req.method === 'GET' && path.endsWith('/warm')) {
      await settings();
      return new Response(null, { status: 204, headers: { ...h, 'cache-control': 'no-store' } });
    }
    // AI settings: what the caller has used of today's and this month's allowance. Only their own totals, read with the
    // same subject the charges use; nothing is counted or forwarded
    if (req.method === 'GET' && path.endsWith('/usage')) {
      const json = { 'content-type': 'application/json', 'cache-control': 'no-store' };
      if (!deps.spend) return apiError(503, 'api_error', 'Usage is not available here.', h);
      const [, , sessionSecret, ownerIdSetting] = await settings();
      const visitor = (await sha256(`${deps.salt ?? 'orbit'}:${clientIp(req)}`)).slice(0, 32);
      const who = await subjectOf(req, visitor, sessionSecret, now());
      const signedIn = who.startsWith('user:');
      const day = now().toISOString().slice(0, 10);
      const monthCapped = signedIn && (!ownerIdSetting || who !== `user:${ownerIdSetting}`);
      try {
        const [daySpent, monthSpent] = await Promise.all([
          deps.spend.total(`${who}:${day}`),
          monthCapped ? deps.spend.total(`${who}:m:${day.slice(0, 7)}`) : Promise.resolve(0),
        ]);
        const tomorrow = new Date(`${day}T00:00:00.000Z`);
        tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
        const round = (n: number) => Math.round(n * 100) / 100;
        return new Response(
          JSON.stringify({
            day: { spentUsd: round(daySpent), capUsd: cap, resetsAt: tomorrow.toISOString() },
            month: monthCapped
              ? {
                  spentUsd: round(monthSpent),
                  capUsd: monthCap,
                  resetsAt: nextMonthStart(now()).toISOString(),
                }
              : null,
          }),
          { status: 200, headers: { ...h, ...json } },
        );
      } catch {
        return apiError(503, 'api_error', 'Usage is not available right now.', h);
      }
    }
    if (req.method !== 'POST' || !path.endsWith('/v1/messages'))
      return apiError(404, 'not_found_error', 'Only POST /v1/messages is available here.', h);
    const [apiKey, on, sessionSecret, ownerIdSetting] = await settings();
    if (!apiKey)
      return apiError(503, 'api_error', 'Orbit’s shared Claude access is not set up yet.', h, {
        'x-should-retry': 'false',
        'x-orbit-limit': 'unconfigured',
      });
    if (!on)
      return apiError(503, 'api_error', 'Orbit’s shared Claude access is paused right now.', h, {
        'x-should-retry': 'false',
        'x-orbit-limit': 'unconfigured',
      });

    const declared = Number(req.headers.get('content-length') ?? '0');
    if (declared > MAX_BODY_BYTES) return apiError(413, 'request_too_large', 'The request is too large.', h);
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES)
      return apiError(413, 'request_too_large', 'The request is too large.', h);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return apiError(400, 'invalid_request_error', 'The request body is not valid JSON.', h);
    }
    const call = callOf(req);
    if (!call) return apiError(400, 'invalid_request_error', 'That call type is not available here.', h);
    const why = rejectBody(body) ?? rejectCall(call, body, raw.length);
    if (why) return apiError(400, 'invalid_request_error', why, h);

    const visitor = (await sha256(`${deps.salt ?? 'orbit'}:${clientIp(req)}`)).slice(0, 32);
    // who is asking, before anything is counted: a caller without a signed-in session is counted in a pool of their
    // own as well, in requests and in dollars
    const who = await subjectOf(req, visitor, sessionSecret, now());
    const signedIn = who.startsWith('user:');
    // the per-user dollar cap for the day: counted before the call, charged as the answer streams back
    const day = now().toISOString().slice(0, 10);
    const subject = `${who}:${day}`;
    // also counted: the day's total for everyone; when nobody is signed in, the day's total for this network and the
    // day's total for everyone without a session (their own pool); and a signed-in user's lifetime total (the
    // subject the server's caps read, so chat and server spend see each other)
    const globalDay = `global:${day}`;
    const ipDay = signedIn ? undefined : `ipday:${visitor}:${day}`;
    const anonDay = signedIn ? undefined : `anon:${day}`;
    // a signed-in student's month, for the monthly allowance; the owner has none
    const ownerId = signedIn ? ownerIdSetting : undefined;
    const monthSubject = signedIn ? `${who}:m:${day.slice(0, 7)}` : undefined;
    const monthCapped = !!monthSubject && (!ownerId || who !== `user:${ownerId}`);
    // the dollar totals are on their way while the membership is checked and the request counted
    const spend = deps.spend;
    const totals = spend
      ? Promise.all([
          spend.total(subject),
          spend.total(globalDay),
          ipDay ? spend.total(ipDay) : Promise.resolve(0),
          monthSubject && monthCapped ? spend.total(monthSubject) : Promise.resolve(0),
          anonDay ? spend.total(anonDay) : Promise.resolve(0),
        ]).then(
          (t) => ({ t }),
          () => ({ t: undefined }),
        )
      : undefined;
    // a signed-in student who has not paid (or whose payment was taken back) gets no Claude: the app sends them to the
    // pay step. A lookup that fails refuses too, never lets them through
    if (signedIn && deps.member) {
      let member = false;
      try {
        member = await deps.member(who.slice('user:'.length));
      } catch {
        return apiError(503, 'api_error', 'Orbit’s shared Claude access is unavailable right now.', h);
      }
      if (!member)
        return apiError(402, 'membership_required', MEMBERSHIP_REQUIRED, h, {
          'x-orbit-limit': 'membership',
          'x-should-retry': 'false',
        });
    }
    // a signed-in student is counted as themselves, never by their network: a whole campus can share one address
    const counted = signedIn ? (await sha256(`${deps.salt ?? 'orbit'}:${who}`)).slice(0, 32) : visitor;
    // the request counters are read beside the totals, and still decide first
    const verdict = await Promise.resolve()
      .then(() => deps.take(buckets(counted, now(), limits, call, !signedIn)))
      .catch(() => undefined);
    if (!verdict)
      return apiError(503, 'api_error', 'Orbit’s shared Claude access is unavailable right now.', h);
    if (!verdict.allowed) {
      // the day's count for everyone without a session is used up: the same answer as their dollar pool
      if (verdict.over?.includes(':anon:'))
        return apiError(429, 'rate_limit_error', ANON_POOL_MESSAGE, h, {
          'x-orbit-limit': 'day',
          'x-should-retry': 'false',
        });
      const kind = verdict.over?.includes(':min:')
        ? 'minute'
        : verdict.over?.includes(':global:')
          ? 'global'
          : /^orbit:(?:memory|resume|rapport|judge|style|smalltalk):/.test(verdict.over ?? '')
            ? 'call'
            : 'day';
      const message =
        kind === 'minute'
          ? 'Too many requests in the last minute on Orbit’s shared Claude access. Try again shortly.'
          : kind === 'call'
            ? `Orbit’s shared Claude has done enough ${call} reads for today.`
            : 'Orbit’s shared Claude access has reached today’s limit.';
      return apiError(429, 'rate_limit_error', message, h, {
        'x-orbit-limit': kind,
        'x-should-retry': 'false',
        ...(kind === 'minute' ? { 'retry-after': '30' } : {}),
      });
    }

    const charged = [
      subject,
      globalDay,
      ...(ipDay ? [ipDay] : []),
      ...(anonDay ? [anonDay] : []),
      ...(signedIn ? [who] : []),
      ...(monthSubject ? [monthSubject] : []),
    ];
    const iterHeader = Number(req.headers.get('x-orbit-iterations'));
    const iterations =
      Number.isInteger(iterHeader) && iterHeader >= 0 && iterHeader <= 1000 ? iterHeader : undefined;
    let spent = 0;
    let monthSpent = 0;
    if (totals) {
      const { t } = await totals;
      if (!t) return apiError(503, 'api_error', 'Orbit’s shared Claude access is unavailable right now.', h);
      const [s0, globalSpent, ipSpent, m0, anonSpent] = t;
      spent = s0;
      monthSpent = m0;
      if (globalSpent >= (deps.globalDailyUsd ?? DEFAULT_GLOBAL_DAILY_USD))
        return apiError(
          429,
          'rate_limit_error',
          'Orbit’s shared Claude access has reached today’s limit.',
          h,
          {
            'x-orbit-limit': 'global',
            'x-should-retry': 'false',
          },
        );
      // without a session: this network's day, then the day's pool for everyone without one. Neither is ever asked
      // of a signed-in student, so what is spent here cannot stop them.
      if (
        (ipDay && ipSpent >= (deps.anonIpDailyUsd ?? DEFAULT_ANON_IP_DAILY_USD)) ||
        (anonDay && anonSpent >= (deps.anonDailyUsd ?? DEFAULT_ANON_DAILY_USD))
      )
        return apiError(429, 'rate_limit_error', ANON_POOL_MESSAGE, h, {
          'x-orbit-limit': 'day',
          'x-should-retry': 'false',
        });
      if (spent >= cap)
        return apiError(
          429,
          'rate_limit_error',
          `You have used today's $${cap} of Claude that Orbit includes. It resets at midnight UTC, or add your own Anthropic key in Settings to keep going.`,
          h,
          { 'x-orbit-limit': 'budget', 'x-should-retry': 'false', 'x-orbit-budget-remaining': '0' },
        );
      if (monthCapped && monthSpent >= monthCap) {
        const back = nextMonthStart(now());
        const on = back.toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
        return apiError(
          429,
          'rate_limit_error',
          `You have used this month's $${monthCap} of Claude that Orbit includes. It comes back on ${on}, or add your own Anthropic key in Settings to keep going.`,
          h,
          {
            'x-orbit-limit': 'budget',
            'x-orbit-budget-scope': 'month',
            'x-orbit-reset': back.toISOString(),
            'x-should-retry': 'false',
            'x-orbit-budget-remaining': '0',
          },
        );
      }
    }

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': req.headers.get('anthropic-version') ?? '2023-06-01',
    };
    const betas = filterBetas(req.headers.get('anthropic-beta'));
    if (betas) headers['anthropic-beta'] = betas;
    let upstream: Response;
    try {
      upstream = await doFetch(UPSTREAM, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: req.signal,
      });
    } catch {
      return apiError(502, 'api_error', 'Could not reach Anthropic from Orbit’s server.', h);
    }
    const out: Record<string, string> = { ...h };
    if (deps.spend)
      out['x-orbit-budget-remaining'] = Math.max(
        0,
        monthCapped ? Math.min(cap - spent, monthCap - monthSpent) : cap - spent,
      ).toFixed(2);
    for (const k of ['content-type', 'request-id', 'retry-after', 'x-should-retry']) {
      const v = upstream.headers.get(k);
      if (v) out[k] = v;
    }
    // A key problem on the server is not the visitor's to fix: report it as a temporary server error.
    if (upstream.status === 401 || upstream.status === 403) {
      await upstream.body?.cancel();
      return apiError(503, 'api_error', 'Orbit’s shared Claude access is unavailable right now.', h, {
        'x-should-retry': 'false',
        'x-orbit-limit': 'unconfigured',
      });
    }
    if (!spend || !upstream.ok || !upstream.body)
      return new Response(upstream.body, { status: upstream.status, headers: out });
    const streamed = (upstream.headers.get('content-type') ?? '').includes('text/event-stream');
    const usage = deps.usage;
    return new Response(
      meter(
        upstream.body,
        streamed,
        async (usd) => {
          await Promise.all(charged.map((c) => spend.add(c, usd)));
        },
        usage
          ? async (t) => {
              const row = usage({ subject, call, ...t, iterations }).catch(() => undefined);
              // the row is for the day's report, no cap reads it: the answer's end does not wait for it
              if (deps.behind) deps.behind(row);
              else await row;
            }
          : undefined,
      ),
      { status: upstream.status, headers: out },
    );
  };
}

/** The most one of the proxy's own reads or writes may take: past it the chat answers unavailable, not nothing. */
const STORE_MS = 8000;

/** The dollar totals over PostgREST (orbit_spend_total / orbit_spend_add), with the service role key. */
export function postgrestSpend(url: string, serviceKey: string, doFetch: typeof fetch = fetch): Spend {
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const r = await doFetch(`${url}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(STORE_MS),
    });
    if (!r.ok) throw new Error(`spend store ${r.status}`);
    return r.json();
  };
  return {
    total: async (subject) => Number((await rpc('orbit_spend_total', { p_subject: subject })) ?? 0),
    add: async (subject, usd) => {
      await rpc('orbit_spend_add', { p_subject: subject, p_usd: Math.round(usd * 100_000) / 100_000 });
    },
  };
}

/** The counter store over PostgREST with the service role key (no client library needed). */
export function postgrestTake(url: string, serviceKey: string, doFetch: typeof fetch = fetch): Take {
  return async (bs) => {
    const r = await doFetch(`${url}/rest/v1/rpc/orbit_proxy_take`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      },
      body: JSON.stringify({
        p_buckets: bs.map((b) => b.key),
        p_limits: bs.map((b) => b.limit),
        p_expires: bs.map((b) => b.expires),
      }),
      signal: AbortSignal.timeout(STORE_MS),
    });
    if (!r.ok) throw new Error(`counter store ${r.status}`);
    const rows = (await r.json()) as { allowed: boolean; over_bucket: string | null }[];
    const row = rows[0];
    if (!row) throw new Error('counter store returned nothing');
    return { allowed: row.allowed, over: row.over_bucket ?? undefined };
  };
}

async function serviceRpc(
  url: string,
  serviceKey: string,
  name: string,
  args: Record<string, unknown>,
  doFetch: typeof fetch,
): Promise<unknown> {
  const r = await doFetch(`${url}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
    },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(STORE_MS),
  });
  if (!r.ok) throw new Error(`${name} ${r.status}`);
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

/** A value read through a service-role-only function, cached for five minutes (a miss is cached too). */
export function postgrestCached<T>(
  load: () => Promise<T>,
  ttlMs = 5 * 60_000,
  now: () => number = Date.now,
): () => Promise<T> {
  let cached: { value: T; at: number } | undefined;
  return async () => {
    if (cached && now() - cached.at < ttlMs) return cached.value;
    const value = await load();
    cached = { value, at: now() };
    return value;
  };
}

/** The session signing key kept in Vault (orbit_session_secret), the same one orbit-api signs with. */
export function postgrestSessionSecret(
  url: string,
  serviceKey: string,
  doFetch: typeof fetch = fetch,
): () => Promise<string | undefined> {
  return postgrestCached(
    async () =>
      ((await serviceRpc(url, serviceKey, 'orbit_session_secret', {}, doFetch)) as string | null) ||
      undefined,
  );
}

/** Whether a provider is switched on (orbit_provider_enabled); a store that cannot answer counts as on. */
export function postgrestEnabled(
  url: string,
  serviceKey: string,
  provider: string,
  doFetch: typeof fetch = fetch,
): () => Promise<boolean> {
  return postgrestCached(async () => {
    try {
      const v = await serviceRpc(url, serviceKey, 'orbit_provider_enabled', { p: provider }, doFetch);
      return v !== false;
    } catch {
      return true;
    }
  });
}

/** Writes one usage row per answer (orbit_claude_usage_add). */
export function postgrestUsage(
  url: string,
  serviceKey: string,
  doFetch: typeof fetch = fetch,
): (row: UsageRow) => Promise<void> {
  return async (row) => {
    await serviceRpc(
      url,
      serviceKey,
      'orbit_claude_usage_add',
      {
        p_subject: row.subject,
        p_call: row.call,
        p_model: row.model ?? null,
        p_input: row.input,
        p_cache_read: row.cacheRead,
        p_cache_write: row.cacheWrite,
        p_output: row.output,
        p_web_searches: row.webSearches,
        p_iterations: row.iterations ?? null,
        p_usd: row.usd,
      },
      doFetch,
    );
  };
}

/**
 * The key stored in the project's private schema, read through a service-role-only function, cached for five
 * minutes. Used when the key is not set as a function secret.
 */
export function postgrestSecret(
  url: string,
  serviceKey: string,
  name: string,
  doFetch: typeof fetch = fetch,
  ttlMs = 5 * 60_000,
): () => Promise<string | undefined> {
  let cached: { value: string | undefined; at: number } | undefined;
  return async () => {
    if (cached && Date.now() - cached.at < ttlMs) return cached.value;
    const r = await doFetch(`${url}/rest/v1/rpc/orbit_secret`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      },
      body: JSON.stringify({ p_name: name }),
      signal: AbortSignal.timeout(STORE_MS),
    });
    if (!r.ok) throw new Error(`secret store ${r.status}`);
    const value = ((await r.json()) as string | null) ?? undefined;
    cached = { value, at: Date.now() };
    return value;
  };
}
