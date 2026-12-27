/**
 * Gmail jobs (§12.3). A student can connect several Google accounts: every job here works for one, named by
 * `payload.accountId` (the primary when a job names none), reads that account's mailbox, writes only its row and its
 * threads, and carries the account id in its dedupe keys, so one account's job is never dropped as another's.
 *
 * sync.gmail.backfill {phase?, restart?}
 *   Chained jobs over messages.list: phase `recent` (newer_than:90d), then `deep` (after 2 years ago, before 90 days
 *   ago, stopped at 50,000 messages), then `complete`. Each job reads one page of up to 250 ids, ingests the new
 *   ones (metadata first, full threads for networking candidates), then saves {phase, pageToken, done, total} in
 *   sync_state.gmail.backfill and queues the next page 5 s later. The place is saved only after what a job took is
 *   stored, so a job that dies is simply run again from the same place. A job that dies with the isolate (a page
 *   whose mail costs more CPU than one isolate is allowed) is run again on half as many messages, down to one, and
 *   a single message that kills two jobs by itself is left out (counted in `skipped`): {offset, at, chunk, tries}
 *   say how far into the page it is, the piece size carried on and how many jobs died on this piece. Until
 *   2026-12-24 such a page was read again whole each time and the import never moved past it.
 *   The first job also saves the starting
 *   historyId, attaches the send-as aliases to the self person, registers the Gmail watch (when GMAIL_PUBSUB_TOPIC is
 *   set) and queues the first calendar and contacts syncs. The end of the backfill queues score.user.
 *   Google's "too many requests" (a 429, or a 403 rateLimitExceeded / userRateLimitExceeded) after the client's own
 *   retries does not fail the job: the same page is queued again 2, 4, 8 ... minutes later (at most an hour apart, up
 *   to RATE_LIMIT_RETRIES times), with nothing lost. A backfill job set aside anyway (dead-lettered) marks the account
 *   sync_state.gmail.backfillStopped, so readiness says the import stopped and the student can start it again
 *   (POST /google/sync {mode: 'backfill'}); the next page stored clears it.
 *
 * sync.gmail.incremental {historyId?, reason?, renewWatch?}
 *   history.list from the stored historyId (messageAdded), then the backfill's per-message path; more than 250 new
 *   messages are taken 250 per job. A 404 (history too old) runs a 30-day `recent` backfill and resets historyId from
 *   users.getProfile. `renewWatch` renews the watch first (skipped quietly without a topic). Once the backfill is
 *   complete it also starts the one-time body fill below for a user who has not had it (or whose pass stopped).
 *
 * sync.gmail.fill_bodies {threadIds?}
 *   The text of messages stored without it, in networking threads only (_shared/ingest/fillBodies.ts). With
 *   `threadIds` (at most 10; queued by ingest for a networking thread it could not read in full): those threads.
 *   Without: one step of the user's one-time pass, newest first over the networking threads of the last 180 days,
 *   20 threads a job, chained 5 s apart, its place kept in sync_state.gmail.bodyFill {phase, cursor, filled, at}.
 *   A pass whose state has not moved in an hour (its chain died) is started again from its cursor by the next poll.
 */

import { normalizeEmail } from '@orbit/core/text/normalize';
import { isUuid } from '../../_shared/crypto.ts';
import type { Db } from '../../_shared/db.ts';
import { type GmailApi, gmailApi } from '../../_shared/gmail.ts';
import { GoogleApiError, isRateLimited } from '../../_shared/googleApi.ts';
import {
  FILL_BATCH,
  FILL_JOB,
  FILL_THREADS_MAX,
  type FillCursor,
  fillThreadBodies,
  nextThreadsToFill,
  threadsToFill,
} from '../../_shared/ingest/fillBodies.ts';
import { ingestGmail } from '../../_shared/ingest/gmail.ts';
import { type Account, loadAccount, loadSelf, patchSyncState } from '../../_shared/ingest/util.ts';
import { supabaseEmbed } from '../../_shared/services.ts';
import type { Job, JobContext, JobHandler } from '../worker.ts';
import { googleFor, googleSkip, type HandlerDeps, JobSkipped, jobAccount, LONG_VT_SEC } from './deps.ts';

