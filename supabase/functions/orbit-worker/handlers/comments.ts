/**
 * Plan 46, Comments, the worker side:
 *   comments.tick   every 15 minutes (cron orbit-comments): queues a look for each student whose last look is due, and
 *                   the post for each auto draft whose time has come
 *   comments.look   one look for one student: searches, rules, drafts (_shared/comments/run.ts)
 *   comments.post   one auto draft, under every cap (_shared/comments/post.ts). A refusal for "later" moves its time;
 *                   a refusal for good leaves it ready for the student to read and post by hand.
 * A LinkedIn failure never throws, so the queue never retries one on its own schedule.
 */
import { postComment } from '../../_shared/comments/post.ts';
import { runLook } from '../../_shared/comments/run.ts';
import { runCommentsTick } from '../../_shared/comments/tick.ts';
import { type AgentConfig, makeServices } from '../../_shared/services.ts';
import type { JobHandler } from '../worker.ts';

export function commentsHandlers(config: AgentConfig = { env: {} }): Record<string, JobHandler> {
  return {
    'comments.tick': async (_job, ctx) => {
      const r = await runCommentsTick(ctx.db, ctx.queue, ctx.now());
      console.log(JSON.stringify({ fn: 'orbit-worker', step: 'comments.tick', ...r }));
    },
    'comments.look': async (job, ctx) => {
      if (!job.userId) throw new Error('comments.look needs a user');
      const s = makeServices(config, { db: ctx.db, now: ctx.now, queue: ctx.queue });
      const r = await runLook(s, job.userId, { manual: job.payload.manual === true });
      console.log(JSON.stringify({ fn: 'orbit-worker', step: 'comments.look', ...r }));
    },
    'comments.post': async (job, ctx) => {
      const id = job.payload.id;
      if (!job.userId) throw new Error('comments.post needs a user');
      if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id))
        throw new Error('comments.post needs an id');
      const s = makeServices(config, { db: ctx.db, now: ctx.now, queue: ctx.queue });
      const r = await postComment(s, job.userId, id, { by: 'auto' });
      if (!r.ok) {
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
