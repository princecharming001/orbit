/**
 * What students tell Orbit about the app, typed to Orbi or in the chat as "/fb the map is slow"
 * (20270223_orbit_feedback.sql):
 *   POST /feedback {id, text, page?, at?} → {saved}   any signed-in student, membership or not
 *   GET /admin/feedback → {rows: [{id, text, page, at, name, email}]}   the owner's list, newest first; 404 otherwise
 *
 * `id` is the browser's, so a note sent twice (a lost answer, a retry once back online) is kept once, and an id someone
 * else already used changes nothing of theirs. `at` is when the student said it, never later than now.
 */
import { type AppFeedbackList, type AppFeedbackResponse, FEEDBACK_LIMITS as L } from '@orbit/core/server/api';
import { z } from 'zod/v4';
import { badRequest, HttpError, json, readJson } from '../../_shared/http.ts';
import type { Ctx, Route } from '../api.ts';
import { isOwner } from './admin.ts';

export const FeedbackS = z
  .object({
    id: z.uuid(),
    text: z.string().trim().min(1).max(L.text),
    page: z.string().max(L.page).optional(),
    at: z.iso.datetime().optional(),
  })
  .strict();

async function leave(ctx: Ctx): Promise<Response> {
  const parsed = FeedbackS.safeParse(await readJson(ctx.req, { maxBytes: 12_000 }));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw badRequest(`${issue?.path.join('.') || 'body'}: ${issue?.message ?? 'not valid'}`);
  }
  const b = parsed.data;
  await ctx.db.sql`
    insert into orbit.feedback (id, user_id, text, page, said_at)
    values (${b.id}::uuid, ${ctx.userId!}::uuid, ${b.text}, ${b.page ?? null},
            least(coalesce(${b.at ?? null}::timestamptz, now()), now()))
    on conflict (id) do nothing`;
  const out: AppFeedbackResponse = { saved: true };
  return json(200, out);
}

async function list(ctx: Ctx): Promise<Response> {
  if (!isOwner(ctx)) throw new HttpError(404, 'not_found', 'not found');
  const rows = await ctx.db.sql<{
    id: string;
    text: string;
    page: string | null;
    said_at: string | Date;
    name: string | null;
    email: string | null;
  }>`
    select f.id, f.text, f.page, f.said_at, u.full_name as name, u.email
      from orbit.feedback f join orbit.users u on u.id = f.user_id
     order by f.said_at desc, f.id limit ${L.rows}`;
  const out: AppFeedbackList = {
    rows: rows.map((r) => ({
      id: r.id,
      text: r.text,
      page: r.page ?? undefined,
      at: new Date(r.said_at).toISOString(),
      name: r.name?.trim() || r.email || 'Someone',
      email: r.email ?? undefined,
    })),
  };
  return json(200, out);
}

export const feedbackRoutes: Record<string, Route> = {
  '/feedback': { method: 'POST', auth: true, run: leave },
  '/admin/feedback': { method: 'GET', auth: true, run: list },
};
