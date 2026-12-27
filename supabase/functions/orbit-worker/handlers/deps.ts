/**
 * What the ingestion handlers need from the environment (main.ts wires it; tests pass fakes), and the error a
 * handler throws to end a job as `skipped` rather than failed: a provider that is not configured, an account that
 * is not connected or needs reconnecting. Such jobs are not retried.
 */
import type { OptionalSource } from '@orbit/core/sources';
import type { Claude } from '../../_shared/claude.ts';
import { composioFetch } from '../../_shared/composio.ts';
import { isUuid } from '../../_shared/crypto.ts';
import type { Db } from '../../_shared/db.ts';
import { NeedsReauth, type TokenSource } from '../../_shared/google.ts';
import {
  DailyCallsSpent,
  type GoogleClient,
  googleClient,
  type QuotaPacer,
} from '../../_shared/googleApi.ts';
import { type Account, loadAccount } from '../../_shared/ingest/util.ts';
import type { TargetLimits } from '../../_shared/linkedinTargets.ts';
import type { Embed } from '../../_shared/services.ts';
import type { Job, JobContext } from '../worker.ts';
import type { CostDigestDeps } from './cost.ts';
import type { XWorkerDeps } from './x.ts';

export interface HandlerDeps {
  fetch?: typeof fetch;
  /** Google access tokens; undefined when Orbit's Google client is not configured (Google jobs are skipped) */
  google?: TokenSource;
  /** COMPOSIO_API_KEY, for the accounts connected through Composio */
  composioKey?: string;
  /** GMAIL_PUBSUB_TOPIC; without it watch registration is skipped and Orbit relies on the 10-minute poll */
  gmailTopic?: string;
  unipile?: { apiKey?: string; baseUrl?: string };
  /** Supabase Storage for the shared company logos (SUPABASE_URL, the service role key): logos.sweep needs it */
  storage?: { url?: string; serviceKey?: string };
  claude?: Claude;
  /** milliseconds; pacing and per-job time budgets */
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  /** how long a paged sync job works before it saves its place and queues the rest (default 60 s) */
  jobBudgetMs?: number;
  /** gte-small for the student's sent mail (plan 29 §B2.4a); the Edge Runtime's own model when not given */
  embed?: Embed;
  /** the daily cost digest's mailer, owner and thresholds (plan 34 E2) */
  cost?: CostDigestDeps;
  /** parking idle LinkedIn links (plan 35 E5): ORBIT_LINKEDIN_PARK_DAYS as days (0 is off), and links a night */
  park?: { days?: number; perRun?: number };
  /** X's settings and the DM writer (plan 43 §5); X jobs are skipped without them */
  x?: XWorkerDeps;
  /** ORBIT_EXTRA_SOURCES (plan 43 §3.1), read once at cold start: the optional sources the owner offers */
  offered?: OptionalSource[];
  /**
   * The swarm limit's settings (ORBIT_LINKEDIN_TARGET_ACCOUNTS_PER_DAY, ORBIT_LINKEDIN_TARGET_GAP_SECONDS): the
   * background profile reads (search_reading, logos.user) ask public.orbit_linkedin_target_take before each one.
   * Undefined (tests): nothing is asked.
   */
  linkedinTarget?: TargetLimits;
}

export class JobSkipped extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'JobSkipped';
  }
}

/**
 * The Google account a job is for: `payload.accountId`, or the student's primary when the job names none (a job queued
 * before a student could have several accounts still runs). An id that is not one of the student's accounts is
 * "not_connected", as a disconnected account's queued jobs are.
 */
export async function jobAccount(job: Job, ctx: JobContext): Promise<{ userId: string; acct: Account }> {
  const userId = job.userId;
  if (!userId) throw new JobSkipped('no_user');
  const named = job.payload.accountId;
  if (named !== undefined && !isUuid(named)) throw new JobSkipped('not_connected');
  const acct = await loadAccount(ctx.db, userId, 'google', named as string | undefined);
  if (!acct) throw new JobSkipped('not_connected');
  return { userId, acct };
}

/**
 * What a Google job's error means for the job: an account that must be reconnected, or a Composio account that has
 * used its calls for today, ends it as skipped (the next poll goes on from the saved place). Anything else is thrown on.
 */
export function googleSkip(e: unknown): never {
  if (e instanceof NeedsReauth) throw new JobSkipped('needs_reauth');
  if (e instanceof DailyCallsSpent) throw new JobSkipped('daily_cap');
  throw e;
}

/** One Google client per handler set; pacers are kept per Google account across jobs. */
export function googleFor(deps: HandlerDeps): (db: Db) => GoogleClient {
  const pacers = new Map<string, QuotaPacer>();
  return (db) => {
    if (!deps.google) throw new JobSkipped('unconfigured');
    return googleClient({
      tokens: deps.google,
      db,
      fetch: composioFetch(deps.fetch ?? fetch, { apiKey: deps.composioKey, db, capped: true }),
      clock: deps.clock,
      sleep: deps.sleep,
      random: deps.random,
      pacers,
    });
  };
}

/** Long sync jobs take the message for up to 5 minutes so a second worker never runs the same page. */
export const LONG_VT_SEC = 300;
