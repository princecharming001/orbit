/**
 * Plan 46, Comments, the worker side:
 *   comments.tick   every 15 minutes (cron orbit-comments): queues a look for each student whose last look is due, and
 *                   the post for each auto draft whose time has come
 *   comments.look   one look for one student: searches, rules, drafts (_shared/comments/run.ts)
 *   comments.post   one auto draft, under every cap (_shared/comments/post.ts). A refusal for "later" moves its time;
 *                   a refusal for good leaves it ready for the student to read and post by hand. With {by: 'user'}: a
 *                   comment the student sent (queued, 13 to 17 seconds after the one before); a refusal leaves it failed
 *                   with the reason, so the card can say so.
 * A LinkedIn failure never throws, so the queue never retries one on its own schedule.
 *
 * Comments is switched off (features.ts `isRetired`): each job ends at once, so one still waiting in a queue searches,
 * writes and posts nothing.
 */
import { postComment } from '../../_shared/comments/post.ts';
import { runLook } from '../../_shared/comments/run.ts';
import { runCommentsTick } from '../../_shared/comments/tick.ts';
import { isRetired } from '../../_shared/features.ts';
import { type AgentConfig, makeServices } from '../../_shared/services.ts';
import type { JobHandler } from '../worker.ts';

export function commentsHandlers(config: AgentConfig = { env: {} }): Record<string, JobHandler> {
  return {
    'comments.tick': async (_job, ctx) => {
      if (isRetired('comments')) return;
      const r = await runCommentsTick(ctx.db, ctx.queue, ctx.now());
      console.log(JSON.stringify({ fn: 'orbit-worker', step: 'comments.tick', ...r }));
    },
    'comments.look': async (job, ctx) => {
      if (isRetired('comments')) return;
      if (!job.userId) throw new Error('comments.look needs a user');
      const s = makeServices(config, { db: ctx.db, now: ctx.now, queue: ctx.queue });
      const r = await runLook(s, job.userId, { manual: job.payload.manual === true });
      console.log(JSON.stringify({ fn: 'orbit-worker', step: 'comments.look', ...r }));
    },
    'comments.post': async (job, ctx) => {
      if (isRetired('comments')) return;
      const id = job.payload.id;
      if (!job.userId) throw new Error('comments.post needs a user');
      if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id))
        throw new Error('comments.post needs an id');
      const s = makeServices(config, { db: ctx.db, now: ctx.now, queue: ctx.queue });
      const by = job.payload.by === 'user' ? 'user' : 'auto';
      const r = await postComment(s, job.userId, id, { by });
      if (!r.ok && by === 'user') {
        // the student pressed Send: a short wait is waited out; anything else leaves the comment failed, with its words
        const soon = r.retryAt && r.retryAt.getTime() - ctx.now().getTime() < 10 * 60_000;
        if (soon && r.row?.status === 'queued') {
          const delaySec = Math.max(1, Math.ceil((r.retryAt!.getTime() - ctx.now().getTime()) / 1000));
          await ctx.queue.enqueue(
            {
              kind: 'comments.post',
              userId: job.userId,
              payload: { id, by: 'user' },
              dedupeKey: `comments.post.user:${id}:${r.retryAt!.getTime()}`,
            },
            { delaySec },
          );
        } else
          await ctx.db.sql`
            update orbit.comment_posts set status = 'failed', due_at = null, error = ${`held:${r.problem}`.slice(0, 300)}
             where id = ${id}::uuid and user_id = ${job.userId}::uuid and status = 'queued'`;
      } else if (!r.ok) {
        if (r.retryAt)
          await ctx.db.sql`
            update orbit.comment_posts set due_at = ${r.retryAt}::timestamptz
             where id = ${id}::uuid and user_id = ${job.userId}::uuid and status = 'ready'`;
        else if (r.final)
          await ctx.db.sql`
            update orbit.comment_posts set due_at = null
             where id = ${id}::uuid and user_id = ${job.userId}::uuid and status in ('ready','failed')`;
      }
      console.log(
        JSON.stringify({
          fn: 'orbit-worker',
          step: 'comments.post',
          ok: r.ok,
          ...(r.ok ? {} : { problem: r.problem }),
        }),
      );
    },
  };
}