export const PAGE_SIZE = 250;
export const DEEP_CAP = 50_000;
export const CHAIN_DELAY_SEC = 5;
export const RECOVERY_DAYS = 30;
/**
 * An account connected through Composio pays for every read, and a message is a read of its own. Its first import takes
 * the last 90 days only, at most this many messages, and a sync job takes this many new ones.
 */
export const COMPOSIO_IMPORT_MAX = 600;
export const COMPOSIO_BATCH = 60;
/** Mail Google sorts out of the main inbox: not read for such an account, unless its thread is one Orbit has. */
const SORTED_AWAY = ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_FORUMS', 'CATEGORY_UPDATES'];
const MAIN_MAIL_ONLY = ' -category:promotions -category:social -category:forums -category:updates';

/**
 * A backfill page Google refused for its rate limit is queued again this many times, the waits doubling from
 * RATE_LIMIT_BASE_SEC up to RATE_LIMIT_MAX_SEC (2, 4, 8, 16, 32, 60, 60, 60 minutes: about four and a half hours in
 * all). After that the job fails as any other, and the worker's own retries and dead letter follow.
 */
export const RATE_LIMIT_RETRIES = 8;
export const RATE_LIMIT_BASE_SEC = 120;
export const RATE_LIMIT_MAX_SEC = 3600;
export const rateLimitDelaySec = (tries: number) =>
  Math.min(RATE_LIMIT_MAX_SEC, RATE_LIMIT_BASE_SEC * 2 ** Math.max(0, tries));

/** sync_state.gmail.backfillStopped: the backfill's job was set aside and nothing will run it again by itself. */
export interface BackfillStopped {
  /** when (ISO) */
  at: string;
  /** the worker's error, shortened */
  error: string;
}

/**
 * The worker's dead-letter hook for sync.gmail.backfill: marks the job's account (the primary when it names none) as
 * stopped. Never throws: the dead letter is already written.
 */
export async function markBackfillStopped(
  db: Db,
  job: Pick<Job, 'userId' | 'payload'>,
  error: string,
  now: Date,
) {
  if (!job.userId) return;
  const accountId = isUuid(job.payload.accountId) ? (job.payload.accountId as string) : undefined;
  const stopped: BackfillStopped = { at: now.toISOString(), error: error.slice(0, 200) };
  await patchSyncState(db, job.userId, 'google', 'gmail', { backfillStopped: stopped }, { accountId }).catch(
    () => undefined,
  );
}
const HISTORY_PAGES_MAX = 20;
const DAY = 86_400_000;

export interface BackfillState {
  phase: 'recent' | 'deep' | 'complete';
  pageToken: string | null;
  done: number;
  total: number | null;
  /** a recent pass narrower than 90 days (the 404 recovery) */
  days?: number;
  recovery?: boolean;
  /** an unfinished backfill to resume after a recovery pass */
  then?: BackfillState;
  capped?: boolean;
  /** how many messages of the current page (`pageToken`) are done already, when a page is taken in pieces */
  offset?: number;
  /** the id of the first message of the page not done yet: the place survives mail arriving or going meanwhile */
  at?: string;
  /** the piece size carried on, once a job died on a whole page: kept for the rest of the import */
  chunk?: number;
  /** jobs that started on the current piece and did not finish (they died with the isolate) */
  tries?: number;
  /** the job that started the current piece: its own rerun does not start the import over */
  startedBy?: number;
  /** messages left out because a job on that one message alone died twice */
  skipped?: number;
}

/** The piece size carried on is never under this (a single heavy message does not slow the rest of the import). */
export const MIN_PIECE = 25;

/**
 * How many messages one job takes: a whole page, halved for each job on this piece that died before finishing, down
 * to one message; `skip` once two jobs on that one message alone have died.
 *
 * A piece is parsed in memory and stored at its end, so a page whose mail costs more CPU than one isolate is allowed
 * (long threads read in full) died every time and was read again whole, for good. Half as many is half the work,
 * and what a piece stores is kept.
 */
