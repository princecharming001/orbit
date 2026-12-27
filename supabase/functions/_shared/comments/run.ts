/**
 * Plan 46: one look for a student. Searches LinkedIn posts through their own account (a few, newest first), judges each
 * post with the free rules, keeps the best, has the mid model write one comment for each of the top few, and (auto mode)
 * schedules the drafts. Small on purpose: at most COMMENT_CAPS.searchesPerLook searches, and a few looks a day.
 */
import {
  activityIdOf,
  COMMENT_CAPS,
  type CommentCandidate,
  type CommentMedia,
  type CommentSearch,
  cleanPostText,
  headlineCompany,
  judgePost,
  planSearches,
  spamKeys,
  textKey,
} from '@orbit/core/comments/index';
import type { z } from 'zod/v4';
import type { ClaudeResult } from '../claude.ts';
import { buildUserContext, loadUserRow, styleCardOf, userFirstName, voiceText } from '../compose/context.ts';
import type { Db } from '../db.ts';
import type { SearchedPost } from '../providers/unipileWarmup';
import type { Services } from '../services.ts';
import { actionOn } from '../switches.ts';
import { commentsClient, countCall, nextAutoSlot } from './post.ts';
import { accountProblem, loadSettings, ownLinkedin } from './store.ts';
import {
  type CommentAsked,
  type CommentWords,
  commentRequest,
  type commentSchema,
  writeComment,
} from './write.ts';

export interface LookSummary {
  searched: number;
  found: number;
  kept: number;
  drafted: number;
  stopped?: 'paused' | 'account' | 'budget' | 'rate_limited' | 'switch' | 'unconfigured' | 'no_answer';
  error?: string;
}

const DAY = 86_400_000;

type Found = CommentCandidate & { photo?: string; media?: CommentMedia[] };

