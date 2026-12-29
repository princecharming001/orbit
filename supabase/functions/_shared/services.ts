/**
 * What the agent features (research, sourcing, paths, compose, replies, calendar, sending, memory, cadence) need from
 * the outside world, built once per request or job from the environment: Claude through claude.ts, the provider
 * adapters, Google tokens for Gmail and Calendar, the embedding model and the queue. Every piece degrades to
 * "unconfigured" when its key is missing, and tests inject fakes through `AgentConfig` (fetch, embed, clock).
 */

import type Anthropic from '@anthropic-ai/sdk';
import type { Behind } from './behind.ts';
import { batchFlagOn, type Claude, makeClaude } from './claude.ts';
import { composioFetch } from './composio.ts';
import type { Db } from './db.ts';
import { type GoogleConfig, googleTokenSource, type TokenSource } from './google.ts';
import { sqlTargetTake, type TargetTake } from './linkedinTargets.ts';
import { type Apollo, createApollo } from './providers/apollo';
import { createEnrow, type Enrow } from './providers/enrow';
import { createExa, type Exa } from './providers/exa';
import { createHunter, type Hunter } from './providers/hunter';
import { createIcypeas, type Icypeas } from './providers/icypeas';
import { createReoon, type Reoon } from './providers/reoon';
import { defaultSleep } from './providers/request';
import { createSemanticScholar, type SemanticScholar } from './providers/semanticScholar';
import { createUnipileResearch, type UnipileResearch } from './providers/unipileResearch';
import { createVillage, type Village } from './providers/village';
import { type Queue, sqlQueue } from './queue.ts';
import type { WebSource } from './research/web';
import { switchGate } from './switches.ts';
import { timedFetch } from './timedFetch.ts';
import { sqlVault } from './vault.ts';