export function pieceSize(chunk: number | undefined, tries: number): { size: number; skip: boolean } {
  const base = Math.min(PAGE_SIZE, Math.max(MIN_PIECE, Math.floor(chunk ?? PAGE_SIZE)));
  const raw = base / 2 ** Math.min(Math.max(0, tries), 30);
  return { size: Math.max(1, Math.floor(raw)), skip: raw < 0.5 };
}

/** The one-time body fill's place (sync_state.gmail.bodyFill). */
export interface BodyFillState {
  phase: 'running' | 'complete';
  cursor?: FillCursor;
  filled: number;
  /** when the pass last moved (ISO) */
  at: string;
}

/** A pass that has not moved in this long is taken to have stopped, and the next poll starts it again. */
export const FILL_STALE_MS = 60 * 60_000;

/** Whether the poll should start (or restart) the user's one-time body fill. */
export function bodyFillDue(state: BodyFillState | undefined, now: Date): boolean {
  if (!state) return true;
  if (state.phase === 'complete') return false;
  const at = Date.parse(state.at);
  return !Number.isFinite(at) || now.getTime() - at > FILL_STALE_MS;
}

const GMAIL_SCOPE = /gmail\.readonly$/;

async function account(job: Job, ctx: JobContext): Promise<{ userId: string; acct: Account }> {
  const { userId, acct } = await jobAccount(job, ctx);
  if (acct.status !== 'active') throw new JobSkipped(acct.status);
  if (!acct.scopes.some((s) => GMAIL_SCOPE.test(s))) throw new JobSkipped('missing_scope');
  return { userId, acct };
}

/** A query for one phase; Gmail takes epoch seconds in after:/before:. */
export function phaseQuery(bf: BackfillState, now: Date): string {
  if (bf.phase === 'recent') return `newer_than:${bf.days ?? 90}d -in:chats`;
  const sec = (ms: number) => Math.floor(ms / 1000);
  const t = now.getTime();
  return `after:${sec(t - 730 * DAY)} before:${sec(t - 90 * DAY)} -in:chats`;
}

const skipping = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (e) {
    return googleSkip(e);
  }
};

