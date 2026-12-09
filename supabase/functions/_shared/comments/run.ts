/**
 * Plan 46: one look for a student. Searches LinkedIn posts through their own account (a few, newest first), judges each
 * post with the free rules, keeps the best, has the mid model write one comment for each of the top few, and (auto mode)
 * schedules the drafts. Small on purpose: at most COMMENT_CAPS.searchesPerLook searches, and a few looks a day.
 */
import {
  activityIdOf,
  COMMENT_CAPS,
  type CommentCandidate,
  headlineCompany,
  judgePost,
  searchesFor,
  spamKeys,
  textKey,
} from '@orbit/core/comments/index';
import { buildUserContext, loadUserRow, styleCardOf, userFirstName, voiceText } from '../compose/context.ts';
import type { Db } from '../db.ts';
import type { SearchedPost } from '../providers/unipileWarmup';
import type { Services } from '../services.ts';
import { actionOn } from '../switches.ts';
import { commentsClient, countCall, nextAutoSlot } from './post.ts';
import { accountProblem, loadSettings, ownLinkedin } from './store.ts';
import { writeComment } from './write.ts';

export interface LookSummary {
  searched: number;
  found: number;
  kept: number;
  drafted: number;
  stopped?: 'paused' | 'account' | 'budget' | 'rate_limited' | 'switch' | 'unconfigured' | 'no_answer';
  error?: string;
}

const DAY = 86_400_000;

const toCandidate = (p: SearchedPost, query: string): CommentCandidate & { photo?: string } => {
  const activityId = activityIdOf(p.url) ?? activityIdOf(p.id);
  return {
    ...(p.author.photo ? { photo: p.author.photo } : {}),
    postId: p.id,
    ...(activityId ? { activityId } : {}),
    ...(p.url ? { url: p.url } : {}),
    text: p.text,
    ...(p.at ? { at: p.at } : {}),
    ...(p.reactions !== undefined ? { reactions: p.reactions } : {}),
    ...(p.comments !== undefined ? { comments: p.comments } : {}),
    isRepost: p.isRepost,
    query,
    author: {
      ...(p.author.id ? { id: p.author.id } : {}),
      ...(p.author.slug ? { slug: p.author.slug } : {}),
      ...(p.author.name ? { name: p.author.name } : {}),
      ...(p.author.headline ? { headline: p.author.headline } : {}),
      ...(p.author.url ? { url: p.author.url } : {}),
      ...(p.author.company ? { company: true } : {}),
    },
  };
};

