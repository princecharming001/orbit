/**
 * Tie scores (§3):
 *   POST /scores/explain {personId}            → score, band, explanation, contributions, label, closeTo (who they
 *                                                are close to, with ids and full names, read live)
 *   POST /scores/label {personId, closeness}   → the user's own 1–5 label; re-scored at once from the stored
 *                                                features (the label's band midpoint, §3.5), else score.person queued;
 *                                                either way the person's warm-connector entry is built again
 */

import { ROUTABLE_TIE_KINDS } from '@orbit/core/graph/ties';
import { CLOSE_WITH_LIMIT, TIE_LABEL_MIDPOINTS, type TieBand, tieBand } from '@orbit/core/scoring/tieScore';
import type { ScoreCloseTo, ScoreExplainResponse } from '@orbit/core/server/api';
import { badRequest, HttpError, json } from '../../_shared/http.ts';
import { sqlQueue } from '../../_shared/queue.ts';
import { iso, num } from '../../_shared/rows.ts';
import { requestReads } from '../../_shared/search/reading.ts';
import { sourcesFor } from '../../_shared/sources/states.ts';
import type { Ctx, Route } from '../api.ts';
import { body, uuid } from './body.ts';

type ScoreRow = {
  score: number;
  band: string;
  features: Record<string, number> | null;
  contributions: Record<string, number> | null;
  explanation: string[];
  model_version: string;
  computed_at: Date;
  closeness: number | null;
};

async function scoreRow(ctx: Ctx, personId: string): Promise<ScoreRow | undefined> {
  const [r] = await ctx.db.sql<ScoreRow>`
    select ts.score, ts.band, ts.features, ts.contributions, ts.explanation, ts.model_version, ts.computed_at,
           tl.closeness
      from orbit.tie_scores ts
      left join orbit.tie_labels tl on tl.user_id = ts.user_id and tl.person_id = ts.person_id
     where ts.user_id = ${ctx.userId!}::uuid and ts.person_id = ${personId}::uuid`;
  return r;
}

/**
 * The people this person is close to right now, for the person page's links: the sentence "Close with people you're
 * close to" names them from the stored line, which has no ids. Same people as that sentence (the ones this person is
 * tied to by a routable tie, best score first, a score above zero), read for one person: not merged, deleted, hidden or
 * the student themselves, in People, and from a source in use. Their full names.
 */
async function closeToOf(ctx: Ctx, personId: string): Promise<ScoreCloseTo[]> {
  const userId = ctx.userId!;
  const src = await sourcesFor(ctx.db, userId, ctx.offered);
  const routable = [...ROUTABLE_TIE_KINDS];
  const rows = await ctx.db.sql<{ id: string; name: string }>`
    select o.id, o.display_name as name
      from (select b_person_id as other from orbit.ties
             where user_id = ${userId}::uuid and kind = any(${routable}::text[]) and a_person_id = ${personId}::uuid
               and kind <> all(${src.excluded.tieKinds}::text[])
            union
            select a_person_id from orbit.ties
             where user_id = ${userId}::uuid and kind = any(${routable}::text[]) and b_person_id = ${personId}::uuid
               and kind <> all(${src.excluded.tieKinds}::text[])) x
      join orbit.people o on o.id = x.other and o.user_id = ${userId}::uuid and o.merged_into is null
       and o.deleted_at is null and o.hidden_at is null and o.listed and not o.is_self
       and orbit.person_in_use(o.sources, o.source_account, ${src.hidden}::text[])
      join orbit.tie_scores s on s.user_id = ${userId}::uuid and s.person_id = x.other and s.score > 0
     order by s.score desc, o.display_name, o.id
     limit ${CLOSE_WITH_LIMIT}::int`;
  return rows.filter((r) => r.name.trim()).map((r) => ({ id: r.id, name: r.name }));
}

