/**
 * The text of an email Orbit stored without it, read again from Gmail when a page shows it:
 *   POST /messages/fill {threadIds} → {filled, messages}
 *
 * At most 10 thread ids. Of those, only the student's own networking Gmail threads holding a message with no text are
 * read (threads.get format=full, 40 quota units each; _shared/ingest/fillBodies.ts), and only messages with no text
 * are written, as ingest would have written them. The messages filled come back shaped as /sync/pull shapes them, so
 * the browser stores them at once; their updated_at moves too, so the next pull brings them as well.
 *
 * Gmail reads are counted per student on top of the API's own limits: 30 threads a minute and 600 a day
 * (1,200 and 24,000 quota units). A call with nothing to read costs nothing. Google not connected, or without Gmail
 * read access, answers 409 not_connected; Google wanting a new sign-in answers 409 needs_reauth. Nothing here logs
 * content, names or addresses.
 */
import type { MessagesFillRefusal, MessagesFillResponse } from '@orbit/core/server/api';
import { gmailApi } from '../../_shared/gmail.ts';
import { NeedsReauth } from '../../_shared/google.ts';
import { googleAccounts, primaryGoogleId } from '../../_shared/googleAccounts.ts';
import { GoogleApiError, googleClient } from '../../_shared/googleApi.ts';
import { badRequest, HttpError, json } from '../../_shared/http.ts';
import { FILL_THREADS_MAX, fillThreadBodies, threadsToFill } from '../../_shared/ingest/fillBodies.ts';
import { userBuckets } from '../../_shared/ratelimit.ts';
import type { Ctx, Route } from '../api.ts';
import { PULL_BY_NAME, shapeRow } from '../tables.ts';
import { body, UUID } from './body.ts';

export const FILL_THREADS_PER_MINUTE = 30;
export const FILL_THREADS_PER_DAY = 600;

const refuse = (code: MessagesFillRefusal, message: string) => new HttpError(409, code, message);

function threadIdsOf(b: Record<string, unknown>): string[] {
  const v = b.threadIds;
  if (!Array.isArray(v) || !v.length) throw badRequest('threadIds is required');
  if (v.length > FILL_THREADS_MAX) throw badRequest(`at most ${FILL_THREADS_MAX} threads`);
  if (!v.every((x) => typeof x === 'string' && UUID.test(x))) throw badRequest('threadIds must be ids');
  return [...new Set((v as string[]).map((x) => x.toLowerCase()))];
}

async function fill(ctx: Ctx): Promise<Response> {
  const threadIds = threadIdsOf(await body(ctx));
  const userId = ctx.userId!;
  // a student may have several Google accounts: mail is readable while one of them can read it
  const accounts = (await googleAccounts(ctx.db, userId)).filter((a) =>
    a.scopes.some((s) => s.endsWith('gmail.readonly')),
  );
  const usable = accounts.filter((a) => a.status !== 'revoked');
  if (!usable.length) throw refuse('not_connected', 'connect Google to read this email');
  if (usable.every((a) => a.status === 'needs_reauth'))
    throw refuse('needs_reauth', 'sign in with Google again to read this email');
  if (!usable.some((a) => a.status === 'active'))
    throw refuse('not_connected', 'connect Google to read this email');

  const threads = await threadsToFill(ctx.db, userId, threadIds);
  if (!threads.length) return json(200, { filled: 0, messages: [] } satisfies MessagesFillResponse);

  const s = ctx.services();
  if (!s.tokens)
    throw new HttpError(503, 'unconfigured', 'Google is not set up on this server', {
      'x-orbit-connector': 'unconfigured',
    });

  // one count per thread read, on the student's own Gmail-read counters
  const now = ctx.now();
  const per = userBuckets('fill', ctx.who ?? userId, now, {
    perMinute: FILL_THREADS_PER_MINUTE,
    perDay: FILL_THREADS_PER_DAY,
  });
  let verdict: { allowed: boolean; over?: string };
  try {
    verdict = await ctx.take(threads.flatMap(() => per));
  } catch {
    throw new HttpError(503, 'unavailable', 'unavailable right now');
  }
  if (!verdict.allowed) {
    const minute = verdict.over?.includes(':min:') ?? false;
    throw new HttpError(
      429,
      'rate_limited',
      minute ? 'too many emails read at once, try again shortly' : "today's limit for reading email reached",
      { 'x-orbit-limit': minute ? 'minute' : 'day', ...(minute ? { 'retry-after': '30' } : {}) },
    );
  }

  // each thread is read from the mailbox that brought it in (no account: the primary's)
  const primary = (await primaryGoogleId(ctx.db, userId)) ?? undefined;
  const byAccount = new Map<string | undefined, typeof threads>();
  for (const t of threads) {
    const key = t.accountId ?? primary;
    byAccount.set(key, [...(byAccount.get(key) ?? []), t]);
  }
  const client = googleClient({ tokens: s.tokens, db: ctx.db, fetch: s.fetch });
  const filled: Awaited<ReturnType<typeof fillThreadBodies>> = { filled: 0, read: 0, messageIds: [] };
  try {
    for (const [accountId, group] of byAccount) {
      const one = await fillThreadBodies(ctx.db, gmailApi(client, userId, accountId), userId, group);
      filled.filled += one.filled;
      filled.read += one.read;
      filled.messageIds.push(...one.messageIds);
    }
  } catch (e) {
    if (e instanceof NeedsReauth)
      throw refuse('needs_reauth', 'sign in with Google again to read this email');
    if (e instanceof GoogleApiError) throw new HttpError(502, 'gmail_unavailable', 'Gmail did not answer');
    throw e;
  }
  const rows = filled.messageIds.length
    ? await ctx.db.query<{ row: Record<string, unknown> }>(
        `select to_jsonb(m) - 'embedding' as row from orbit.messages m
          where m.user_id = $1::uuid and m.id = any($2::uuid[])`,
        [userId, filled.messageIds],
      )
    : [];
  const table = PULL_BY_NAME.get('messages')!;
  return json(200, {
    filled: filled.filled,
    messages: rows.map((r) => shapeRow(table, r.row)),
  } satisfies MessagesFillResponse);
}

export const messageRoutes: Record<string, Route> = {
  '/messages/fill': { method: 'POST', auth: true, run: fill },
};