/** A look for one student. `manual`: the student pressed Look now (a couple more looks a day are allowed). */
export async function runLook(
  s: Services,
  userId: string,
  o: { manual?: boolean } = {},
): Promise<LookSummary> {
  const { db } = s;
  const now = s.now();
  const out: LookSummary = { searched: 0, found: 0, kept: 0, drafted: 0 };
  const settings = await loadSettings(db, userId);
  const record = async () => {
    await db.sql`
      insert into orbit.comment_runs (user_id, searched, found, kept, drafted, stopped, error)
      values (${userId}::uuid, ${out.searched}, ${out.found}, ${out.kept}, ${out.drafted}, ${out.stopped ?? null}, ${out.error ?? null})`;
    await db.sql`update orbit.comment_settings set last_sourced_at = ${now}::timestamptz where user_id = ${userId}::uuid`;
    return out;
  };
  const stop = async (why: NonNullable<LookSummary['stopped']>) => {
    out.stopped = why;
    return record();
  };
  if (settings.paused) return stop('paused');
  const acct = await ownLinkedin(db, userId);
  if (accountProblem(acct)) return stop('account');
  const accountId = acct!.accountId!;
  const engage = commentsClient(s);
  if (!engage.configured) return stop('unconfigured');
  if (!(await actionOn(db, 'warmups'))) return stop('switch');

  const [today] = await db.sql<{ n: number; week: number }>`
    select count(*) filter (where created_at > ${new Date(now.getTime() - DAY)}::timestamptz)::int as n,
           count(*) filter (where created_at > ${new Date(now.getTime() - 7 * DAY)}::timestamptz)::int as week
      from orbit.comment_runs where user_id = ${userId}::uuid and searched > 0`;
  if ((today?.n ?? 0) >= COMMENT_CAPS.looksPerDay + (o.manual ? 2 : 0)) return stop('budget');

  const user = await loadUserRow(db, userId);
  const searches = searchesFor(today?.week ?? 0, settings.focus);
  const found: (CommentCandidate & { photo?: string })[] = [];
  let answered = false;
  for (const q of searches) {
    const r = await engage.searchPosts(accountId, { keywords: q, within: 'week', limit: 25 });
    out.searched++;
    if (!r.ok) {
      await countCall(db, accountId, 'search');
      if (r.kind === 'account') return stop('account');
      if (r.kind === 'rate_limited' || r.kind === 'busy') return stop('rate_limited');
      if (r.kind === 'off') return stop('switch');
      out.error = `${r.kind}${r.status ? ` ${r.status}` : ''}`;
      continue;
    }
    answered = true;
    await countCall(db, accountId, 'search');
    for (const p of r.value.posts) found.push(toCandidate(p, q));
  }
  if (!answered) return stop('no_answer');

  // one of each post, and what copied posts say under different names
  const seen = new Set<string>();
  const unique = found.filter((c) => {
    const k = c.activityId ?? c.postId;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  out.found = unique.length;
  const existing = await db.sql<{
    post_id: string;
    activity_id: string | null;
    body: string;
    author_name: string;
  }>`
    select post_id, activity_id, body, author_name from orbit.comment_posts
     where user_id = ${userId}::uuid and created_at > ${new Date(now.getTime() - 30 * DAY)}::timestamptz`;
  const known = new Set(existing.flatMap((e) => [e.post_id, e.activity_id].filter((x): x is string => !!x)));
  const fresh = unique.filter((c) => !known.has(c.postId) && !(c.activityId && known.has(c.activityId)));
  const spam = spamKeys([
    ...fresh.map((c) => ({
      text: c.text,
      ...(c.author.id ? { authorId: c.author.id } : {}),
      ...(c.author.name ? { authorName: c.author.name } : {}),
    })),
    ...existing.map((e) => ({ text: e.body, authorName: e.author_name })),
  ]);
  const ownName = (user.full_name ?? '').trim();
  const kept = fresh
    .filter((c) => !spam.has(textKey(c.text)))
    .map((c) => ({ c, v: judgePost(c, { now, ownName, focus: settings.focus }) }))
    .filter((x) => x.v.keep)
    .sort((a, b) => b.v.score - a.v.score);

  // one post per author in a look, and none for an author the student commented on this week
  const weekAuthors = await db.sql<{ author_id: string | null; author_name: string }>`
    select author_id, author_name from orbit.comment_posts
     where user_id = ${userId}::uuid and status in ('posted','posting')
       and posted_at_ts > ${new Date(now.getTime() - COMMENT_CAPS.perAuthorDays * DAY)}::timestamptz`;
  const blocked = new Set(
    weekAuthors.flatMap((a) => [a.author_id, a.author_name].filter((x): x is string => !!x)),
  );
  const authors = new Set<string>();
  const take = kept.filter(({ c }) => {
    const keys = [c.author.id, c.author.name].filter((x): x is string => !!x);
    if (keys.some((k) => blocked.has(k) || authors.has(k))) return false;
    for (const k of keys) authors.add(k);
    return true;
  });

  for (const { c, v } of take.slice(0, 30)) {
    const company = v.company ?? headlineCompany(c.author.headline).company;
    const rows = await db.sql<{ id: string }>`
      insert into orbit.comment_posts
        (user_id, post_id, activity_id, url, author_id, author_name, author_headline, author_company, author_url,
         author_photo, body, posted_at, reactions, comment_count, query, score, signals, summary, status)
      values (${userId}::uuid, ${c.postId}, ${c.activityId ?? null}, ${c.url ?? null}, ${c.author.id ?? null},
              ${c.author.name ?? ''}, ${c.author.headline ?? null}, ${company ?? null}, ${c.author.url ?? null},
              ${c.photo ?? null},
              ${c.text}, ${c.at ?? null}::timestamptz, ${c.reactions ?? null}, ${c.comments ?? null}, ${c.query ?? null},
              ${v.score}, ${{ ...v.signals, ask: v.ask, ...(v.role ? { role: v.role } : {}) }}::jsonb, ${v.summary}, 'new')
      on conflict do nothing
      returning id`;
    if (rows[0]) out.kept++;
  }

  out.drafted = await draftSome(s, userId, user, settings.mode === 'auto');
  await expireOld(db, userId, now);
  return record();
}

type UserRowT = Awaited<ReturnType<typeof loadUserRow>>;

/** Writes a comment for the best few posts that have none; in auto mode, gives each ready draft its time. */
export async function draftSome(s: Services, userId: string, user: UserRowT, auto: boolean): Promise<number> {
  const { db } = s;
  const now = s.now();
  const todo = await db.sql<{
    id: string;
    author_name: string;
    author_headline: string | null;
    body: string;
    signals: { ask?: string };
  }>`
    select id, author_name, author_headline, body, signals from orbit.comment_posts
     where user_id = ${userId}::uuid and status = 'new'
       and (posted_at is null or posted_at > ${new Date(now.getTime() - COMMENT_CAPS.maxPostAgeDays * DAY)}::timestamptz)
     order by score desc, created_at desc limit ${COMMENT_CAPS.draftsPerLook}`;
  if (!todo.length) return 0;
  const student = await buildUserContext(db, user);
  const voice = voiceText(styleCardOf(user));
  const recent = (
    await db.sql<{ final: string | null }>`
      select final from orbit.comment_posts where user_id = ${userId}::uuid and status = 'posted' and final is not null
       order by posted_at_ts desc limit 8`
  ).map((r) => r.final!);
  let drafted = 0;
  const [last] = await db.sql<{ at: Date | string | null }>`
    select max(coalesce(due_at, posted_at_ts)) as at from orbit.comment_posts
     where user_id = ${userId}::uuid and status in ('ready','posted') and coalesce(due_at, posted_at_ts) is not null`;
  let lastAt = last?.at ? new Date(last.at) : null;
  for (const p of todo) {
    const ask = (p.signals.ask as 'dm' | 'refer' | 'apply' | 'comment' | 'none') ?? 'none';
    const w = await writeComment(s.claude, {
      userId,
      studentFirstName: userFirstName(user),
      student,
      voice,
      authorName: p.author_name,
      authorHeadline: p.author_headline,
      postText: p.body,
      ask,
      recent,
    });
    if (w.comment) {
      let due: Date | null = null;
      if (auto) {
        due = nextAutoSlot(now, lastAt, s.random);
        lastAt = due;
      }
      await db.sql`
        update orbit.comment_posts set status = 'ready', draft = ${w.comment}, draft_note = null, due_at = ${due}::timestamptz,
               dm_draft = ${w.dm ?? null}
         where id = ${p.id}::uuid and status = 'new'`;
      recent.unshift(w.comment);
      drafted++;
    } else if (w.note === 'no_fit') {
      await db.sql`
        update orbit.comment_posts set status = 'skipped', skip_reason = 'no_fit', draft_note = 'no_fit'
         where id = ${p.id}::uuid and status = 'new'`;
    } else {
      // no writer, or its draft was not usable: the post waits as ready with no draft, so the student can write their own
      await db.sql`
        update orbit.comment_posts set status = 'ready', draft_note = ${w.note ?? 'not_usable'}
         where id = ${p.id}::uuid and status = 'new'`;
    }
  }
  return drafted;
}

/** Posts nobody acted on in a week, and new ones that aged out, leave the list. */
export async function expireOld(db: Db, userId: string, now: Date): Promise<void> {
  await db.sql`
    update orbit.comment_posts set status = 'expired', skip_reason = 'old', due_at = null
     where user_id = ${userId}::uuid and status in ('new','ready','failed')
       and (created_at < ${new Date(now.getTime() - COMMENT_CAPS.readyDays * DAY)}::timestamptz
            or (posted_at is not null and posted_at < ${new Date(now.getTime() - (COMMENT_CAPS.maxPostAgeDays + 3) * DAY)}::timestamptz))`;
}

/**
 * Auto mode on: each ready draft gets its time, one after another with the gap and some random minutes. Auto mode off:
 * every time is cleared and nothing posts without a tap.
 */
export async function scheduleReady(
  db: Db,
  userId: string,
  now: Date,
  random: () => number,
  on: boolean,
): Promise<void> {
  if (!on) {
    await db.sql`update orbit.comment_posts set due_at = null where user_id = ${userId}::uuid and status = 'ready'`;
    return;
  }
  const rows = await db.sql<{ id: string }>`
    select id from orbit.comment_posts
     where user_id = ${userId}::uuid and status = 'ready' and draft is not null and due_at is null
     order by score desc limit 12`;
  const [last] = await db.sql<{ at: Date | string | null }>`
    select max(coalesce(due_at, posted_at_ts)) as at from orbit.comment_posts
     where user_id = ${userId}::uuid and status in ('ready','posted') and coalesce(due_at, posted_at_ts) is not null`;
  let lastAt = last?.at ? new Date(last.at) : null;
  for (const r of rows) {
    const due = nextAutoSlot(now, lastAt, random);
    lastAt = due;
    await db.sql`update orbit.comment_posts set due_at = ${due}::timestamptz where id = ${r.id}::uuid and status = 'ready'`;
  }
}
