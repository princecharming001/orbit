/**
 * Plan 46, Comments. All POST, the shapes in packages/core/src/comments/types.ts.
 *
 *   /comments/list      {view?: 'feed' | 'ready' | 'posted' | 'skipped', cursor?, limit?} → CommentsListResponse (cards,
 *                       settings, counts, last look; the feed a page at a time with nextCursor)
 *   /comments/act       {id, act: 'post', text} → sends the comment from the student's LinkedIn: it counts as sent at
 *                       once (status queued) and goes out right away, or 13 to 17 seconds after the one before it
 *                       {id, act: 'dm', text} → a private message to the post's author (comments/dm.ts); once it went,
 *                       the author has a pipeline card
 *                       {id, act: 'skip'} | {id, act: 'restore'} | {id, act: 'copied', text} → {card, problem?}
 *   /comments/settings  {mode?, paused?, focus?, dailyCap?} → {settings}; turning Auto on gives the ready drafts their
 *                       times. A focus entry that does not read like words is refused (400 bad_focus) in plain words
 *   /comments/look      {} → {started, problem?}: a look now, a few a day
 *   /comments/more      {} → CommentsMoreResponse: the feed's next few cards, written now from posts already found;
 *                       when none are left, a look starts (within its daily budget) and `looking` says so
 *
 * Every route answers 404 `not_offered` while the feature is not offered (the owner's Launch switch or ORBIT_FEATURES)
 * to anyone but the owner, who can always try it.
 */
import {
  COMMENT_CAPS,
  COMMENT_MAX_CHARS,
  COMMENT_REDRAFT_STYLES,
  COMMENT_REDRAFTS_PER_HOUR,
  type CommentsActResponse,
  type CommentsMoreResponse,
  type CommentsSettingsResponse,
  cleanFocus,
  focusProblemWords,
} from '@orbit/core/comments/index';
import { sendDm, settleQueuedDms } from '../../_shared/comments/dm.ts';
import { queueComment } from '../../_shared/comments/post.ts';
import { draftSome, knowsAuthor, scheduleReady } from '../../_shared/comments/run.ts';
import {
  accountProblem,
  cardOf,
  listCards,
  loadRow,
  loadSettings,
  ownLinkedin,
  type PostRow,
  saveSettings,
} from '../../_shared/comments/store.ts';
import { writeComment } from '../../_shared/comments/write.ts';
import {
  buildUserContext,
  loadUserRow,
  styleCardOf,
  userContextRows,
  userFirstName,
  voiceText,
} from '../../_shared/compose/context.ts';
import { featureOffered, isRetired } from '../../_shared/features.ts';
import { badRequest, HttpError, json } from '../../_shared/http.ts';
import type { Ctx, Route } from '../api.ts';
import { isOwner } from './admin.ts';
import { body, uuid } from './body.ts';

