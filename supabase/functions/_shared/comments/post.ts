/**
 * Plan 46: posting one comment, under every check, by the student's tap (`user`) or on its own in auto mode (`auto`).
 * The only account ever used is the student's own LinkedIn row. Nothing is posted twice: the row is claimed first, one
 * post gets one comment ever, and a try that gave no answer is looked for on the post before it is tried again.
 */
import {
  allowedToday,
  COMMENT_CAPS,
  COMMENT_MAX_CHARS,
  commentProblems,
  nextGap,
} from '@orbit/core/comments/index';
import type { Db } from '../db.ts';
import { createUnipileWarmup, type UnipileWarmup, type WarmupFailure } from '../providers/unipileWarmup';
import { iso } from '../rows.ts';
import type { Services } from '../services.ts';
import { actionOn, switchGate } from '../switches.ts';
import { localParts, validZone } from '../zones.ts';
import {
  accountProblem,
  dayStart,
  loadRow,
  loadSettings,
  ownLinkedin,
  type PostRow,
  userZone,
} from './store.ts';

/** The Unipile client for Comments, bound to this request's fetch and the owner's switch. */
export function commentsClient(s: Pick<Services, 'db' | 'fetch' | 'env' | 'targetTake'>): UnipileWarmup {
  return createUnipileWarmup({
    fetch: s.fetch,
    apiKey: s.env.unipileKey,
    baseUrl: s.env.unipileBase,
    gate: switchGate(s.db, 'unipile_reads'),
    targetTake: s.targetTake,
  });
}

/** One LinkedIn call, in the honest daily count. Never fails the caller. */
export async function countCall(db: Db, accountId: string, kind: string): Promise<void> {
  await db.sql`select public.orbit_linkedin_calls_add(${accountId}, ${kind}, 'comments', 1, 0, 0)`.catch(
    () => undefined,
  );
}

/** A manual tap never waits for the gap, but two taps in one minute are one burst too many. */
const MANUAL_FLOOR_MS = 60_000;
/** A post this old is gone from the list and is not commented on any more. */
const TOO_OLD_DAYS = COMMENT_CAPS.maxPostAgeDays + 2;

export type PostResult =
  | { ok: true; row: PostRow }
  | {
      ok: false;
      /** plain words for the student */
      problem: string;
      /** auto mode: when to try again, when the answer is "later" */
      retryAt?: Date;
      /** the row after the call */
      row?: PostRow;
      /** the reason is permanent for this post */
      final?: boolean;
    };

const failWords = (f: WarmupFailure): string => {
  if (f.kind === 'account') return 'LinkedIn needs you to sign in again before Orbit can comment.';
  if (f.kind === 'rate_limited') return 'LinkedIn asked Orbit to slow down. Try again in a while.';
  if (f.kind === 'not_found') return 'That post is not there any more.';
  if (f.kind === 'off') return 'LinkedIn actions are paused for now.';
  if (f.kind === 'unconfigured') return 'LinkedIn is not set up on this copy of Orbit.';
  if (f.kind === 'unavailable') return 'LinkedIn did not answer. Orbit will check before trying again.';
  return 'LinkedIn would not take that comment.';
};

