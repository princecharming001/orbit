/**
 * comments.tick (every 15 minutes): for each student with Comments set up and not paused, queue a look when one is due,
 * and (auto mode) queue the post for each draft whose time has come. A student who never opened the tab has no settings
 * row, so nothing happens for them.
 */
import { COMMENT_CAPS } from '@orbit/core/comments/index';
import type { Db } from '../db.ts';
import type { Queue } from '../queue.ts';

/** A look is due when the last one is older than this (three looks fit a working day). */
export const LOOK_EVERY_MS = 4 * 3_600_000;

export async function runCommentsTick(
  db: Db,
  queue: Queue,
  now: Date,
): Promise<{ looks: number; posts: number }> {
  const due = await db.sql<{ user_id: string }>`
    select s.user_id from orbit.comment_settings s
      join orbit.users u on u.id = s.user_id and u.deleted_at is null
     where not s.paused
       and (s.last_sourced_at is null or s.last_sourced_at < ${new Date(now.getTime() - LOOK_EVERY_MS)}::timestamptz)`;
  let looks = 0;
  for (const u of due) {
    await queue.enqueue({
      kind: 'comments.look',
      userId: u.user_id,
      payload: {},
      dedupeKey: `comments.look:${u.user_id}:${Math.floor(now.getTime() / LOOK_EVERY_MS)}`,
    });
    looks++;
  }
  const posts = await db.sql<{ id: string; user_id: string }>`
    select p.id, p.user_id from orbit.comment_posts p
      join orbit.comment_settings s on s.user_id = p.user_id and s.mode = 'auto' and not s.paused
     where p.status = 'ready' and p.draft is not null and p.due_at is not null and p.due_at <= ${now}::timestamptz
       and p.attempts < ${COMMENT_CAPS.maxAttempts}
     order by p.due_at limit 20`;
  let n = 0;
  for (const p of posts) {
    await queue.enqueue({
      kind: 'comments.post',
      userId: p.user_id,
      payload: { id: p.id },
      dedupeKey: `comments.post:${p.id}:${Math.floor(now.getTime() / 600_000)}`,
    });
    n++;
  }
  return { looks, posts: n };
}
