/**
 * What students tell Orbit about the app, typed to Orbi or in the chat as "/fb the map is slow"
 * (20270223_orbit_feedback.sql):
 *   POST /feedback {id, text, page?, at?, shots?} → {saved, shots}   any signed-in student, membership or not
 *   GET /admin/feedback → {rows: [{id, text, page, at, name, email, shots}]}   the owner's list, newest first
 *   POST /admin/feedback/shot {id} → {type, data, w, h}   one screenshot, for the owner
 *   POST /admin/feedback/done {id, done} → {ok}   the owner ticks a note off, or opens it again. All three are 404 for
 *                      anyone else.
 *
 * `id` is the browser's, so a note sent twice (a lost answer, a retry once back online) is kept once, and an id someone
 * else already used changes nothing of theirs. A note and its
 * screenshots are written together; past the day's limit of screenshots the words are still kept. `at` is when the student said it, never later than now.
 */
import {
  type AppFeedbackList,
  type AppFeedbackResponse,
  type FeedbackShot,
  type FeedbackShotType,
  FEEDBACK_LIMITS as L,
} from '@orbit/core/server/api';
import { z } from 'zod/v4';
import { badRequest, HttpError, json, readJson } from '../../_shared/http.ts';
import type { Ctx, Route } from '../api.ts';
import { isOwner } from './admin.ts';

/** how each kind of picture begins, in base64: a file that only says it is one is refused */
const STARTS: Record<FeedbackShotType, string> = {
  'image/jpeg': '/9j/',
  'image/png': 'iVBORw0KGgo',
  'image/webp': 'UklGR',
};
const ShotS = z
  .object({
    type: z.enum(['image/jpeg', 'image/png', 'image/webp']),
    data: z
      .string()
      .min(16)
      .max(Math.floor(L.shotBytes / 3) * 4)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/)
      .refine((s) => s.length % 4 === 0, 'not base64'),
    w: z.int().min(1).max(20_000),
    h: z.int().min(1).max(20_000),
  })
  .strict()
  .refine((s) => s.data.startsWith(STARTS[s.type]), 'not a picture');

export const FeedbackS = z
  .object({
    id: z.uuid(),
    text: z.string().trim().min(1).max(L.text),
    page: z.string().max(L.page).optional(),
    at: z.iso.datetime().optional(),
    shots: z.array(ShotS).max(L.shots).optional(),
  })
  .strict();

async function leave(ctx: Ctx): Promise<Response> {
  const parsed = FeedbackS.safeParse(
    await readJson(ctx.req, { maxBytes: 12_000 + L.shots * (L.shotBytes * 1.34 + 200) }),
  );
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw badRequest(`${issue?.path.join('.') || 'body'}: ${issue?.message ?? 'not valid'}`);
  }
  const b = parsed.data;
  const shots = b.shots ?? [];
  const col = <T>(pick: (s: FeedbackShot) => T) => shots.map(pick);
  // one statement, so a note is never kept without the screenshots it came with
  await ctx.db.sql`
    with note as (
      insert into orbit.feedback (id, user_id, text, page, said_at)
      values (${b.id}::uuid, ${ctx.userId!}::uuid, ${b.text}, ${b.page ?? null},
              least(coalesce(${b.at ?? null}::timestamptz, now()), now()))
      on conflict (id) do nothing returning id, user_id
    ), today as (
      select count(*) as n from orbit.feedback_shots
       where user_id = ${ctx.userId!}::uuid and created_at > now() - interval '1 day'
    )
    insert into orbit.feedback_shots (feedback_id, user_id, place, mime_type, w, h, bytes)
    select note.id, note.user_id, s.place, s.type, s.w, s.h, decode(s.data, 'base64')
      from note, today,
           unnest(${col((s) => s.type)}::text[], ${col((s) => s.data)}::text[], ${col((s) => s.w)}::int[],
                  ${col((s) => s.h)}::int[]) with ordinality as s(type, data, w, h, place)
     where today.n + s.place <= ${L.shotsADay}::int`;
  const out: AppFeedbackResponse = { saved: true };
  if (shots.length) {
    const [kept] = await ctx.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.feedback_shots
       where feedback_id = ${b.id}::uuid and user_id = ${ctx.userId!}::uuid`;
    out.shots = kept?.n ?? 0;
  }
  return json(200, out);
}

async function list(ctx: Ctx): Promise<Response> {
  if (!isOwner(ctx)) throw new HttpError(404, 'not_found', 'not found');
  const rows = await ctx.db.sql<{
    id: string;
    text: string;
    page: string | null;
    said_at: string | Date;
    done_at: string | Date | null;
    name: string | null;
    email: string | null;
    shots: { id: string; w: number; h: number }[] | null;
  }>`
    select f.id, f.text, f.page, f.said_at, f.done_at, u.full_name as name, u.email,
           (select jsonb_agg(jsonb_build_object('id', s.id, 'w', s.w, 'h', s.h) order by s.place)
              from orbit.feedback_shots s where s.feedback_id = f.id) as shots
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
      ...(r.done_at ? { doneAt: new Date(r.done_at).toISOString() } : {}),
      ...(r.shots?.length ? { shots: r.shots } : {}),
    })),
  };
  return json(200, out);
}

async function shot(ctx: Ctx): Promise<Response> {
  if (!isOwner(ctx)) throw new HttpError(404, 'not_found', 'not found');
  const parsed = z
    .object({ id: z.uuid() })
    .strict()
    .safeParse(await readJson(ctx.req));
  if (!parsed.success) throw badRequest('id: not valid');
  const [r] = await ctx.db.sql<Pick<FeedbackShot, keyof FeedbackShot>>`
    select mime_type as type, w, h, translate(encode(bytes, 'base64'), E'\\n', '') as data
      from orbit.feedback_shots where id = ${parsed.data.id}::uuid`;
  if (!r) throw new HttpError(404, 'not_found', 'not found');
  const out: FeedbackShot = { type: r.type, w: r.w, h: r.h, data: r.data };
  return json(200, out);
}

async function done(ctx: Ctx): Promise<Response> {
  if (!isOwner(ctx)) throw new HttpError(404, 'not_found', 'not found');
  const parsed = z
    .object({ id: z.uuid(), done: z.boolean() })
    .strict()
    .safeParse(await readJson(ctx.req));
  if (!parsed.success) throw badRequest('id and done: not valid');
  const rows = await ctx.db.sql<{ id: string }>`
    update orbit.feedback set done_at = case when ${parsed.data.done} then coalesce(done_at, now()) end
     where id = ${parsed.data.id}::uuid returning id`;
  if (!rows.length) throw new HttpError(404, 'not_found', 'not found');
  return json(200, { ok: true });
}

export const feedbackRoutes: Record<string, Route> = {
  '/feedback': { method: 'POST', auth: true, run: leave },
  '/admin/feedback': { method: 'GET', auth: true, run: list },
  '/admin/feedback/shot': { method: 'POST', auth: true, run: shot },
  '/admin/feedback/done': { method: 'POST', auth: true, run: done },
};