export function gmailHandlers(deps: HandlerDeps): Record<string, JobHandler> {
  const google = googleFor(deps);
  // the student's sent mail is embedded as it arrives, for the drafts' exemplars (plan 29 §B2.4a)
  const embed = deps.embed ?? supabaseEmbed();

  async function firstRun(api: GmailApi, userId: string, accountId: string, ctx: JobContext) {
    const self = await loadSelf(ctx.db, userId);
    // send-as aliases are the user too (§1.3)
    const aliases = await api.sendAs().catch((e) => {
      // an account without access to its settings still syncs; its aliases are just not known
      if (e instanceof GoogleApiError && e.status === 403) return [];
      throw e;
    });
    for (const s of aliases) {
      if (!s.sendAsEmail || !(s.isPrimary || s.verificationStatus === 'accepted')) continue;
      await ctx.db.sql`
        insert into orbit.person_identities (user_id, person_id, kind, value_norm, value_raw, source)
        values (${userId}::uuid, ${self.selfId}::uuid, 'email', ${normalizeEmail(s.sendAsEmail)}, ${s.sendAsEmail},
                'gmail_send_as')
        on conflict (user_id, kind, value_norm) do nothing`;
    }
    const acct = await loadAccount(ctx.db, userId, 'google', accountId);
    // Gmail pushes only to a topic of the app that was given access, which for a Composio account is not Orbit's
    if (!acct?.viaComposio) await renewWatch(api, userId, accountId, ctx);
    const scopes = acct?.scopes ?? [];
    if (scopes.some((s) => /calendar\.(readonly|events)$/.test(s)))
      await ctx.queue.enqueue({
        kind: 'sync.calendar',
        userId,
        payload: { reason: 'connect', accountId },
        dedupeKey: `calendar-connect:${userId}:${accountId}`,
      });
    if (scopes.some((s) => /contacts/.test(s)))
      await ctx.queue.enqueue({
        kind: 'sync.contacts',
        userId,
        payload: { reason: 'connect', accountId },
        dedupeKey: `contacts-connect:${userId}:${accountId}`,
      });
  }

  /** Registers (or renews) the Gmail watch of one account and saves when it ends, on that account's row only. */
  async function renewWatch(api: GmailApi, userId: string, accountId: string, ctx: JobContext) {
    if (!deps.gmailTopic) return;
    try {
      const w = await api.watch(deps.gmailTopic);
      const exp = Number(w.expiration);
      await ctx.db.sql`
        update orbit.integration_accounts
           set watch_expires_at = ${Number.isFinite(exp) && exp > 0 ? new Date(exp) : null}::timestamptz
         where id = ${accountId}::uuid and user_id = ${userId}::uuid and provider = 'google'`;
    } catch (e) {
      // a topic Google refuses (Pub/Sub not set up): the 10-minute poll still covers it (§12.7)
      if (e instanceof GoogleApiError && e.status < 500 && e.status !== 429) return;
      throw e;
    }
  }

  /** One backfill page; Google's rate limit queues the same page again later instead of failing the job. */
  async function backfill(job: Job, ctx: JobContext) {
    try {
      await backfillPage(job, ctx);
    } catch (e) {
      const tries = Number(job.payload.rateLimited ?? 0) || 0;
      if (!isRateLimited(e) || tries >= RATE_LIMIT_RETRIES || !job.userId) throw e;
      // the place is saved only after a page is stored, so the next job reads this page again from the same token
      const acct = typeof job.payload.accountId === 'string' ? job.payload.accountId : 'primary';
      await ctx.queue.enqueue(
        {
          kind: 'sync.gmail.backfill',
          userId: job.userId,
          payload: { ...job.payload, rateLimited: tries + 1 },
          dedupeKey: `gmail-backfill:${job.userId}:${acct}:rate:${tries + 1}:${job.msgId}`,
        },
        { delaySec: rateLimitDelaySec(tries) },
      );
    }
  }

  async function backfillPage(job: Job, ctx: JobContext) {
    const { userId, acct } = await account(job, ctx);
    const api = gmailApi(google(ctx.db), userId, acct.id);
    await ctx.queue.setVt(job.queue, job.msgId, LONG_VT_SEC);
    const now = ctx.now();
    const gm = acct.syncState.gmail ?? {};
    let bf = gm.backfill as BackfillState | undefined;
    if (bf?.phase === 'complete' && !job.payload.restart) return;
    const first = !bf && !gm.historyId;
    // a restart begins the import again, but not when this same job already began it and died: it carries on
    if (!bf || (job.payload.restart && bf.startedBy !== job.msgId))
      bf = {
        phase: job.payload.phase === 'deep' ? 'deep' : 'recent',
        pageToken: null,
        done: 0,
        total: null,
      };
    if (!gm.historyId) {
      const profile = await api.profile();
      await patchSyncState(
        ctx.db,
        userId,
        'google',
        'gmail',
        { historyId: profile.historyId },
        { accountId: acct.id },
      );
    }
    if (first) await firstRun(api, userId, acct.id, ctx);

    // said before the work: a job that dies with the isolate leaves this count behind, and the next one on this
    // piece takes half as many. A job that fails with an error takes it back (below): only a death halves.
    const { tries: died = 0, startedBy: _job, ...place } = bf;
    const { size: piece, skip } = pieceSize(bf.chunk, died);
    const size = acct.viaComposio ? Math.max(1, Math.min(piece, COMPOSIO_IMPORT_MAX - bf.done)) : piece;
    const saveTries = (tries: number) =>
      patchSyncState(
        ctx.db,
        userId,
        'google',
        'gmail',
        { backfill: { ...place, tries, startedBy: job.msgId } satisfies BackfillState },
        { accountId: acct.id },
      );
    await saveTries(died + 1);
    let page: Awaited<ReturnType<GmailApi['list']>>;
    let taken: number;
    let offset: number;
    let rest: { id: string }[];
    try {
      page = await api.list(phaseQuery(bf, now) + (acct.viaComposio ? MAIN_MAIL_ONLY : ''), {
        pageToken: bf.pageToken ?? undefined,
        maxResults: PAGE_SIZE,
      });
      const all = page.messages ?? [];
      const found = bf.at ? all.findIndex((m) => m.id === bf.at) : -1;
      offset = found >= 0 ? found : Math.min(bf.offset ?? 0, all.length);
      const refs = all.slice(offset, offset + size);
      taken = refs.length;
      rest = all.slice(offset + taken);
      // one message that killed two jobs by itself is left out, so the import goes on past it
      if (!skip)
        await ingestGmail(
          {
            db: ctx.db,
            queue: ctx.queue,
            api,
            userId,
            accountId: acct.id,
            now,
            jobKey: `gmail:${job.msgId}`,
            history: true,
            embed,
          },
          refs,
        );
    } catch (e) {
      await saveTries(died).catch(() => undefined);
      throw e;
    }
    const done = bf.done + taken;
    const estimate = page.resultSizeEstimate ?? null;
    const total =
      bf.total ??
      (estimate === null
        ? null
        : acct.viaComposio
          ? Math.min(estimate, COMPOSIO_IMPORT_MAX)
          : bf.phase === 'deep'
            ? Math.min(estimate, DEEP_CAP)
            : estimate);
    // a piece under a whole page is carried on for the rest of this mailbox's import: its mail is the heavy kind
    const carry = {
      ...(piece < PAGE_SIZE ? { chunk: Math.max(piece, MIN_PIECE) } : {}),
      ...(skip && taken ? { skipped: (bf.skipped ?? 0) + taken } : {}),
    };
    const { offset: _o, at: _a, ...onPage } = place;
    let next: BackfillState;
    const capped = acct.viaComposio ? done >= COMPOSIO_IMPORT_MAX : bf.phase === 'deep' && done >= DEEP_CAP;
    const more = (rest.length > 0 || !!page.nextPageToken) && !capped;
    if (more && rest.length)
      next = { ...onPage, done, total, offset: offset + taken, at: rest[0]!.id, ...carry };
    else if (more) next = { ...onPage, pageToken: page.nextPageToken!, done, total, ...carry };
    else if (bf.phase === 'recent' && !bf.recovery && !acct.viaComposio) {
      const { chunk, skipped } = { ...onPage, ...carry };
      next = {
        phase: 'deep',
        pageToken: null,
        done: 0,
        total: null,
        ...(chunk ? { chunk } : {}),
        ...(skipped ? { skipped } : {}),
      };
    } else if (bf.recovery && bf.then) next = bf.then;
    else
      next = {
        phase: 'complete',
        pageToken: null,
        done,
        total: total === null ? done : Math.max(total, done),
        ...((bf.phase === 'deep' || capped) && (page.nextPageToken || rest.length) ? { capped: true } : {}),
        ...(carry.skipped || bf.skipped ? { skipped: carry.skipped ?? bf.skipped } : {}),
      };
    await patchSyncState(
      ctx.db,
      userId,
      'google',
      'gmail',
      // a page stored: the import is moving again, whatever stopped it before
      { backfill: next, backfillStopped: null },
      { lastSyncedAt: now, lastError: null, accountId: acct.id },
    );
    if (next.phase !== 'complete')
      await ctx.queue.enqueue(
        {
          kind: 'sync.gmail.backfill',
          userId,
          payload: { phase: next.phase, accountId: acct.id },
          dedupeKey: `gmail-backfill:${userId}:${acct.id}:${next.phase}:${next.done}:${job.msgId}`,
        },
        { delaySec: CHAIN_DELAY_SEC },
      );
    else
      await ctx.queue.enqueue({
        kind: 'score.user',
        userId,
        payload: { reason: 'backfill' },
        dedupeKey: `score.user:${userId}:backfill:${now.toISOString().slice(0, 13)}`,
      });
  }

  async function recover(api: GmailApi, userId: string, acct: Account, job: Job, ctx: JobContext) {
    const profile = await api.profile();
    const prev = acct.syncState.gmail?.backfill as BackfillState | undefined;
    const then = prev && prev.phase !== 'complete' && !prev.recovery ? prev : undefined;
    await patchSyncState(
      ctx.db,
      userId,
      'google',
      'gmail',
      {
        historyId: profile.historyId,
        backfill: {
          phase: 'recent',
          days: RECOVERY_DAYS,
          recovery: true,
          pageToken: null,
          done: 0,
          total: null,
          ...(then ? { then } : {}),
        } satisfies BackfillState,
      },
      { accountId: acct.id },
    );
    await ctx.queue.enqueue({
      kind: 'sync.gmail.backfill',
      userId,
      payload: { phase: 'recent', recovery: true, accountId: acct.id },
      dedupeKey: `gmail-recovery:${userId}:${acct.id}:${profile.historyId}:${job.msgId}`,
    });
  }

  async function incremental(job: Job, ctx: JobContext) {
    const { userId, acct } = await account(job, ctx);
    const api = gmailApi(google(ctx.db), userId, acct.id);
    await ctx.queue.setVt(job.queue, job.msgId, LONG_VT_SEC);
    const now = ctx.now();
    if (job.payload.renewWatch && !acct.viaComposio) await renewWatch(api, userId, acct.id, ctx);
    const gm = acct.syncState.gmail ?? {};
    // the one-time pass that fills the text of networking mail stored without it, once the backfill is done
    const fill = gm.bodyFill as BodyFillState | undefined;
    if (
      !acct.viaComposio &&
      (gm.backfill as BackfillState | undefined)?.phase === 'complete' &&
      bodyFillDue(fill, now)
    ) {
      await patchSyncState(
        ctx.db,
        userId,
        'google',
        'gmail',
        {
          bodyFill: {
            ...fill,
            phase: 'running',
            filled: fill?.filled ?? 0,
            at: now.toISOString(),
          } satisfies BodyFillState,
        },
        { accountId: acct.id },
      );
      await ctx.queue.enqueue({
        kind: FILL_JOB,
        userId,
        payload: { accountId: acct.id },
        dedupeKey: `gmail-fill:${userId}:${acct.id}:start:${now.toISOString().slice(0, 13)}`,
      });
    }
    const start = typeof gm.historyId === 'string' ? gm.historyId : undefined;
    if (!start) {
      // never backfilled: the backfill sets the starting point
      if (!gm.backfill)
        await ctx.queue.enqueue({
          kind: 'sync.gmail.backfill',
          userId,
          payload: { phase: 'recent', accountId: acct.id },
          dedupeKey: `gmail-backfill:${userId}:${acct.id}:recent`,
        });
      return;
    }
    const refs: { id: string; threadId: string; sortedAway: boolean }[] = [];
    let latest = start;
    let lastRecord: string | undefined;
    let pageToken: string | undefined;
    for (let i = 0; i < HISTORY_PAGES_MAX; i++) {
      let page: Awaited<ReturnType<GmailApi['history']>>;
      try {
        page = await api.history(start, pageToken);
      } catch (e) {
        if (e instanceof GoogleApiError && e.status === 404) return recover(api, userId, acct, job, ctx);
        throw e;
      }
      for (const h of page.history ?? []) {
        lastRecord = h.id;
        for (const a of h.messagesAdded ?? []) {
          if ((a.message.labelIds ?? []).some((l) => ['DRAFT', 'SPAM', 'TRASH', 'CHAT'].includes(l)))
            continue;
          refs.push({
            id: a.message.id,
            threadId: a.message.threadId,
            sortedAway: acct.viaComposio && (a.message.labelIds ?? []).some((l) => SORTED_AWAY.includes(l)),
          });
        }
      }
      if (page.historyId) latest = page.historyId;
      pageToken = page.nextPageToken;
      if (!pageToken) break;
    }
    const away = [...new Set(refs.filter((r) => r.sortedAway).map((r) => r.threadId))];
    const known = new Set(
      away.length
        ? (
            await ctx.db.sql<{ external_id: string }>`
              select external_id from orbit.threads
               where user_id = ${userId}::uuid and provider = 'gmail' and external_id = any(${away}::text[])`
          ).map((r) => r.external_id)
        : [],
    );
    const ids = [...new Set(refs.filter((r) => !r.sortedAway || known.has(r.threadId)).map((r) => r.id))];
    const stored = new Set(
      (
        await ctx.db.sql<{ external_id: string }>`
          select external_id from orbit.messages
           where user_id = ${userId}::uuid and provider = 'gmail' and external_id = any(${ids}::text[])`
      ).map((r) => r.external_id),
    );
    const fresh = ids.filter((id) => !stored.has(id));
    const most = acct.viaComposio ? COMPOSIO_BATCH : PAGE_SIZE;
    const batch = fresh.slice(0, most);
    await ingestGmail(
      {
        db: ctx.db,
        queue: ctx.queue,
        api,
        userId,
        accountId: acct.id,
        now,
        jobKey: `gmail:${job.msgId}`,
        embed,
      },
      batch.map((id) => ({ id })),
    );
    // all new messages stored: move on to the newest history (or, past the page cap, to the last record read)
    const allStored = fresh.length <= most;
    const finished = allStored && !pageToken;
    const nextStart = allStored ? (pageToken ? lastRecord : latest) : undefined;
    await patchSyncState(ctx.db, userId, 'google', 'gmail', nextStart ? { historyId: nextStart } : {}, {
      lastSyncedAt: now,
      lastError: null,
      accountId: acct.id,
    });
    if (!finished)
      await ctx.queue.enqueue(
        {
          kind: 'sync.gmail.incremental',
          userId,
          payload: { reason: 'more', accountId: acct.id },
          dedupeKey: `gmail-more:${userId}:${acct.id}:${job.msgId}`,
        },
        { delaySec: CHAIN_DELAY_SEC },
      );
  }

  async function fillBodies(job: Job, ctx: JobContext) {
    const { userId, acct } = await account(job, ctx);
    const api = gmailApi(google(ctx.db), userId, acct.id);
    // only this account's threads: a thread is read from the mailbox it is in
    const own = { id: acct.id, primary: acct.isPrimary };
    await ctx.queue.setVt(job.queue, job.msgId, LONG_VT_SEC);
    // the threads ingest could not read in full
    if (Array.isArray(job.payload.threadIds)) {
      const ids = job.payload.threadIds.filter(isUuid).slice(0, FILL_THREADS_MAX);
      await fillThreadBodies(ctx.db, api, userId, await threadsToFill(ctx.db, userId, ids, own));
      return;
    }
    // one step of the one-time pass
    const now = ctx.now();
    const prev = acct.syncState.gmail?.bodyFill as BodyFillState | undefined;
    if (prev?.phase === 'complete') return;
    const batch = await nextThreadsToFill(ctx.db, userId, now, prev?.cursor, undefined, own);
    const r = batch.length ? await fillThreadBodies(ctx.db, api, userId, batch) : { filled: 0 };
    const filled = (prev?.filled ?? 0) + r.filled;
    const last = batch.at(-1);
    // a short batch was the last one
    const next: BodyFillState =
      last && batch.length >= FILL_BATCH
        ? { phase: 'running', cursor: { at: last.at, id: last.id }, filled, at: now.toISOString() }
        : { phase: 'complete', filled, at: now.toISOString() };
    await patchSyncState(ctx.db, userId, 'google', 'gmail', { bodyFill: next }, { accountId: acct.id });
    if (next.phase === 'running')
      await ctx.queue.enqueue(
        {
          kind: FILL_JOB,
          userId,
          payload: { accountId: acct.id },
          dedupeKey: `gmail-fill:${userId}:${acct.id}:${job.msgId}`,
        },
        { delaySec: CHAIN_DELAY_SEC },
      );
  }

  return {
    'sync.gmail.backfill': (job, ctx) => skipping(() => backfill(job, ctx)),
    'sync.gmail.incremental': (job, ctx) => skipping(() => incremental(job, ctx)),
    [FILL_JOB]: (job, ctx) => skipping(() => fillBodies(job, ctx)),
  };
}