const toCandidate = (p: SearchedPost, q: CommentSearch): Found => {
  const activityId = activityIdOf(p.url) ?? activityIdOf(p.id);
  const query = `${q.label}: ${q.keywords}${q.target ? ` @ ${q.target}` : ''}${q.authorKeywords ? ` (${q.authorKeywords})` : ''}`;
  return {
    ...(p.author.photo ? { photo: p.author.photo } : {}),
    ...(p.media?.length ? { media: p.media } : {}),
    ...(q.target && q.authorCompany?.length ? { viaTarget: q.target } : {}),
    postId: p.id,
    ...(activityId ? { activityId } : {}),
    ...(p.url ? { url: p.url } : {}),
    text: cleanPostText(p.text),
    ...(p.at ? { at: p.at } : {}),
    ...(p.reactions !== undefined ? { reactions: p.reactions } : {}),
    ...(p.comments !== undefined ? { comments: p.comments } : {}),
    isRepost: p.isRepost,
    query: query.slice(0, 300),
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
  const goal = await studentTargets(db, userId);
  const companies = await companyIds(s, accountId, goal.organizations, today?.week ?? 0);
  const searches = planSearches({
    look: today?.week ?? 0,
    companies,
    school: user.school,
    roles: goal.roles,
    focus: settings.focus,
  });
  const found: Found[] = [];
  let answered = false;
  for (const q of searches) {
    const r = await engage.searchPosts(accountId, {
      keywords: q.keywords,
      ...(q.authorCompany ? { authorCompany: q.authorCompany } : {}),
      ...(q.authorKeywords ? { authorKeywords: q.authorKeywords } : {}),
      within: 'week',
      limit: 25,
    });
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
    .map((c) => ({
      c,
      v: judgePost(c, {
        now,
        ownName,
        focus: settings.focus,
        targets: goal.organizations,
        roles: [...goal.roles, ...settings.focus.split(',')],
      }),
    }))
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
         author_photo, body, posted_at, reactions, comment_count, query, score, signals, summary, status, media, kind)
      values (${userId}::uuid, ${c.postId}, ${c.activityId ?? null}, ${c.url ?? null}, ${c.author.id ?? null},
              ${c.author.name ?? ''}, ${c.author.headline ?? null}, ${company ?? null}, ${c.author.url ?? null},
              ${c.photo ?? null},
              ${c.text}, ${c.at ?? null}::timestamptz, ${c.reactions ?? null}, ${c.comments ?? null}, ${c.query ?? null},
              ${v.score}, ${{ ...v.signals, ask: v.ask, ...(v.role ? { role: v.role } : {}) }}::jsonb, ${v.summary}, 'new',
              ${c.media?.length ? JSON.stringify(c.media) : null}::jsonb, ${v.kind ?? 'hiring'})
      on conflict do nothing
      returning id`;
    if (rows[0]) out.kept++;
  }

  // a first look, and one the student pressed for, is watched: written now
  const later = !o.manual && !!settings.lastSourcedAt;
  out.drafted = await draftSome(s, userId, user, settings.mode === 'auto', { later });
  await expireOld(db, userId, now);
  return record();
}

/** The companies and roles in the student's active goals, in order, each once. */
export async function studentTargets(
  db: Db,
  userId: string,
): Promise<{ organizations: string[]; roles: string[] }> {
  const rows = await db.sql<{ targets: { organizations?: unknown; roles?: unknown } | null }>`
    select targets from orbit.goals
     where user_id = ${userId}::uuid and status = 'active' and deleted_at is null
     order by priority, created_at limit 5`;
  const pick = (k: 'organizations' | 'roles') => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const r of rows) {
      const v = r.targets?.[k];
      for (const x of Array.isArray(v) ? v : []) {
        const t = typeof x === 'string' ? x.replace(/\s+/g, ' ').trim() : '';
        if (t.length < 2 || seen.has(t.toLowerCase())) continue;
        seen.add(t.toLowerCase());
        out.push(t);
      }
    }
    return out.slice(0, 12);
  };
  return { organizations: pick('organizations'), roles: pick('roles') };
}

/** How many company names a look may ask LinkedIn about (each name is asked once, then kept). */
const ID_LOOKUPS_PER_LOOK = 2;

/**
 * LinkedIn's company id for each target, from Orbit's kept answers, asking LinkedIn for at most a couple of new names a
 * look (the ones this look's searches use first). A name LinkedIn has no match for is kept with no id, and searched by
 * its words. Kept answers are asked again after 60 days.
 */
export async function companyIds(
  s: Services,
  accountId: string,
  names: readonly string[],
  look: number,
): Promise<{ name: string; id?: string }[]> {
  if (!names.length) return [];
  const { db } = s;
  const keys = names.map((n) => n.toLowerCase());
  const kept = await db.sql<{ query: string; li_id: string | null }>`
    select query, li_id from orbit.linkedin_ids
     where kind = 'COMPANY' and query = any(${keys}::text[])
       and fetched_at > ${new Date(s.now().getTime() - 60 * DAY)}::timestamptz`;
  const known = new Map(kept.map((k) => [k.query, k.li_id]));
  // ask first about the names this look searches (see planSearches: two companies a look, rotating)
  const start = (Math.abs(look) * 2) % names.length;
  const order = names.map((_, i) => names[(start + i) % names.length]!);
  let asked = 0;
  const engage = commentsClient(s);
  for (const name of order) {
    const key = name.toLowerCase();
    if (known.has(key) || asked >= ID_LOOKUPS_PER_LOOK) continue;
    asked++;
    const r = await engage.searchIds(accountId, 'COMPANY', name);
    await countCall(db, accountId, 'search');
    if (!r.ok) {
      if (r.kind === 'account' || r.kind === 'rate_limited' || r.kind === 'busy' || r.kind === 'off') break;
      continue;
    }
    const best = bestCompany(name, r.value);
    known.set(key, best?.id ?? null);
    await db.sql`
      insert into orbit.linkedin_ids (kind, query, li_id, name, fetched_at)
      values ('COMPANY', ${key}, ${best?.id ?? null}, ${best?.name ?? null}, ${s.now()}::timestamptz)
      on conflict (kind, query) do update set li_id = excluded.li_id, name = excluded.name, fetched_at = excluded.fetched_at`;
  }
  return names.map((name) => {
    const id = known.get(name.toLowerCase());
    return id ? { name, id } : { name };
  });
}

const plain = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const SUFFIX = /^(inc|llc|ltd|corp|co|company|labs?|technologies|technology|tech|ai|hq|group|io|app|global)$/;

/**
 * LinkedIn's match for a company name: the same name, or the name plus a word like Inc or Labs. Anything else is a
 * different company ("Triumph" is not "Triumph Motorcycles"), so no id: the name is searched by its words instead.
 */
export function bestCompany(
  name: string,
  items: readonly { id: string; name: string }[],
): { id: string; name: string } | undefined {
  const k = plain(name);
  return (
    items.find((i) => plain(i.name) === k) ??
    items.find((i) => {
      const n = plain(i.name);
      return (
        n.startsWith(`${k} `) &&
        n
          .slice(k.length + 1)
          .split(' ')
          .every((w) => SUFFIX.test(w))
      );
    })
  );
}

type UserRowT = Awaited<ReturnType<typeof loadUserRow>>;

/** How many comments are written at the same time. */
const DRAFT_AT_ONCE = 3;
const BATCH_HANDLER = 'comments.write';

type PostToWrite = {
  id: string;
  author_name: string;
  author_headline: string | null;
  author_id: string | null;
  body: string;
  signals: { ask?: string };
  kind: 'hiring' | 'insider' | null;
  author_company: string | null;
};

/** Everything the writer is told about the student, read once for a run of posts. */
async function writerFor(s: Services, userId: string, user: UserRowT) {
  const { db } = s;
  const [student, posted] = await Promise.all([
    buildUserContext(db, user),
    db.sql<{ final: string | null }>`
      select final from orbit.comment_posts where user_id = ${userId}::uuid and status = 'posted' and final is not null
       order by posted_at_ts desc limit 8`,
  ]);
  const voice = voiceText(styleCardOf(user));
  return {
    recent: posted.map((r) => r.final!),
    asked: async (p: PostToWrite, recent: string[]): Promise<CommentAsked> => ({
      userId,
      studentFirstName: userFirstName(user),
      student,
      voice,
      authorName: p.author_name,
      authorHeadline: p.author_headline,
      postText: p.body,
      ask: (p.signals.ask as CommentAsked['ask']) ?? 'none',
      recent,
      kind: p.kind ?? 'hiring',
      company: p.author_company,
      known: await knowsAuthor(db, userId, p.author_id),
    }),
  };
}

/** Whether the author of a post has written to the student before: a note to them is not a stranger's. */
export async function knowsAuthor(db: Db, userId: string, authorId: string | null): Promise<boolean> {
  if (!authorId) return false;
  const [r] = await db.sql<{ wrote: boolean }>`
    select exists (
      select 1 from orbit.people p join orbit.messages m on m.from_person_id = p.id and m.user_id = p.user_id
       where p.user_id = ${userId}::uuid and p.linkedin_member_id = ${authorId} and p.deleted_at is null
         and m.direction = 'in') as wrote`;
  return !!r?.wrote;
}

/** What came of writing for one post, on its row; true when it has a draft. In auto mode the draft gets its time. */
async function keepWords(
  s: Services,
  userId: string,
  id: string,
  w: CommentWords,
  auto: boolean,
): Promise<boolean> {
  const { db } = s;
  if (w.comment) {
    let due: Date | null = null;
    if (auto) {
      const [last] = await db.sql<{ at: Date | string | null }>`
        select max(coalesce(due_at, posted_at_ts)) as at from orbit.comment_posts
         where user_id = ${userId}::uuid and status in ('ready','posted') and coalesce(due_at, posted_at_ts) is not null`;
      due = nextAutoSlot(s.now(), last?.at ? new Date(last.at) : null, s.random);
    }
    const kept = await db.sql`
      update orbit.comment_posts set status = 'ready', draft = ${w.comment}, draft_note = null, due_at = ${due}::timestamptz,
             dm_draft = ${w.dm ?? null}
       where id = ${id}::uuid and status = 'new' returning 1`;
    return kept.length > 0;
  }
  if (w.note === 'no_fit')
    await db.sql`
      update orbit.comment_posts set status = 'skipped', skip_reason = 'no_fit', draft_note = 'no_fit'
       where id = ${id}::uuid and status = 'new'`;
  // no writer, or its draft was not usable: the post waits as ready with no draft, so the student can write their own
  else
    await db.sql`
      update orbit.comment_posts set status = 'ready', draft_note = ${w.note ?? 'not_usable'}
       where id = ${id}::uuid and status = 'new'`;
  return false;
}

/**
 * Writes a comment for the best few posts that have none; in auto mode, gives each ready draft its time. `later`:
 * nobody is waiting (a look Orbit started), so the writing goes through Message Batches at half price and the drafts
 * arrive within the hour (batchJobs.ts); where batching is off they are written now.
 */
export async function draftSome(
  s: Services,
  userId: string,
  user: UserRowT,
  auto: boolean,
  o: {
    limit?: number;
    /** the ids that got a usable draft, in order */
    done?: string[];
    later?: boolean;
  } = {},
): Promise<number> {
  const { db } = s;
  const todo = await db.sql<PostToWrite>`
    select id, author_name, author_headline, author_id, body, signals, kind, author_company from orbit.comment_posts
     where user_id = ${userId}::uuid and status = 'new'
       and (posted_at is null or posted_at > ${new Date(s.now().getTime() - COMMENT_CAPS.maxPostAgeDays * DAY)}::timestamptz)
     order by score desc, created_at desc limit ${o.limit ?? COMMENT_CAPS.draftsPerLook}`;
  if (!todo.length) return 0;
  const writer = await writerFor(s, userId, user);
  const { recent } = writer;
  let now = todo;
  if (o.later && s.claude.structuredBatch && s.claude.batching) {
    now = [];
    for (const p of todo) {
      const q = await s.claude.structuredBatch(
        // a batch runs when it runs, so what it wrote to the cache would be paid for and seldom read
        { ...commentRequest(await writer.asked(p, recent)), cache: false },
        { handler: BATCH_HANDLER, payload: { postId: p.id }, dedupeKey: `comment:${p.id}` },
      );
      if (!q.queued && q.reason !== 'duplicate') now.push(p);
    }
  }
  let drafted = 0;
  // a few at a time: each is one call to the writer, so a look's drafts take one round trip per batch, not per post.
  // Each batch sees the comments written before it, so openers still differ.
  for (let i = 0; i < now.length; i += DRAFT_AT_ONCE) {
    const some = now.slice(i, i + DRAFT_AT_ONCE);
    const seen = [...recent];
    const words = await Promise.all(
      some.map(async (p) =>
        writeComment(s.claude, await writer.asked(p, seen)).catch(
          (): CommentWords => ({ note: 'writer_failed' }),
        ),
      ),
    );
    for (const [j, p] of some.entries()) {
      const w = words[j]!;
      if (!(await keepWords(s, userId, p.id, w, auto))) continue;
      recent.unshift(w.comment!);
      drafted++;
      o.done?.push(p.id);
    }
  }
  return drafted;
}

/** A batch answered for one post: the same checks and the same row as a comment written on the spot. */
export async function commentFromBatch(
  s: Services,
  userId: string,
  postId: string,
  answer: () => Promise<ClaudeResult<z.infer<typeof commentSchema>>>,
): Promise<string> {
  const [p] = await s.db.sql<PostToWrite>`
    select id, author_name, author_headline, author_id, body, signals, kind, author_company from orbit.comment_posts
     where id = ${postId}::uuid and user_id = ${userId}::uuid and status = 'new'`;
  // written meanwhile (the student opened the page), dismissed or aged out
  if (!p) return 'not_wanted';
  const [user, settings] = await Promise.all([loadUserRow(s.db, userId), loadSettings(s.db, userId)]);
  const writer = await writerFor(s, userId, user);
  const w = await writeComment(s.claude, await writer.asked(p, writer.recent), answer);
  return (await keepWords(s, userId, postId, w, settings.mode === 'auto'))
    ? 'drafted'
    : (w.note ?? 'skipped');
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