export async function postComment(
  s: Services,
  userId: string,
  id: string,
  o: { by: 'user' | 'auto'; text?: string; engage?: UnipileWarmup },
): Promise<PostResult> {
  const { db } = s;
  const now = s.now();
  const row = await loadRow(db, userId, id);
  if (!row) return { ok: false, problem: 'That post is not on your list any more.', final: true };
  if (row.status === 'posted') return { ok: true, row };
  if (row.status === 'posting') return { ok: false, problem: 'That comment is being posted.', row };
  if (row.status !== 'ready' && row.status !== 'failed')
    return { ok: false, problem: 'That post is not waiting for a comment.', row, final: true };

  const text = (o.text ?? row.draft ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return { ok: false, problem: 'There is no comment to post yet.', row };
  if (text.length > COMMENT_MAX_CHARS)
    return { ok: false, problem: "That is over LinkedIn's length limit.", row };
  if (text.includes('{{')) return { ok: false, problem: 'Take the double braces out of the comment.', row };
  const ask =
    ((row.signals as { ask?: string }).ask as 'dm' | 'refer' | 'apply' | 'comment' | 'none') ?? 'none';
  // what Orbit posts on its own is only the draft that passed every check, untouched
  if (o.by === 'auto') {
    if (text !== (row.draft ?? '') || commentProblems(text, { ask }).length > 0)
      return { ok: false, problem: 'That draft needs the student to read it.', row, final: true };
  }

  // the owner's stop buttons
  if (!(await actionOn(db, 'sends')) || (o.by === 'auto' && !(await actionOn(db, 'auto_sends'))))
    return {
      ok: false,
      problem: 'Sending is paused for now.',
      row,
      retryAt: new Date(now.getTime() + 15 * 60_000),
    };

  const acct = await ownLinkedin(db, userId);
  const problem = accountProblem(acct);
  if (problem)
    return {
      ok: false,
      problem:
        problem === 'sign_in'
          ? 'LinkedIn needs you to sign in again before Orbit can comment.'
          : 'Connect LinkedIn in Settings first.',
      row,
    };
  const accountId = acct!.accountId!;

  // an old post is not worth a comment
  const born = row.posted_at ? new Date(row.posted_at) : new Date(row.created_at);
  if (now.getTime() - born.getTime() > TOO_OLD_DAYS * 86_400_000) {
    await db.sql`update orbit.comment_posts set status = 'expired', skip_reason = 'old' where id = ${row.id}::uuid and status in ('ready','failed')`;
    return {
      ok: false,
      problem: 'That post is too old for a comment now.',
      row: (await loadRow(db, userId, id))!,
      final: true,
    };
  }

  const tz = await userZone(db, userId);
  const settings = await loadSettings(db, userId);
  if (o.by === 'auto') {
    const hour = localParts(now, validZone(tz) ?? tz).hour;
    if (hour < COMMENT_CAPS.workStartHour || hour >= COMMENT_CAPS.workEndHour) {
      const next = new Date(now.getTime() + 20 * 60_000);
      return { ok: false, problem: 'Outside working hours.', row, retryAt: next };
    }
  }

  // the daily allowance, the gap, and one comment per author a week
  const [c] = await db.sql<{ today: number; first: Date | string | null; last: Date | string | null }>`
    select count(*) filter (where posted_at_ts >= ${dayStart(now, tz)}::timestamptz)::int as today,
           min(posted_at_ts) as first, max(posted_at_ts) as last
      from orbit.comment_posts where user_id = ${userId}::uuid and status = 'posted'`;
  const allowed = allowedToday({
    settingsCap: settings.dailyCap,
    firstPostedAt: c?.first ? new Date(c.first) : null,
    now,
  });
  if ((c?.today ?? 0) >= allowed)
    return {
      ok: false,
      problem: `You have reached today's limit of ${allowed} comments. Posting more in a day is what gets accounts restricted. The rest wait for tomorrow.`,
      row,
      retryAt: new Date(dayStart(now, tz).getTime() + 26 * 3_600_000),
    };
  const lastMs = c?.last ? new Date(c.last).getTime() : 0;
  const floor = o.by === 'auto' ? COMMENT_CAPS.minGapSeconds * 1000 : MANUAL_FLOOR_MS;
  if (now.getTime() - lastMs < floor)
    return {
      ok: false,
      problem: 'You just posted one. Wait a few minutes between comments.',
      row,
      retryAt: new Date(lastMs + nextGap(s.random)),
    };
  const [recent] = await db.sql<{ n: number }>`
    select count(*)::int as n from orbit.comment_posts
     where user_id = ${userId}::uuid and status = 'posted' and id <> ${row.id}::uuid
       and posted_at_ts > ${new Date(now.getTime() - COMMENT_CAPS.perAuthorDays * 86_400_000)}::timestamptz
       and ((${row.author_id}::text is not null and author_id = ${row.author_id}::text) or author_name = ${row.author_name})`;
  if ((recent?.n ?? 0) > 0)
    return {
      ok: false,
      problem: 'You already commented on this person this week. One a week keeps it from looking like a bot.',
      row,
      final: o.by === 'auto',
    };

  // claim the row: one comment at a time on one post
  const claimed = await db.sql<{ id: string; attempts: number; error: string | null }>`
    update orbit.comment_posts set status = 'posting', attempts = attempts + 1
     where id = ${row.id}::uuid and user_id = ${userId}::uuid and status in ('ready','failed')
     returning id, attempts, error`;
  if (!claimed[0]) return { ok: false, problem: 'That comment is being posted.', row };
  const engage = o.engage ?? commentsClient(s);

  const finish = async (patch: {
    status: PostRow['status'];
    final?: string;
    commentId?: string;
    error?: string | null;
    skip?: string;
    due?: Date | null;
  }): Promise<PostRow> => {
    await db.sql`
      update orbit.comment_posts
         set status = ${patch.status}, final = coalesce(${patch.final ?? null}, final),
             comment_id = coalesce(${patch.commentId ?? null}, comment_id),
             error = ${patch.error ?? null}, skip_reason = coalesce(${patch.skip ?? null}, skip_reason),
             posted_at_ts = case when ${patch.status} = 'posted' then ${now}::timestamptz else posted_at_ts end,
             due_at = ${patch.due ?? null}::timestamptz
       where id = ${row.id}::uuid and user_id = ${userId}::uuid`;
    await db.sql`
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      values (${userId}::uuid, ${o.by === 'auto' ? 'agent' : 'user'}, 'comments.post', 'comment_posts', ${row.id},
              ${{ status: patch.status, chars: text.length, edited: text !== (row.draft ?? ''), error: patch.error ?? null }}::jsonb)`;
    return (await loadRow(db, userId, id))!;
  };

  // a try that gave no answer last time: the comment may be on the post already
  if (row.error === 'unsure') {
    const there = await engage.hasComment(accountId, row.post_id, text);
    await countCall(db, accountId, 'comments_read');
    if (there.ok && there.value) return { ok: true, row: await finish({ status: 'posted', final: text }) };
    if (!there.ok && there.kind !== 'not_found') {
      const r = await finish({ status: 'failed', error: 'unsure' });
      return { ok: false, problem: failWords(there), row: r };
    }
  }

  const r = await engage.comment(accountId, row.post_id, text);
  await countCall(db, accountId, 'comment');
  if (r.ok)
    return {
      ok: true,
      row: await finish({
        status: 'posted',
        final: text,
        ...(r.value.commentId ? { commentId: r.value.commentId } : {}),
      }),
    };

  if (r.kind === 'not_found') {
    const gone = await finish({ status: 'expired', skip: 'post_gone' });
    return { ok: false, problem: failWords(r), row: gone, final: true };
  }
  if (r.kind === 'account' || r.kind === 'off' || r.kind === 'unconfigured' || r.kind === 'rate_limited') {
    const back = await finish({ status: 'ready' });
    return { ok: false, problem: failWords(r), row: back, retryAt: new Date(now.getTime() + 60 * 60_000) };
  }
  const after = await finish({
    status: 'failed',
    error: r.ambiguous ? 'unsure' : `refused:${r.type ?? r.status ?? 'x'}`.slice(0, 80),
  });
  return {
    ok: false,
    problem: failWords(r),
    row: after,
    final: !r.ambiguous && (claimed[0].attempts ?? 1) >= COMMENT_CAPS.maxAttempts,
  };
}

/** When the next auto comment may go, given the last one's time. */
export function nextAutoSlot(now: Date, lastAt: Date | null, random: () => number): Date {
  const earliest = lastAt ? lastAt.getTime() + nextGap(random) : now.getTime() + 60_000;
  return new Date(Math.max(now.getTime() + 60_000, earliest));
}

export { iso };