export interface AgentEnv {
  /** ORBIT_ANTHROPIC_API_KEY (or ANTHROPIC_API_KEY) */
  anthropicKey?: string;
  /** EXA_API_KEY */
  exaKey?: string;
  /** UNIPILE_API_KEY + UNIPILE_BASE_URL (the account's DSN, e.g. https://api9.unipile.com:13999) */
  unipileKey?: string;
  unipileBase?: string;
  /** APOLLO_API_KEY */
  apolloKey?: string;
  /** HUNTER_API_KEY: finds and verifies work emails for people found outside the student's inbox */
  hunterKey?: string;
  /**
   * ENROW_API_KEY, ICYPEAS_API_KEY: cheaper email finders tried before Hunter (plan 35 E6), Enrow first; REOON_API_KEY:
   * the verifier checked before a send, Hunter's verifier without it. Each is used only when its key is set.
   */
  enrowKey?: string;
  icypeasKey?: string;
  reoonKey?: string;
  /**
   * ORBIT_CLAUDE_BATCH: Message Batches for the Claude work nobody waits on (plan 35 C2). agentEnvFrom reads it as on
   * unless set to off; a config built by hand (tests) leaves it undefined, which is off.
   */
  claudeBatch?: string;
  /** SEMANTIC_SCHOLAR_API_KEY; optional, the public rate limit applies without it */
  semanticScholarKey?: string;
  /** VILLAGE_SECRET_KEY + VILLAGE_BASE_URL (defaults to https://api.village.do) */
  villageKey?: string;
  villageBase?: string;
  /** Orbit's Google OAuth client, for Gmail sends, free/busy and event creation */
  googleClientId?: string;
  googleClientSecret?: string;
  googleRedirectUri?: string;
  /**
   * COMPOSIO_API_KEY and the ids of its auth configs, for students whose Google is connected through Composio
   * (composio.ts): COMPOSIO_GOOGLE_AUTH_CONFIG for mail and calendar in one connection, else COMPOSIO_GMAIL_AUTH_CONFIG
   * and COMPOSIO_CALENDAR_AUTH_CONFIG for one each. Unset: nobody can connect that way.
   */
  composioKey?: string;
  composioGoogleConfig?: string;
  composioMailConfig?: string;
  composioCalendarConfig?: string;
  /** COMPOSIO_MAX_STUDENTS: how many students may be connected that way (each one has to reconnect later); 300 */
  composioMaxStudents?: string;
  /** RESEND_API_KEY (+ RESEND_FROM): the transactional mailer plan 10 §1 names; unset, nothing is mailed */
  resendKey?: string;
  resendFrom?: string;
  /** RESEND_REPLY_TO: the inbox a reply reaches (the sending domain receives no mail, so without it a reply bounces) */
  resendReplyTo?: string;
  /** where the pictures drawn for emails are kept (email/pictures.ts); unset, an email shows the shared drawing */
  pictureStore?: { url: string; serviceKey: string };
  /** SERPER_API_KEY, PARALLEL_API_KEY: cheaper web searches for sourcing than Claude's web search (plan 34 B5) */
  serperKey?: string;
  parallelKey?: string;
  /**
   * ORBIT_EXTRA_SOURCES (plan 43 §3.1): the optional sources the owner offers, read once by each function's entry and
   * passed in here. Unset or empty: none, and Orbit behaves exactly as before plan 43.
   */
  // spelled out rather than imported: the web app compiles this file and cannot resolve @orbit/core from here
  extraSources?: ('instagram' | 'x' | 'imessage')[];
  /**
   * X's app and limits (plan 43 §5, social/x/config.ts `XConfig`, spelled out for the same reason): sending a draft
   * on X needs them. Undefined: X drafts are not sent.
   */
  /**
   * The swarm limit on LinkedIn reads aimed at one person (linkedinTargets.ts): ORBIT_LINKEDIN_TARGET_ACCOUNTS_PER_DAY
   * and ORBIT_LINKEDIN_TARGET_GAP_SECONDS, read by each function's entry. Undefined (a config built by hand): nothing
   * is asked.
   */
  linkedinTarget?: { accountsPerDay: number; gapSeconds: number };
  /**
   * Zoom's app keys (zoom.ts `ZoomEnv`, spelled out for the same reason), for a Zoom meeting on a booked call; a key
   * missing here is read from orbit_private.secrets when it is needed
   */
  zoom?: { clientId?: string; clientSecret?: string; redirectUri?: string };
  x?: {
    clientId?: string;
    clientSecret?: string;
    redirectUri?: string;
    studentMonthlyUsd: number;
    orbitMonthlyUsd: number;
    listLimit: number;
    offered: boolean;
  };
}

/** gte-small sentence embedding (384 dims, mean-pooled, normalized), or null when the model is not available. */
export type Embed = (text: string) => Promise<number[] | null>;

/** One transactional email to the student's own address (plan 29 §B2.6); never to anyone else, never a reply's text. */
export interface MailerMessage {
  to: string;
  subject: string;
  text: string;
  /** the designed twin of `text` (email/layout.ts); sent beside it, never instead of it */
  html?: string;
}

export interface Mailer {
  /** false when no mailer is configured (the message is dropped, never queued) */
  configured: boolean;
  send(m: MailerMessage): Promise<{ ok: true; id: string | null } | { ok: false; error: string }>;
}

export const RESEND_URL = 'https://api.resend.com/emails';
export const DEFAULT_MAIL_FROM = 'Orbit <orbit@tryorbit.today>';

/**
 * Why Resend refused, from its JSON answer (`{ name, message }`), as ": <name>: <message>": a bare status hid the cause
 * of every failed digest for a month. Addresses in it are blanked (the note lands in logs and the audit log); at most
 * 200 characters; nothing when the answer has no message.
 */
