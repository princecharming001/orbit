/**
 * Plan 46, Comments. All POST, the shapes in packages/core/src/comments/types.ts.
 *
 *   /comments/list      {view?: 'ready' | 'posted' | 'skipped'} → CommentsListResponse (cards, settings, counts, last look)
 *   /comments/act       {id, act: 'post', text} → posts the comment from the student's LinkedIn, under every cap
 *                       {id, act: 'skip'} | {id, act: 'restore'} | {id, act: 'copied', text} → {card, problem?}
 *   /comments/settings  {mode?, paused?, focus?} → {settings}; turning Auto on gives the ready drafts their times
 *   /comments/look      {} → {started, problem?}: a look now, a few a day
 *
 * Every route answers 404 `not_offered` while the feature is not offered (the owner's Launch switch or ORBIT_FEATURES)
 * to anyone but the owner, who can always try it.
 */
import {
  COMMENT_CAPS,
  COMMENT_MAX_CHARS,
  type CommentsActResponse,
  type CommentsSettingsResponse,
} from '@orbit/core/comments/index';
import { postComment } from '../../_shared/comments/post.ts';
import { scheduleReady } from '../../_shared/comments/run.ts';
import {
  accountProblem,
  cardOf,
  listCards,
  loadRow,
  loadSettings,
  ownLinkedin,
  saveSettings,
} from '../../_shared/comments/store.ts';
import { featureOffered } from '../../_shared/features.ts';
import { badRequest, HttpError, json } from '../../_shared/http.ts';
import type { Ctx, Route } from '../api.ts';
import { isOwner } from './admin.ts';
import { body, uuid } from './body.ts';

async function offered(ctx: Ctx): Promise<void> {
  if (isOwner(ctx)) return;
  if (!(await featureOffered(ctx.db, 'comments', ctx.env.features ?? [])))
    throw new HttpError(404, 'not_offered', 'Comments is not offered yet.');
}

const gated =
  (run: (ctx: Ctx) => Promise<Response>) =>
  async (ctx: Ctx): Promise<Response> => {
    await offered(ctx);
    return run(ctx);
  };

async function list(ctx: Ctx): Promise<Response> {
  const b = await body(ctx, true);
  const view = b.view === 'posted' || b.view === 'skipped' ? b.view : 'ready';
  return json(200, await listCards(ctx.db, ctx.userId!, view, ctx.now()));
}

async function act(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const id = uuid(b, 'id');
  const userId = ctx.userId!;
  const { db } = ctx;
  const now = ctx.now();
  const row = await loadRow(db, userId, id);
  if (!row) throw new HttpError(404, 'not_found', 'That post is not on your list.');
  const answer = async (problem?: string): Promise<Response> =>
    json(200, {
      card: cardOf((await loadRow(db, userId, id))!),
      ...(problem ? { problem } : {}),
    } satisfies CommentsActResponse);

  if (b.act === 'post') {
    if (typeof b.text !== 'string') throw badRequest('text is the comment to post');
    const r = await postComment(ctx.services(), userId, id, { by: 'user', text: b.text });
    return r.ok ? answer() : answer(r.problem);
  }
  if (b.act === 'skip') {
    await db.sql`
      update orbit.comment_posts set status = 'skipped', skip_reason = 'by_student', due_at = null
       where id = ${id}::uuid and user_id = ${userId}::uuid and status in ('new','ready','failed')`;
    return answer();
  }
  if (b.act === 'restore') {
    const fresh = new Date(row.created_at).getTime() > now.getTime() - COMMENT_CAPS.readyDays * 86_400_000;
    if (!['skipped', 'expired'].includes(row.status)) return answer();
    if (!fresh && row.skip_reason === 'old') return answer('That post is too old to bring back.');
    await db.sql`
      update orbit.comment_posts set status = 'ready', skip_reason = null, due_at = null,
             draft_note = case when draft is null then 'not_usable' else draft_note end
       where id = ${id}::uuid and user_id = ${userId}::uuid and status in ('skipped','expired')`;
    return answer();
  }
  if (b.act === 'copied') {
    if (typeof b.text !== 'string' || !b.text.trim() || b.text.length > COMMENT_MAX_CHARS)
      throw badRequest('text is the comment you pasted');
    await db.sql`
      update orbit.comment_posts
         set status = 'posted', final = ${b.text.trim()}, posted_at_ts = ${now}::timestamptz, error = null, due_at = null,
             skip_reason = 'by_hand'
       where id = ${id}::uuid and user_id = ${userId}::uuid and status in ('new','ready','failed')`;
    await db.sql`
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      values (${userId}::uuid, 'user', 'comments.copied', 'comment_posts', ${id}, ${{ chars: b.text.trim().length }}::jsonb)`;
    return answer();
  }
  throw badRequest('act is post, skip, restore or copied');
}

async function settings(ctx: Ctx): Promise<Response> {
  const b = await body(ctx, true);
  const patch: { mode?: 'review' | 'auto'; paused?: boolean; focus?: string } = {};
  if (b.mode !== undefined) {
    if (b.mode !== 'review' && b.mode !== 'auto') throw badRequest('mode is review or auto');
    patch.mode = b.mode;
  }
  if (b.paused !== undefined) {
    if (typeof b.paused !== 'boolean') throw badRequest('paused is true or false');
    patch.paused = b.paused;
  }
  if (b.focus !== undefined) {
    if (typeof b.focus !== 'string') throw badRequest('focus is text');
    patch.focus = b.focus;
  }
  const s = await saveSettings(ctx.db, ctx.userId!, patch);
  if (patch.mode)
    await scheduleReady(ctx.db, ctx.userId!, ctx.now(), ctx.services().random, s.mode === 'auto');
  return json(200, { settings: s } satisfies CommentsSettingsResponse);
}

async function look(ctx: Ctx): Promise<Response> {
  const userId = ctx.userId!;
  const s = await loadSettings(ctx.db, userId);
  if (s.paused) return json(200, { started: false, problem: 'Comments is paused. Turn it on first.' });
  const problem = accountProblem(await ownLinkedin(ctx.db, userId));
  if (problem)
    return json(200, {
      started: false,
      problem:
        problem === 'sign_in'
          ? 'LinkedIn needs you to sign in again.'
          : 'Connect LinkedIn in Settings first.',
    });
  const now = ctx.now();
  if (s.lastSourcedAt && now.getTime() - new Date(s.lastSourcedAt).getTime() < 10 * 60_000)
    return json(200, { started: false, problem: 'Orbit looked a few minutes ago. Give it a little while.' });
  await ctx.services().queue.enqueue({
    kind: 'comments.look',
    userId,
    payload: { manual: true },
    dedupeKey: `comments.look.manual:${userId}:${Math.floor(now.getTime() / 600_000)}`,
  });
  return json(200, { started: true });
}

export const commentsRoutes: Record<string, Route> = {
  '/comments/list': { method: 'POST', auth: true, run: gated(list) },
  '/comments/act': { method: 'POST', auth: true, run: gated(act) },
  '/comments/settings': { method: 'POST', auth: true, run: gated(settings) },
  '/comments/look': { method: 'POST', auth: true, run: gated(look) },
};