function explainOf(personId: string, r: ScoreRow, closeTo?: ScoreCloseTo[]): ScoreExplainResponse {
  const contributions: Record<string, number> = {};
  for (const [k, v] of Object.entries(r.contributions ?? {})) contributions[k] = num(v);
  return {
    personId,
    score: num(r.score),
    band: r.band as TieBand,
    explanation: r.explanation ?? [],
    contributions,
    modelVersion: r.model_version,
    computedAt: iso(r.computed_at)!,
    ...(r.closeness ? { labelled: r.closeness as 1 | 2 | 3 | 4 | 5 } : {}),
    ...(closeTo ? { closeTo } : {}),
  };
}

async function ownPerson(ctx: Ctx, personId: string) {
  const [p] = await ctx.db.sql`
    select 1 from orbit.people where id = ${personId}::uuid and user_id = ${ctx.userId!}::uuid and deleted_at is null`;
  if (!p) throw new HttpError(404, 'not_found', 'no such person');
}

async function explain(ctx: Ctx): Promise<Response> {
  const personId = uuid(await body(ctx), 'personId');
  await ownPerson(ctx, personId);
  // the person page asks for this when it opens: the background reading should read them (plan 35 B6)
  const [r, closeTo] = await Promise.all([
    scoreRow(ctx, personId),
    // the links are a nicety: the score answers without them if this read fails
    closeToOf(ctx, personId).catch(() => undefined),
    requestReads(ctx.db, ctx.userId!, [personId]),
  ]);
  if (!r) throw new HttpError(404, 'not_scored', 'this person has no score yet');
  return json(200, explainOf(personId, r, closeTo));
}

async function label(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const personId = uuid(b, 'personId');
  const closeness = Number(b.closeness);
  if (![1, 2, 3, 4, 5].includes(closeness)) throw badRequest('closeness is 1–5');
  await ownPerson(ctx, personId);
  const userId = ctx.userId!;
  const now = ctx.now();
  await ctx.db.sql`
    insert into orbit.tie_labels (user_id, person_id, closeness)
    values (${userId}::uuid, ${personId}::uuid, ${closeness}::smallint)
    on conflict (user_id, person_id) do update set closeness = excluded.closeness`;
  await ctx.db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${userId}::uuid, 'user', 'score.label', 'people', ${personId}, ${{ closeness }}::jsonb)`;
  const r = await scoreRow(ctx, personId);
  if (r?.features && Object.keys(r.features).length) {
    // §3.5: a labelled tie shows the label's band midpoint until new evidence arrives (scoreTie does the same)
    const score = TIE_LABEL_MIDPOINTS[closeness]!;
    const line = `You rated this tie ${closeness} of 5`;
    const explanation = [
      line,
      ...(r.explanation ?? []).filter((x) => !x.startsWith('You rated this tie')),
    ].slice(0, 5);
    await ctx.db.sql`
      update orbit.tie_scores set score = ${score}::smallint, band = ${tieBand(score)}, explanation = ${explanation}::text[],
             computed_at = ${now}::timestamptz
       where user_id = ${userId}::uuid and person_id = ${personId}::uuid`;
    await ctx.db.sql`update orbit.people set strength = ${score / 100}::real where id = ${personId}::uuid`;
    // the rating is evidence for the warm-connector pool (4 or 5 of 5 is a close tie): their entry is built again
    await sqlQueue(ctx.db).enqueue({
      kind: 'connectors.build',
      userId,
      payload: { personIds: [personId] },
      dedupeKey: `connectors.build:${personId}:label:${now.toISOString().slice(0, 16)}`,
    });
    return json(200, explainOf(personId, (await scoreRow(ctx, personId))!));
  }
  const queued = await sqlQueue(ctx.db).enqueue({
    kind: 'score.person',
    userId,
    payload: { personId, reason: 'label' },
    dedupeKey: `score.person:${personId}:label:${now.toISOString().slice(0, 16)}`,
  });
  return json(202, { queued: queued !== null });
}

export const scoreRoutes: Record<string, Route> = {
  '/scores/explain': { method: 'POST', auth: true, run: explain },
  '/scores/label': { method: 'POST', auth: true, run: label },
};
