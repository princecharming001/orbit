/**
 * The warm-up Orbit runs (docs/plan/13-linkedin-warm-up.md §8, _shared/warmup/warmup.ts):
 *   POST /warmups/go {personId, source?, note?, followUp?, needsRequest?}  → {ok: true, run, already?} | {ok: false, reason}
 *        the one press of Warm up: makes the plan (or reuses a fresh one) and starts it in one call. Day 1 the
 *        profile view and the like, day 2 the connection request with `note`; `followUp` is kept for after the
 *        accept. `needsRequest: false` (they can be messaged already) ends the run with their message instead. A run
 *        already under way for the person is the answer, marked `already`.
 *        background: true: {ok: true, pending: true, jobId} once Orbit's own checks passed; LinkedIn is read and the
 *        plan started behind the answer, and POST /actions/result {jobId} has the answer above.
 *   POST /warmups/words {warmupId | personId, note?, followUp?}  → {ok: true, run} | {ok: false, reason, run?}
 *        the student's change to the note (at most 200 characters) or the follow-up, before the request goes.
 *   POST /warmups/now {warmupId | personId}  → {ok: true, run} | {ok: false, reason, run?}
 *        "Send request now": the steps before the request are left out and the request is due at once.
 *   POST /warmups/preview {personId, needsRequest?}  → {ok: true, preview} | {ok: false, reason, run?}
 *        reads the person's recent posts once from the student's own LinkedIn and picks one. Nothing is scheduled.
 *   POST /warmups/start {warmupId, personId?, note?, followUp?} → {ok: true, run} | {ok: false, reason, run?}
 *        starts a preview. A preview that is gone is made again for `personId`.
 *   POST /warmups/comment {warmupId, comment}       → {ok: true, run} | {ok: false, reason, run?}
 *        a run from before posted a comment the student approved: their OK of the exact words, or null to skip it.
 *   POST /warmups/stop {warmupId | personId}        → {stopped, run?}
 *   POST /warmups/told {warmupId}                   → {ok}: the student saw that it is done
 */
import { startAction } from '../../_shared/actions.ts';
import { behindOf } from '../../_shared/behind.ts';
import { badRequest, json } from '../../_shared/http.ts';
import {
  approveWarmupComment,
  goWarmup,
  markWarmupTold,
  previewWarmup,
  sendWarmupNow,
  setWarmupWords,
  startWarmup,
  stopWarmup,
  warmupAtOnce,
} from '../../_shared/warmup/warmup.ts';
import type { Ctx, Route } from '../api.ts';
import { body, optUuid, uuid } from './body.ts';

/** The request's note and the follow-up, when sent: text, or null for none. */
function words(b: Record<string, unknown>): { note?: string | null; followUp?: string | null } {
  const out: { note?: string | null; followUp?: string | null } = {};
  for (const k of ['note', 'followUp'] as const) {
    if (!(k in b)) continue;
    if (b[k] !== null && typeof b[k] !== 'string') throw badRequest(`${k} is text, or null for none`);
    out[k] = b[k] as string | null;
  }
  return out;
}

function needsRequest(b: Record<string, unknown>): boolean | undefined {
  if (b.needsRequest === undefined) return undefined;
  if (typeof b.needsRequest !== 'boolean') throw badRequest('needsRequest is true or false');
  return b.needsRequest;
}

/** Where the click came from (kept in the audit log): a short word, or nothing. */
function source(b: Record<string, unknown>): string | undefined {
  const s = b.source;
  if (s === undefined || s === null) return undefined;
  if (typeof s !== 'string' || !/^[a-z_]{1,32}$/.test(s)) throw badRequest('source is a short word');
  return s;
}

async function go(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const personId = uuid(b, 'personId');
  const s = ctx.services();
  const opts = { source: source(b), ...words(b), needsRequest: needsRequest(b) };
  const behind = b.background === true ? behindOf(ctx.waitUntil) : undefined;
  if (!behind) return json(200, await goWarmup(s, ctx.userId!, personId, opts));
  // what Orbit can say without LinkedIn is said now; the rest (their profile, their posts, the plan) runs behind
  const now = await warmupAtOnce(s, ctx.userId!, personId, opts);
  if (now) return json(200, now);
  const jobId = await startAction(s, ctx.userId!, 'warmup', { personId, opts }, behind, () =>
    goWarmup(s, ctx.userId!, personId, opts),
  );
  return json(200, { ok: true, pending: true, jobId });
}

async function preview(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const personId = uuid(b, 'personId');
  return json(
    200,
    await previewWarmup(ctx.services(), ctx.userId!, personId, { needsRequest: needsRequest(b) }),
  );
}

async function start(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const warmupId = optUuid(b, 'warmupId');
  const personId = optUuid(b, 'personId');
  if (!warmupId && !personId) throw badRequest('warmupId or personId is required');
  if ('comment' in b && b.comment !== null && typeof b.comment !== 'string')
    throw badRequest('comment is the text to post, or null to leave it out');
  return json(
    200,
    await startWarmup(ctx.services(), ctx.userId!, {
      warmupId,
      personId,
      ...('comment' in b ? { comment: b.comment as string | null } : {}),
      source: source(b),
      ...words(b),
      needsRequest: needsRequest(b),
    }),
  );
}

async function comment(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const warmupId = uuid(b, 'warmupId');
  if (b.comment !== null && typeof b.comment !== 'string')
    throw badRequest('comment is the text to post, or null to skip it');
  return json(
    200,
    await approveWarmupComment({ db: ctx.db, now: ctx.now }, ctx.userId!, {
      warmupId,
      comment: b.comment as string | null,
    }),
  );
}

async function setWords(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const warmupId = optUuid(b, 'warmupId');
  const personId = optUuid(b, 'personId');
  if (!warmupId && !personId) throw badRequest('warmupId or personId is required');
  return json(
    200,
    await setWarmupWords({ db: ctx.db, now: ctx.now }, ctx.userId!, { warmupId, personId, ...words(b) }),
  );
}

async function sendNow(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const warmupId = optUuid(b, 'warmupId');
  const personId = optUuid(b, 'personId');
  if (!warmupId && !personId) throw badRequest('warmupId or personId is required');
  return json(200, await sendWarmupNow({ db: ctx.db, now: ctx.now }, ctx.userId!, { warmupId, personId }));
}

async function stop(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const warmupId = optUuid(b, 'warmupId');
  const personId = optUuid(b, 'personId');
  if (!warmupId && !personId) throw badRequest('warmupId or personId is required');
  return json(200, await stopWarmup({ db: ctx.db, now: ctx.now }, ctx.userId!, { warmupId, personId }));
}

async function told(ctx: Ctx): Promise<Response> {
  const warmupId = uuid(await body(ctx), 'warmupId');
  return json(200, { ok: await markWarmupTold(ctx.db, ctx.userId!, warmupId, ctx.now()) });
}

export const warmupRoutes: Record<string, Route> = {
  '/warmups/go': { method: 'POST', auth: true, run: go },
  '/warmups/words': { method: 'POST', auth: true, run: setWords },
  '/warmups/now': { method: 'POST', auth: true, run: sendNow },
  '/warmups/preview': { method: 'POST', auth: true, run: preview },
  '/warmups/start': { method: 'POST', auth: true, run: start },
  '/warmups/comment': { method: 'POST', auth: true, run: comment },
  '/warmups/stop': { method: 'POST', auth: true, run: stop },
  '/warmups/told': { method: 'POST', auth: true, run: told },
};