async function resendReason(res: Response): Promise<string> {
  const json = (await res.json().catch(() => null)) as { name?: unknown; message?: unknown } | null;
  const message = typeof json?.message === 'string' ? json.message : '';
  if (!message) return '';
  const name = typeof json?.name === 'string' && json.name ? `${json.name}: ` : '';
  const said = `${name}${message}`
    .replace(/[^\s@<>()"',;:]+@[^\s@<>()"',;:]+/g, '<address>')
    .replace(/\s+/g, ' ');
  return `: ${said.slice(0, 200)}`;
}

/** Resend when RESEND_API_KEY is set; otherwise a mailer that says so and sends nothing. */
export function makeMailer(env: AgentEnv, doFetch: typeof fetch): Mailer {
  const key = env.resendKey;
  if (!key) return { configured: false, send: async () => ({ ok: false, error: 'unconfigured' }) };
  return {
    configured: true,
    async send(m) {
      const res = await doFetch(RESEND_URL, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          from: env.resendFrom || DEFAULT_MAIL_FROM,
          to: [m.to],
          subject: m.subject,
          text: m.text,
          ...(m.html ? { html: m.html } : {}),
          ...(env.resendReplyTo?.trim() ? { reply_to: env.resendReplyTo.trim() } : {}),
        }),
      });
      if (!res.ok) return { ok: false, error: `resend ${res.status}${await resendReason(res)}` };
      const json = (await res.json().catch(() => ({}))) as { id?: string };
      return { ok: true, id: typeof json.id === 'string' ? json.id : null };
    },
  };
}

export interface AgentConfig {
  env: AgentEnv;
  fetch?: typeof fetch;
  embed?: Embed;
  /** waits between provider retries (tests pass an instant one) */
  sleep?: (ms: number) => Promise<void>;
  /** jitter source in [0, 1) */
  random?: () => number;
  /** a prepared Google token source (tests) */
  tokens?: TokenSource;
  /** a prepared Anthropic client (tests) */
  anthropic?: Anthropic;
  /** the public web for sourcing (tests hand in a fake; plan 31) */
  web?: WebSource[];
}

export interface Services {
  db: Db;
  queue: Queue;
  now: () => Date;
  fetch: typeof fetch;
  random: () => number;
  /** waits (pacing between provider reads; tests pass an instant one) */
  sleep: (ms: number) => Promise<void>;
  env: AgentEnv;
  claude: Claude;
  exa: Exa;
  unipile: UnipileResearch;
  apollo: Apollo;
  hunter: Hunter;
  /** the cheaper email finders and the verifier (plan 35 E6); each unconfigured without its key */
  enrow: Enrow;
  icypeas: Icypeas;
  reoon: Reoon;
  semanticScholar: SemanticScholar;
  village: Village;
  embed: Embed;
  /** the student's own mailbox (plan 29 §B2.6): a no-op until RESEND_API_KEY is set */
  mailer: Mailer;
  /** undefined when Orbit's Google client is not configured */
  google?: GoogleConfig;
  tokens?: TokenSource;
  /** a prepared Anthropic client (tests), for the web sourcing chain */
  anthropic?: Anthropic;
  /** web sources handed in (tests); otherwise built from the keys */
  web?: WebSource[];
  /** the swarm limit, when env.linkedinTarget is set: the Unipile client asks it, and so do direct profile reads */
  targetTake?: TargetTake;
}

interface SupabaseAi {
  ai?: { Session: new (model: string) => { run(text: string, opts: object): Promise<unknown> } };
}

/** The Edge Runtime's built-in gte-small (`Supabase.ai.Session`); null outside the runtime. */
export function supabaseEmbed(): Embed {
  let session: { run(text: string, opts: object): Promise<unknown> } | undefined;
  return async (text) => {
    const S = (globalThis as { Supabase?: SupabaseAi }).Supabase;
    if (!S?.ai) return null;
    session ??= new S.ai.Session('gte-small');
    const out = await session.run(text, { mean_pool: true, normalize: true });
    if (!out || typeof (out as ArrayLike<number>).length !== 'number') return null;
    return Array.from(out as ArrayLike<number>, Number);
  };
}

/** Google OAuth config from the agent env, or undefined when any part is missing. */
export function googleConfigOf(
  env: AgentEnv,
  doFetch?: typeof fetch,
  now?: () => Date,
): GoogleConfig | undefined {
  if (!env.googleClientId || !env.googleClientSecret || !env.googleRedirectUri) return undefined;
  return {
    clientId: env.googleClientId,
    clientSecret: env.googleClientSecret,
    redirectUri: env.googleRedirectUri,
    fetch: doFetch,
    now,
  };
}