async function offered(ctx: Ctx): Promise<void> {
  // switched off for good (features.ts): nobody gets past here, so no route searches, writes, posts or queues a look
  if (isRetired('comments')) throw new HttpError(404, 'not_offered', 'Comments is switched off.');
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

const VIEWS = ['feed', 'ready', 'posted', 'skipped'] as const;

async function list(ctx: Ctx): Promise<Response> {
  const b = await body(ctx, true);
  const view = VIEWS.find((v) => v === b.view) ?? 'ready';
  if (b.cursor !== undefined && typeof b.cursor !== 'string') throw badRequest('cursor is text');
  if (b.limit !== undefined && (typeof b.limit !== 'number' || !Number.isFinite(b.limit)))
    throw badRequest('limit is a number');
  const now = ctx.now();
  // a message that waited for LinkedIn is finished first, so the feed shows how it ended
  if (view === 'feed' && !b.cursor) await settleQueuedDms(ctx.db, ctx.userId!, now);
  return json(
    200,
    await listCards(ctx.db, ctx.userId!, view, now, {
      ...(typeof b.cursor === 'string' ? { cursor: b.cursor } : {}),
      ...(typeof b.limit === 'number' ? { limit: b.limit } : {}),
    }),
  );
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
  // the row a change gave back, not read again; none when the post had moved on, and then it is
  const changed = async (rows: PostRow[]): Promise<Response> =>
    rows[0] ? json(200, { card: cardOf(rows[0]) } satisfies CommentsActResponse) : answer();

  if (b.act === 'post') {
    if (typeof b.text !== 'string') throw badRequest('text is the comment to post');
    const r = await queueComment(ctx.services(), userId, id, b.text);
    return r.ok ? answer() : answer(r.problem);
  }
  if (b.act === 'dm') {
    if (typeof b.text !== 'string') throw badRequest('text is the message to send');
    const r = await sendDm(ctx.services(), userId, id, b.text);
    return r.ok ? answer() : answer(r.problem);
  }
  if (b.act === 'skip') {
    return changed(
      await db.sql<PostRow>`
        update orbit.comment_posts set status = 'skipped', skip_reason = 'by_student', due_at = null
         where id = ${id}::uuid and user_id = ${userId}::uuid and status in ('new','ready','failed') returning *`,
    );
  }
  if (b.act === 'restore') {
    const fresh = new Date(row.created_at).getTime() > now.getTime() - COMMENT_CAPS.readyDays * 86_400_000;
    if (!['skipped', 'expired'].includes(row.status)) return answer();
    if (!fresh && row.skip_reason === 'old') return answer('That post is too old to bring back.');
    return changed(
      await db.sql<PostRow>`
        update orbit.comment_posts set status = 'ready', skip_reason = null, due_at = null,
               draft_note = case when draft is null then 'not_usable' else draft_note end
         where id = ${id}::uuid and user_id = ${userId}::uuid and status in ('skipped','expired') returning *`,
    );
  }
  if (b.act === 'copied') {
    if (typeof b.text !== 'string' || !b.text.trim() || b.text.length > COMMENT_MAX_CHARS)
      throw badRequest('text is the comment you pasted');
    return changed(
      await db.sql<PostRow>`
        with logged as (
          insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
          values (${userId}::uuid, 'user', 'comments.copied', 'comment_posts', ${id}, ${{ chars: b.text.trim().length }}::jsonb))
        update orbit.comment_posts
           set status = 'posted', final = ${b.text.trim()}, posted_at_ts = ${now}::timestamptz, error = null, due_at = null,
               skip_reason = 'by_hand'
         where id = ${id}::uuid and user_id = ${userId}::uuid and status in ('new','ready','failed') returning *`,
    );
  }
  if (b.act === 'redraft') {
    const style = COMMENT_REDRAFT_STYLES.find((x) => x === b.style);
    if (!style) throw badRequest(`style is ${COMMENT_REDRAFT_STYLES.join(', ')}`);
    if (b.text !== undefined && (typeof b.text !== 'string' || b.text.length > COMMENT_MAX_CHARS))
      throw badRequest('text is the comment as it stands');
    if (!['new', 'ready', 'failed'].includes(row.status)) return answer('That comment has already gone.');
    // each rewrite is a call to the writer: a student gets a fair number an hour
    const counted = await db.sql`
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      select ${userId}::uuid, 'user', 'comments.redraft', 'comment_posts', ${id}, ${{ style }}::jsonb
       where (select count(*) from orbit.audit_log
               where user_id = ${userId}::uuid and action = 'comments.redraft'
                 and created_at > ${new Date(now.getTime() - 3_600_000)}::timestamptz) < ${COMMENT_REDRAFTS_PER_HOUR}::int
      returning 1`;
    if (!counted.length)
      return answer(
        'That is a lot of rewrites for one hour. Edit this one yourself, or try again a bit later.',
      );
    const services = ctx.services();
    const context = userContextRows(db, userId);
    const [user, posted] = await Promise.all([
      loadUserRow(db, userId),
      db.sql<{ final: string | null }>`
        select final from orbit.comment_posts where user_id = ${userId}::uuid and status = 'posted' and final is not null
         order by posted_at_ts desc limit 8`,
      context,
    ]);
    const recent = posted.map((r) => r.final!);
    const current = (typeof b.text === 'string' ? b.text : (row.draft ?? '')).trim();
    const w = await writeComment(services.claude, {
      userId,
      studentFirstName: userFirstName(user),
      student: await buildUserContext(db, user, context),
      voice: voiceText(styleCardOf(user)),
      authorName: row.author_name,
      authorHeadline: row.author_headline,
      postText: row.body,
      ask: ((row.signals as { ask?: string }).ask as 'dm' | 'refer' | 'apply' | 'comment' | 'none') ?? 'none',
      // a fresh version must not open like the current one; the others keep its point and may keep its opener
      recent: style === 'fresh' && current ? [current, ...recent] : recent,
      kind: row.kind ?? 'hiring',
      company: row.author_company,
      known: await knowsAuthor(db, userId, row.author_id ?? null),
      redraft: { style, current },
    });
    if (!w.comment)
      return answer('Orbit could not write another version just now. Edit this one, or try again.');
    return changed(
      await db.sql<PostRow>`
        update orbit.comment_posts set draft = ${w.comment}, draft_note = null,
               dm_draft = coalesce(dm_draft, ${w.dm ?? null})
         where id = ${id}::uuid and user_id = ${userId}::uuid and status in ('new','ready','failed') returning *`,
    );
  }
  throw badRequest('act is post, dm, skip, restore, copied or redraft');
}

async function settings(ctx: Ctx): Promise<Response> {
  const b = await body(ctx, true);
  const patch: { mode?: 'review' | 'auto'; paused?: boolean; focus?: string; dailyCap?: number } = {};
  if (b.mode !== undefined) {
    if (b.mode !== 'review' && b.mode !== 'auto') throw badRequest('mode is review or auto');
    patch.mode = b.mode;
  }
  if (b.paused !== undefined) {
    if (typeof b.paused !== 'boolean') throw badRequest('paused is true or false');
    patch.paused = b.paused;
  }
  if (b.focus !== undefined) {
    if (typeof b.focus !== 'string' || b.focus.length > 2000) throw badRequest('focus is text');
    const c = cleanFocus(b.focus);
    if (c.bad[0]) throw new HttpError(400, 'bad_focus', focusProblemWords(c.bad[0].problem));
    patch.focus = c.focus;
  }
  if (b.dailyCap !== undefined) {
    if (
      typeof b.dailyCap !== 'number' ||
      !Number.isInteger(b.dailyCap) ||
      b.dailyCap < 1 ||
      b.dailyCap > COMMENT_CAPS.perDay
    )
      throw badRequest(`dailyCap is a whole number from 1 to ${COMMENT_CAPS.perDay}`);
    patch.dailyCap = b.dailyCap;
  }
  const s = await saveSettings(ctx.db, ctx.userId!, patch);
  if (patch.mode)
    await scheduleReady(ctx.db, ctx.userId!, ctx.now(), ctx.services().random, s.mode === 'auto');
  return json(200, { settings: s } satisfies CommentsSettingsResponse);
}

async function look(ctx: Ctx): Promise<Response> {
  const userId = ctx.userId!;
  const [s, linkedin] = await Promise.all([loadSettings(ctx.db, userId), ownLinkedin(ctx.db, userId)]);
  if (s.paused) return json(200, { started: false, problem: 'Comments is paused. Turn it on first.' });
  const problem = accountProblem(linkedin);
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

/** How many found posts /comments/more writes a comment for in one call (each is one call to the writer). */
const MORE_AT_ONCE = 3;

async function more(ctx: Ctx): Promise<Response> {
  const userId = ctx.userId!;
  const { db } = ctx;
  const s = await loadSettings(db, userId);
  if (s.paused) return json(200, { cards: [], looking: false } satisfies CommentsMoreResponse);
  const services = ctx.services();
  const done: string[] = [];
  const [fresh] = await db.sql<{ n: number }>`
    select count(*)::int as n from orbit.comment_posts where user_id = ${userId}::uuid and status = 'new'`;
  if ((fresh?.n ?? 0) > 0) {
    const user = await loadUserRow(db, userId);
    await draftSome(services, userId, user, s.mode === 'auto', { limit: MORE_AT_ONCE, done });
  }
  const written = await Promise.all(done.map((id) => loadRow(db, userId, id)));
  const cards = written.flatMap((r) => (r?.status === 'ready' && r.draft ? [cardOf(r)] : []));
  if (cards.length) return json(200, { cards, looking: false } satisfies CommentsMoreResponse);
  // nothing left to write: find more, unless a look ran a few minutes ago or LinkedIn needs attention
  const now = ctx.now();
  const recent = s.lastSourcedAt && now.getTime() - new Date(s.lastSourcedAt).getTime() < 10 * 60_000;
  const [left] = await db.sql<{ n: number }>`
    select count(*)::int as n from orbit.comment_posts where user_id = ${userId}::uuid and status = 'new'`;
  if ((left?.n ?? 0) > 0) return json(200, { cards: [], looking: true } satisfies CommentsMoreResponse);
  if (recent || accountProblem(await ownLinkedin(db, userId)))
    return json(200, { cards: [], looking: false } satisfies CommentsMoreResponse);
  await services.queue.enqueue({
    kind: 'comments.look',
    userId,
    payload: { manual: true },
    dedupeKey: `comments.look.manual:${userId}:${Math.floor(now.getTime() / 600_000)}`,
  });
  return json(200, { cards: [], looking: true } satisfies CommentsMoreResponse);
}

export const commentsRoutes: Record<string, Route> = {
  '/comments/more': { method: 'POST', auth: true, run: gated(more) },
  '/comments/list': { method: 'POST', auth: true, run: gated(list) },
  '/comments/act': { method: 'POST', auth: true, run: gated(act) },
  '/comments/settings': { method: 'POST', auth: true, run: gated(settings) },
  '/comments/look': { method: 'POST', auth: true, run: gated(look) },
};
