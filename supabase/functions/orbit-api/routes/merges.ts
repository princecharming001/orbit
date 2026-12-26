/**
 * Merges and taking one back (People, "Merged for you"):
 *   POST /people/merged {}           → {merged: [{id, personId, mergedId, name, at, by}]}: the last 30 days, newest first, at
 *                                      most 20, only the ones that can still be undone
 *   POST /people/unmerge {mergeId}   → {undone: true, personId, restoredId}: both people are back as they were, what
 *                                      came in since stays with the person kept, and the two are never merged again
 *                                      (ingest/unmerge.ts). 404 when there is no such merge, 409 when it cannot be
 *                                      undone any more (already undone, or the person kept is gone).
 *   POST /people/merge {keep, merge} → {mergeId}: the student said the two are one person (a call matched to someone in
 *                                      Conversations). 404 when either is not a person of theirs, 409 when one has an
 *                                      Instagram or X account attached.
 */
import { HttpError, json } from '../../_shared/http.ts';
import { mergePeople } from '../../_shared/ingest/people.ts';
import { mergedForYou, unmergePeople } from '../../_shared/ingest/unmerge.ts';
import { sqlQueue } from '../../_shared/queue.ts';
import { SocialMergeRefused } from '../../_shared/social/links.ts';
import type { Ctx, Route } from '../api.ts';
import { body, text, uuid } from './body.ts';

async function merged(ctx: Ctx): Promise<Response> {
  return json(200, { merged: await mergedForYou(ctx.db, ctx.userId!, ctx.now()) });
}

async function merge(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const keep = uuid(b, 'keep').toLowerCase();
  const loser = uuid(b, 'merge').toLowerCase();
  const userId = ctx.userId!;
  if (keep === loser) throw new HttpError(400, 'bad_request', 'keep and merge are the same person');
  const live = await ctx.db.sql`
    select 1 from orbit.people
     where user_id = ${userId}::uuid and id = any(${[keep, loser]}::uuid[]) and not is_self
       and deleted_at is null and merged_into is null`;
  if (live.length !== 2) throw new HttpError(404, 'not_found', 'no such person');
  try {
    await mergePeople(ctx.db, userId, keep, loser, { byStudent: true });
  } catch (e) {
    if (e instanceof SocialMergeRefused)
      throw new HttpError(409, 'cannot_merge', 'One of them has an Instagram or X account attached.');
    throw e;
  }
  const [m] = await ctx.db.sql<{ id: string }>`
    select id::text as id from orbit.audit_log
     where user_id = ${userId}::uuid and action = 'people.merge' and target_id = ${keep}
       and details->>'merged' = ${loser}
     order by audit_log.id desc limit 1`;
  await sqlQueue(ctx.db)
    .enqueue({
      kind: 'score.person',
      userId,
      payload: { personIds: [keep] },
      dedupeKey: `score.person:merge:${m!.id}`,
    })
    .catch((e) => console.warn('[orbit merge] rescore', e instanceof Error ? e.message : e));
  return json(200, { mergeId: m!.id });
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
  '/people/merge': { method: 'POST', auth: true, run: merge },
  '/people/unmerge': { method: 'POST', auth: true, run: unmerge },
};