// token sources cache access tokens per user and Village caches its bearer token for 50 minutes: keep one of each
// per config for the life of the function instance
const tokenSources = new WeakMap<object, TokenSource>();
const villages = new WeakMap<object, Village>();

/** The most any outside call without a limit of its own may take, in a request or a job. */
const OUTSIDE_CALL_MS = 25_000;

export function makeServices(
  cfg: AgentConfig,
  base: { db: Db; now?: () => Date; queue?: Queue; behind?: Behind },
): Services {
  const now = base.now ?? (() => new Date());
  const doFetch = composioFetch(timedFetch(cfg.fetch ?? ((...a) => fetch(...a)), OUTSIDE_CALL_MS), {
    apiKey: cfg.env.composioKey,
    db: base.db,
  });
  const p = { fetch: doFetch, sleep: cfg.sleep, random: cfg.random, clock: () => now().getTime() };
  // each paid provider answers budget_exceeded (reason 'off') while its switch is off (switches.ts, plan 34 A5)
  const gate = (name: Parameters<typeof switchGate>[1]) => switchGate(base.db, name);
  const env = cfg.env;
  const google = googleConfigOf(env, doFetch, now);
  let tokens = cfg.tokens;
  if (!tokens && google) {
    tokens = tokenSources.get(cfg) ?? googleTokenSource(google, { db: base.db, vault: sqlVault(base.db) });
    tokenSources.set(cfg, tokens);
  }
  const targetTake = env.linkedinTarget ? sqlTargetTake(base.db, env.linkedinTarget, { now }) : undefined;
  return {
    db: base.db,
    queue: base.queue ?? sqlQueue(base.db),
    now,
    fetch: doFetch,
    random: cfg.random ?? Math.random,
    sleep: cfg.sleep ?? defaultSleep,
    env,
    claude: makeClaude({
      apiKey: env.anthropicKey,
      db: base.db,
      fetch: cfg.fetch,
      now,
      client: cfg.anthropic,
      enabled: gate('anthropic'),
      batch: env.claudeBatch !== undefined && batchFlagOn(env.claudeBatch),
      behind: base.behind,
    }),
    exa: createExa({ ...p, apiKey: env.exaKey, gate: gate('exa') }),
    unipile: createUnipileResearch({
      ...p,
      apiKey: env.unipileKey,
      baseUrl: env.unipileBase,
      gate: gate('unipile_reads'),
      targetTake,
    }),
    apollo: createApollo({ ...p, apiKey: env.apolloKey, gate: gate('apollo') }),
    hunter: createHunter({ ...p, apiKey: env.hunterKey, gate: gate('hunter') }),
    enrow: createEnrow({ ...p, apiKey: env.enrowKey, gate: gate('enrow') }),
    icypeas: createIcypeas({ ...p, apiKey: env.icypeasKey, gate: gate('icypeas') }),
    reoon: createReoon({ ...p, apiKey: env.reoonKey, gate: gate('reoon') }),
    semanticScholar: createSemanticScholar({ ...p, apiKey: env.semanticScholarKey, anonymous: true }),
    village: villageFor(cfg, () =>
      createVillage({ ...p, secretKey: env.villageKey, baseUrl: env.villageBase, gate: gate('village') }),
    ),
    embed: cfg.embed ?? supabaseEmbed(),
    mailer: makeMailer(env, doFetch),
    google,
    tokens,
    anthropic: cfg.anthropic,
    web: cfg.web,
    targetTake,
  };
}

function villageFor(cfg: AgentConfig, make: () => Village): Village {
  let v = villages.get(cfg);
  if (!v) {
    v = make();
    villages.set(cfg, v);
  }
  return v;
}

