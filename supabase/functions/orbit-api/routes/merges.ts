/**
 * The merges Orbit made on its own, and taking one back (People, "Merged for you"):
 *   POST /people/merged {}           → {merged: [{id, personId, mergedId, name, at, by}]}: the last 30 days, newest first, at
 *                                      most 20, only the ones that can still be undone
 *   POST /people/unmerge {mergeId}   → {undone: true, personId, restoredId}: both people are back as they were, what
 *                                      came in since stays with the person kept, and the two are never merged again
 *                                      (ingest/unmerge.ts). 404 when there is no such merge, 409 when it cannot be
 *                                      undone any more (already undone, or the person kept is gone).
 */
import { HttpError, json } from '../../_shared/http.ts';
import { mergedForYou, unmergePeople } from '../../_shared/ingest/unmerge.ts';
import { sqlQueue } from '../../_shared/queue.ts';
import type { Ctx, Route } from '../api.ts';
import { body, text } from './body.ts';

async function merged(ctx: Ctx): Promise<Response> {
  return json(200, { merged: await mergedForYou(ctx.db, ctx.userId!, ctx.now()) });
}

async function unmerge(ctx: Ctx): Promise<Response> {
  const mergeId = text(await body(ctx), 'mergeId', 20);
  const userId = ctx.userId!;
  const r = await unmergePeople(ctx.db, userId, mergeId);
  if (r.status === 'not_found') throw new HttpError(404, 'not_found', 'no such merge');
  if (r.status !== 'undone') throw new HttpError(409, 'cannot_undo', 'This merge can no longer be undone.');
  // each one's closeness and ties, from what is theirs again; the undo stands whether or not this is queued
  await sqlQueue(ctx.db)
    .enqueue({
      kind: 'score.person',
      userId,
      payload: { personIds: [r.kept, r.restored] },
      dedupeKey: `score.person:unmerge:${mergeId}`,
    })
    .catch((e) => console.warn('[orbit unmerge] rescore', e instanceof Error ? e.message : e));
  return json(200, { undone: true, personId: r.kept, restoredId: r.restored });
}

export const mergeRoutes: Record<string, Route> = {
  '/people/merged': { method: 'POST', auth: true, run: merged },
  '/people/unmerge': { method: 'POST', auth: true, run: unmerge },
};
