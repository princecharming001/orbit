/**
 * The automated LinkedIn warm-up (docs/plan/13-linkedin-warm-up.md §8, _shared/warmup/warmup.ts):
 *   POST /warmups/go {personId, source?, warmUpDays?}  → {ok: true, run, already?} | {ok: false, reason}
 *        the one click: makes the plan (or reuses a fresh one) and starts it in one call. The profile view and the
 *        like are scheduled; the comment Orbit drafted waits for the student's OK (/warmups/comment). A run already
 *        under way for the person is the answer, marked `already`.
 *   POST /warmups/preview {personId, warmUpDays?}  → {ok: true, preview} | {ok: false, reason, run?}
 *        reads the person's recent posts once from the student's own LinkedIn, picks one and drafts the comment.
 *        Nothing is scheduled and nothing is posted. A fresh preview is answered again as it is.
 *   POST /warmups/start {warmupId, personId?, comment?} → {ok: true, run} | {ok: false, reason, run?}
 *        `comment` is the text the student approved (edited or not), or null to leave it out; unset, the drafted
 *        comment waits for the OK. It is stored as it came and is the only text the run ever posts. A preview that
 *        is gone is made again for `personId`.
 *   POST /warmups/comment {warmupId, comment}       → {ok: true, run} | {ok: false, reason, run?}
 *        the student's OK of the exact words (the draft or their edit), or null to skip the comment, before its
 *        step is due. Stored once; never changed after.
 *   POST /warmups/stop {warmupId | personId}        → {stopped, run?}
 *   POST /warmups/told {warmupId}                   → {ok}: the student saw that it is done
 */
import { badRequest, json } from '../../_shared/http.ts';
import {
  approveWarmupComment,
  goWarmup,
  markWarmupTold,
  previewWarmup,
  startWarmup,
  stopWarmup,
} from '../../_shared/warmup/warmup.ts';
import type { Ctx, Route } from '../api.ts';
import { body, optUuid, uuid } from './body.ts';

function warmUpDays(b: Record<string, unknown>): number | undefined {
  const days = b.warmUpDays;
  if (days !== undefined && (!Number.isInteger(days) || Number(days) < 2 || Number(days) > 10))
    throw badRequest('warmUpDays is a whole number from 2 to 10');
  return days as number | undefined;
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
  return json(
    200,
    await goWarmup(ctx.services(), ctx.userId!, personId, { warmUpDays: warmUpDays(b), source: source(b) }),
  );
}

async function preview(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const personId = uuid(b, 'personId');
  return json(200, await previewWarmup(ctx.services(), ctx.userId!, personId, { warmUpDays: warmUpDays(b) }));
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
  '/warmups/preview': { method: 'POST', auth: true, run: preview },
  '/warmups/start': { method: 'POST', auth: true, run: start },
  '/warmups/comment': { method: 'POST', auth: true, run: comment },
  '/warmups/stop': { method: 'POST', auth: true, run: stop },
  '/warmups/told': { method: 'POST', auth: true, run: told },
};