/** The secrets the agent env reads, by name. */
export const AGENT_SECRET_NAMES = [
  'ORBIT_ANTHROPIC_API_KEY',
  'EXA_API_KEY',
  'UNIPILE_API_KEY',
  'UNIPILE_BASE_URL',
  'APOLLO_API_KEY',
  'HUNTER_API_KEY',
  'ENROW_API_KEY',
  'ICYPEAS_API_KEY',
  'REOON_API_KEY',
  'ORBIT_CLAUDE_BATCH',
  'SEMANTIC_SCHOLAR_API_KEY',
  'VILLAGE_SECRET_KEY',
  'VILLAGE_BASE_URL',
  'RESEND_API_KEY',
  'RESEND_FROM',
  'RESEND_REPLY_TO',
  'SERPER_API_KEY',
  'PARALLEL_API_KEY',
  'COMPOSIO_API_KEY',
  'COMPOSIO_GOOGLE_AUTH_CONFIG',
  'COMPOSIO_GMAIL_AUTH_CONFIG',
  'COMPOSIO_CALENDAR_AUTH_CONFIG',
  'COMPOSIO_MAX_STUDENTS',
] as const;

/**
 * The agent env with each key taken from the function's environment when set, else from the copy kept in
 * orbit_private.secrets (public.orbit_secret, service role only), read in one round trip. Without this, a key stored
 * once for every function (Orbit's Claude key is) left research, sourcing's web search and drafting unconfigured.
 */
export async function agentEnvWithSecrets(
  get: (name: string) => string | undefined,
  db: Db | undefined,
): Promise<AgentEnv> {
  const stored = new Map<string, string>();
  const missing = AGENT_SECRET_NAMES.filter((n) => !get(n));
  if (db && missing.length) {
    try {
      const rows = await db.sql<{ n: string; v: string | null }>`
        select n, public.orbit_secret(n) as v from unnest(${missing as unknown as string[]}::text[]) as n`;
      for (const r of rows) if (r.v) stored.set(r.n, r.v);
    } catch {
      // no orbit_secret here: the env alone, as before
    }
  }
  return agentEnvFrom((name) => get(name) || stored.get(name));
}

/** The agent env from a function's environment (`Deno.env.get`). */
export function agentEnvFrom(get: (name: string) => string | undefined): AgentEnv {
  const supabaseUrl = get('SUPABASE_URL');
  const serviceKey = get('SUPABASE_SERVICE_ROLE_KEY');
  return {
    anthropicKey: get('ORBIT_ANTHROPIC_API_KEY') ?? get('ANTHROPIC_API_KEY'),
    exaKey: get('EXA_API_KEY'),
    unipileKey: get('UNIPILE_API_KEY'),
    unipileBase: get('UNIPILE_BASE_URL'),
    apolloKey: get('APOLLO_API_KEY'),
    hunterKey: get('HUNTER_API_KEY'),
    enrowKey: get('ENROW_API_KEY'),
    icypeasKey: get('ICYPEAS_API_KEY'),
    reoonKey: get('REOON_API_KEY'),
    claudeBatch: get('ORBIT_CLAUDE_BATCH') ?? 'on',
    semanticScholarKey: get('SEMANTIC_SCHOLAR_API_KEY'),
    villageKey: get('VILLAGE_SECRET_KEY'),
    villageBase: get('VILLAGE_BASE_URL'),
    googleClientId: get('ORBIT_GOOGLE_CLIENT_ID'),
    googleClientSecret: get('ORBIT_GOOGLE_CLIENT_SECRET'),
    googleRedirectUri:
      get('ORBIT_GOOGLE_REDIRECT_URI') ??
      (supabaseUrl ? `${supabaseUrl}/functions/v1/orbit-api/auth/google/callback` : undefined),
    resendKey: get('RESEND_API_KEY'),
    resendFrom: get('RESEND_FROM'),
    resendReplyTo: get('RESEND_REPLY_TO'),
    pictureStore: supabaseUrl && serviceKey ? { url: supabaseUrl, serviceKey } : undefined,
    serperKey: get('SERPER_API_KEY'),
    parallelKey: get('PARALLEL_API_KEY'),
    composioKey: get('COMPOSIO_API_KEY'),
    composioGoogleConfig: get('COMPOSIO_GOOGLE_AUTH_CONFIG'),
    composioMailConfig: get('COMPOSIO_GMAIL_AUTH_CONFIG'),
    composioCalendarConfig: get('COMPOSIO_CALENDAR_AUTH_CONFIG'),
    composioMaxStudents: get('COMPOSIO_MAX_STUDENTS'),
  };
}
