/**
 * The community inside a school group: forums by recruiting track (a thread per company), intro bounties, and the
 * reputation (ELO) both feed. Every route is for a member of the group named; a student outside it reads nothing.
 *
 *   POST /friends/groups/forum {slug, track?, sort?}           → the tracks with counts, a track's threads (Hot, New or
 *                                                                Top), and with no track the hottest across the group
 *   POST /friends/groups/forum/posts {slug, threadId}          → one thread and its posts
 *   POST /friends/groups/forum/thread {slug, track, company, body}  → starts a company's thread, or adds to it
 *   POST /friends/groups/forum/post {slug, threadId, body, parentId?}  → a reply, or an answer to one post
 *   POST /friends/groups/forum/vote {slug, postId, value?}     → 1 helpful, -1 not, 0 none; no value toggles helpful
 *   POST /friends/groups/forum/edit {slug, postId, body}       → the author rewrites a post
 *   POST /friends/groups/forum/delete {slug, postId}           → the author takes a post down
 *   POST /friends/groups/forum/report {slug, postId, reason?}  → a flag; three hide the post
 *   POST /friends/groups/bounties {slug}                       → the open and recent bounties
 *   POST /friends/groups/bounty {slug, ask, company?, reward}  → asks for an intro, staking ELO
 *   POST /friends/groups/bounty/offer {slug, id, note?}        → "I can help"
 *   POST /friends/groups/bounty/pick {slug, id, helperUserId}  → the asker chooses who helps
 *   POST /friends/groups/bounty/done {slug, id}                → the asker confirms the intro; the helper is paid
 *   POST /friends/groups/bounty/cancel {slug, id}              → the stake goes back
 *
 * The intro itself is never made here: the asker finds the helper's people in the group and asks the normal way, and
 * the helper forwards (orbit.friend_intro_asks), so the friend always forwards. When that forward goes out the bounty
 * settles on its own (settleBountyForAsk). Reputation is a ledger (orbit.reputation_events): 1000 plus its sum.
 */
import type {
  BountiesResponse,
  Bounty,
  BountyResponse,
  BountyStatus,
  CommunityMember,
  ForumPost,
  ForumPostResponse,
  ForumResponse,
  ForumStartResponse,
  ForumThread,
  ForumThreadResponse,
  GroupStanding,
} from '@orbit/core/server/api';
import {
  ASK_MAX,
  BOUNTIES_OPEN_MAX,
  BOUNTY_DAYS,
  BOUNTY_MAX,
  BOUNTY_MIN,
  ELO_HELPFUL,
  ELO_START,
  eloLevel,
  FORUM_CHANNEL,
  FORUM_SORTS,
  FORUM_TRACK_IDS,
  FORUM_TRACKS,
  type ForumSort,
  maxStake,
  POST_MAX,
  POSTS_PER_DAY,
  REPORTS_TO_HIDE,
  sortThreads,
} from '@orbit/core/text/groupCommunity';
import { normalizeCompany } from '@orbit/core/text/normalize';
import { type SchoolGroupDef, schoolGroup } from '@orbit/core/text/schoolGroups';
import { started } from '../../_shared/behind.ts';
import type { Db } from '../../_shared/db.ts';
import { badRequest, HttpError, json } from '../../_shared/http.ts';
import type { Ctx, Route } from '../api.ts';
import { body, optUuid, text, uuid } from './body.ts';

const DAY_MS = 86_400_000;

type UserCard = {
  id: string;
  email: string;
  full_name: string | null;
  first_name: string | null;
  avatar_url: string | null;
};
const nameOf = (u: Pick<UserCard, 'full_name' | 'first_name' | 'email'>) =>
  u.full_name?.trim() || u.first_name?.trim() || u.email.split('@')[0]!;

// ---- reputation ----------------------------------------------------------------------------------------------------

/** How the student stands: ELO, how far their groups reach, and the bounties they helped with. */
export async function standingOf(db: Db, me: string): Promise<GroupStanding> {
  const [[rep], [reach], [helped]] = await Promise.all([
    db.sql<{ n: number }>`
      select coalesce(sum(delta), 0)::int as n from orbit.reputation_events where user_id = ${me}::uuid`,
    // the people the other members of the student's groups share, each member once however many groups they share
    db.sql<{ n: number }>`
      select count(*)::int as n from orbit.friend_shares s
       where s.owner_user_id in (
         select distinct g2.user_id from orbit.group_members g1
           join orbit.group_members g2 on g2.group_slug = g1.group_slug and g2.status = 'member'
          where g1.user_id = ${me}::uuid and g1.status = 'member' and g2.user_id <> ${me}::uuid)`,
    db.sql<{ n: number }>`
      select count(*)::int as n from orbit.group_bounties
       where helper_user_id = ${me}::uuid and status = 'done'`,
  ]);
  const elo = ELO_START + (rep?.n ?? 0);
  return { elo, level: eloLevel(elo), reach: reach?.n ?? 0, helped: helped?.n ?? 0 };
}

async function eloOf(db: Db | { sql: Db['sql'] }, userId: string): Promise<number> {
  const [r] = await db.sql<{ n: number }>`
    select coalesce(sum(delta), 0)::int as n from orbit.reputation_events where user_id = ${userId}::uuid`;
  return ELO_START + (r?.n ?? 0);
}

/** The members as the community shows them: name, face and reputation, in one read each. */
async function cards(db: Db, ids: string[]): Promise<Map<string, CommunityMember>> {
  const out = new Map<string, CommunityMember>();
  const unique = [...new Set(ids)];
  if (!unique.length) return out;
  const [users, reps] = await Promise.all([
    db.query<UserCard>(
      `select id, email, full_name, first_name, avatar_url from orbit.users where id = any($1::uuid[])`,
      [unique],
    ),
    db.query<{ user_id: string; n: number }>(
      `select user_id, coalesce(sum(delta), 0)::int as n from orbit.reputation_events
        where user_id = any($1::uuid[]) group by user_id`,
      [unique],
    ),
  ]);
  const rep = new Map(reps.map((r) => [r.user_id, r.n]));
  for (const u of users) {
    const elo = ELO_START + (rep.get(u.id) ?? 0);
    out.set(u.id, { userId: u.id, name: nameOf(u), avatarUrl: u.avatar_url, elo, level: eloLevel(elo) });
  }
  return out;
}

const unknownMember = (id: string): CommunityMember => ({
  userId: id,
  name: 'Former member',
  avatarUrl: null,
  elo: ELO_START,
  level: 'Member',
});

// ---- membership ----------------------------------------------------------------------------------------------------

function defOf(b: Record<string, unknown>): SchoolGroupDef {
  const def = schoolGroup(typeof b.slug === 'string' ? b.slug : undefined);
  if (!def) throw badRequest('slug is not a group');
  return def;
}

/** The group, for a student who is in it: nobody else reads or writes its forum or its bounties. */
async function memberOnly(
  ctx: Ctx,
): Promise<{ def: SchoolGroupDef; b: Record<string, unknown>; me: string }> {
  const b = await body(ctx);
  const def = defOf(b);
  const me = ctx.userId!;
  const [row] = await ctx.db.sql<{ ok: boolean }>`
    select true as ok from orbit.group_members
     where group_slug = ${def.slug} and user_id = ${me}::uuid and status = 'member'`;
  if (!row) throw new HttpError(403, 'not_a_member', `Join ${def.name} to take part.`);
  return { def, b, me };
}

// ---- forums ----------------------------------------------------------------------------------------------------------

type ThreadRow = {
  id: string;
  track: string;
  company: string;
  title: string;
  posts: number;
  last_post_at: Date | string;
  created_at: Date | string;
  started_by: string;
  user_id: string;
  group_slug: string;
  score: number;
  snippet: string | null;
};

const iso = (d: Date | string) => new Date(d).toISOString();

const threadView = (
  r: ThreadRow,
  faces: ForumThread['faces'] = [],
  author?: { name: string; avatarUrl: string | null },
): ForumThread => ({
  id: r.id,
  track: r.track,
  company: r.company,
  title: r.title,
  posts: r.posts,
  lastPostAt: iso(r.last_post_at),
  createdAt: iso(r.created_at),
  startedBy: r.started_by,
  score: r.score ?? 0,
  snippet: (r.snippet ?? '').replace(/\s+/g, ' ').trim().slice(0, 180),
  faces,
  author: author ?? { name: r.started_by, avatarUrl: null },
});

const THREAD_SELECT = `select t.id, t.track, t.company, t.title, t.posts, t.last_post_at, t.created_at, t.group_slug, t.user_id,
    coalesce(nullif(trim(u.full_name), ''), nullif(trim(u.first_name), ''), split_part(u.email, '@', 1)) as started_by,
    (select coalesce(sum(v.value), 0) from orbit.group_post_votes v join orbit.group_posts p on p.id = v.post_id
      where p.thread_id = t.id and p.deleted_at is null)::int as score,
    (select left(p.body, 240) from orbit.group_posts p
      where p.thread_id = t.id and p.deleted_at is null and p.hidden_at is null order by p.created_at, p.id limit 1) as snippet
  from orbit.group_threads t join orbit.users u on u.id = t.user_id`;

/** Up to three faces per thread: the members who wrote in it most recently. */
async function facesOf(db: Db, ids: string[]): Promise<Map<string, ForumThread['faces']>> {
  const out = new Map<string, ForumThread['faces']>();
  if (!ids.length) return out;
  const rows = await db.query<{ thread_id: string; user_id: string; at: Date | string }>(
    `select thread_id, user_id, max(created_at) as at from orbit.group_posts
      where thread_id = any($1::uuid[]) and deleted_at is null group by thread_id, user_id`,
    [ids],
  );
  const people = await cards(
    db,
    rows.map((r) => r.user_id),
  );
  const by = new Map<string, typeof rows>();
  for (const r of rows) by.set(r.thread_id, [...(by.get(r.thread_id) ?? []), r]);
  for (const [id, rs] of by)
    out.set(
      id,
      rs
        .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
        .slice(0, 3)
        .map((r) => {
          const c = people.get(r.user_id);
          return { name: c?.name ?? 'Former member', avatarUrl: c?.avatarUrl ?? null };
        }),
    );
  return out;
}

async function threadViews(db: Db, rows: ThreadRow[]): Promise<ForumThread[]> {
  const [faces, people] = await Promise.all([
    facesOf(
      db,
      rows.map((r) => r.id),
    ),
    cards(
      db,
      rows.map((r) => r.user_id),
    ),
  ]);
  return rows.map((r) => {
    const who = people.get(r.user_id);
    return threadView(r, faces.get(r.id), who && { name: who.name, avatarUrl: who.avatarUrl });
  });
}

const sortOf = (v: unknown): ForumSort => (FORUM_SORTS.includes(v as ForumSort) ? (v as ForumSort) : 'hot');

async function forum(ctx: Ctx): Promise<Response> {
  const { def, b } = await memberOnly(ctx);
  const track = typeof b.track === 'string' ? b.track : undefined;
  if (track && !FORUM_TRACK_IDS.includes(track as never)) throw badRequest('track is not one of the tracks');
  const sort = sortOf(b.sort);
  // the channel: every post in the group, whatever track it was written in, in the order asked
  if (b.all === true) {
    const rows = await ctx.db.query<ThreadRow>(
      `${THREAD_SELECT} where t.group_slug = $1 and t.deleted_at is null order by t.last_post_at desc limit 300`,
      [def.slug],
    );
    const views = sortThreads(await threadViews(ctx.db, rows), sort, ctx.now()).slice(0, 100);
    const all: ForumResponse = { slug: def.slug, tracks: [], threads: views, hot: [] };
    return json(200, all);
  }
  const now = ctx.now();
  const counting = started(
    ctx.db.sql<{ track: string; threads: number; posts: number }>`
      select track, count(*)::int as threads, coalesce(sum(posts), 0)::int as posts
        from orbit.group_threads where group_slug = ${def.slug} and deleted_at is null group by track`,
  );
  // a track's threads in the order asked; with no track, the hottest of the last month across the group
  const rows = track
    ? await ctx.db.query<ThreadRow>(
        `${THREAD_SELECT} where t.group_slug = $1 and t.track = $2 and t.deleted_at is null
          order by t.last_post_at desc limit 300`,
        [def.slug, track],
      )
    : await ctx.db.query<ThreadRow>(
        `${THREAD_SELECT} where t.group_slug = $1 and t.deleted_at is null and t.last_post_at > $2::timestamptz
          order by t.last_post_at desc limit 100`,
        [def.slug, new Date(now.getTime() - 30 * DAY_MS)],
      );
  const views = await threadViews(ctx.db, rows);
  const counts = await counting;
  const out: ForumResponse = {
    slug: def.slug,
    tracks: FORUM_TRACKS.map((t) => ({
      track: t.id,
      threads: counts.find((c) => c.track === t.id)?.threads ?? 0,
      posts: counts.find((c) => c.track === t.id)?.posts ?? 0,
    })),
    threads: track ? sortThreads(views, sort, now).slice(0, 100) : [],
    hot: track ? [] : sortThreads(views, 'hot', now).slice(0, 3),
  };
  return json(200, out);
}

type PostRow = {
  id: string;
  user_id: string;
  body: string;
  created_at: Date | string;
  parent_id: string | null;
  edited_at: Date | string | null;
  hidden_at: Date | string | null;
  deleted_at: Date | string | null;
  thread_id: string;
  group_slug: string;
  up: number;
  down: number;
  my_vote: number;
  reported: boolean;
};

const POST_SELECT = `select p.id, p.user_id, p.body, p.created_at, p.parent_id, p.edited_at, p.hidden_at, p.deleted_at,
    p.thread_id, p.group_slug,
    (select count(*) from orbit.group_post_votes v where v.post_id = p.id and v.value = 1)::int as up,
    (select count(*) from orbit.group_post_votes v where v.post_id = p.id and v.value = -1)::int as down,
    coalesce((select v.value from orbit.group_post_votes v where v.post_id = p.id and v.user_id = $1::uuid), 0)::int
      as my_vote,
    exists (select 1 from orbit.group_post_reports r where r.post_id = p.id and r.user_id = $1::uuid) as reported
  from orbit.group_posts p`;

async function postViews(db: Db, me: string, rows: PostRow[]): Promise<ForumPost[]> {
  const people = await cards(
    db,
    rows.filter((r) => !r.deleted_at).map((r) => r.user_id),
  );
  return rows.map((r) => {
    const mine = r.user_id === me;
    const deleted = !!r.deleted_at;
    // a hidden post keeps its body for its author alone; a deleted one keeps nothing but its place
    const hidden = !deleted && !!r.hidden_at;
    const myVote = (r.my_vote === 1 ? 1 : r.my_vote === -1 ? -1 : 0) as ForumPost['myVote'];
    return {
      id: r.id,
      author: deleted
        ? { ...unknownMember(r.user_id), userId: '', name: 'Deleted' }
        : (people.get(r.user_id) ?? unknownMember(r.user_id)),
      body: deleted || (hidden && !mine) ? '' : r.body,
      createdAt: iso(r.created_at),
      parentId: r.parent_id,
      editedAt: r.edited_at ? iso(r.edited_at) : null,
      up: r.up,
      down: r.down,
      score: r.up - r.down,
      myVote,
      deleted,
      hidden,
      reported: r.reported,
      helpful: r.up,
      mine: mine && !deleted,
      voted: myVote === 1,
    };
  });
}

async function postById(db: Db, me: string, id: string): Promise<PostRow | undefined> {
  const [row] = await db.query<PostRow>(`${POST_SELECT} where p.id = $2`, [me, id]);
  return row;
}

/** One post as the member reads it. */
async function postViewOf(db: Db, me: string, id: string): Promise<ForumPost> {
  return (await postViews(db, me, [(await postById(db, me, id))!]))[0]!;
}

async function threadIn(db: Db, slug: string, id: string): Promise<ThreadRow> {
  const [t] = await db.query<ThreadRow>(`${THREAD_SELECT} where t.id = $1 and t.deleted_at is null`, [id]);
  if (!t || t.group_slug !== slug) throw new HttpError(404, 'not_found', 'that thread is not in this group');
  return t;
}

async function thread(ctx: Ctx): Promise<Response> {
  const { def, b, me } = await memberOnly(ctx);
  const t = await threadIn(ctx.db, def.slug, uuid(b, 'threadId'));
  const all = await ctx.db.query<PostRow>(
    `${POST_SELECT} where p.thread_id = $2 order by p.created_at, p.id limit 500`,
    [me, t.id],
  );
  // a deleted post stays only as the place its answers hang from
  const answered = new Set(all.filter((p) => !p.deleted_at && p.parent_id).map((p) => p.parent_id));
  const rows = all.filter((p) => !p.deleted_at || answered.has(p.id));
  const [[view], posts] = await Promise.all([threadViews(ctx.db, [t]), postViews(ctx.db, me, rows)]);
  const out: ForumThreadResponse = { thread: view!, posts };
  return json(200, out);
}

/** A member writes at most this many posts a day: a forum, not a feed. */
async function underPostLimit(ctx: Ctx, me: string): Promise<void> {
  const since = new Date(ctx.now().getTime() - DAY_MS);
  const [r] = await ctx.db.sql<{ n: number }>`
    select count(*)::int as n from orbit.group_posts
     where user_id = ${me}::uuid and created_at > ${since}::timestamptz`;
  if ((r?.n ?? 0) >= POSTS_PER_DAY)
    throw new HttpError(429, 'rate_limited', `At most ${POSTS_PER_DAY} posts a day. Come back tomorrow.`);
}

async function addPost(
  tx: Db,
  threadId: string,
  slug: string,
  me: string,
  bodyText: string,
  now: Date,
  parentId: string | null = null,
): Promise<string> {
  // a thread's posts never share a moment, so the first post is always the first, however fast the replies come
  const [p] = await tx.sql<{ id: string; created_at: Date }>`
    insert into orbit.group_posts (thread_id, group_slug, user_id, body, created_at, parent_id)
    values (${threadId}::uuid, ${slug}, ${me}::uuid, ${bodyText},
            greatest(${now}::timestamptz,
              (select max(created_at) + interval '1 millisecond' from orbit.group_posts where thread_id = ${threadId}::uuid)),
            ${parentId}::uuid)
    returning id, created_at`;
  await tx.sql`
    update orbit.group_threads set posts = posts + 1, last_post_at = ${p!.created_at}::timestamptz
     where id = ${threadId}::uuid`;
  return p!.id;
}

async function startThread(ctx: Ctx): Promise<Response> {
  const { def, b, me } = await memberOnly(ctx);
  const track = typeof b.track === 'string' && b.track ? b.track : FORUM_CHANNEL;
  if (track !== FORUM_CHANNEL && !FORUM_TRACK_IDS.includes(track as never))
    throw badRequest('track is not one of the tracks');
  const bodyText = text(b, 'body', POST_MAX);
  await underPostLimit(ctx, me);
  const now = ctx.now();
  if (track === FORUM_CHANNEL) {
    // a post in the channel: its own thread every time, a company only when the member names one
    const company = typeof b.company === 'string' ? b.company.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    const key = company ? (normalizeCompany(company) || company.toLowerCase()).slice(0, 80) : '';
    const title = (company || bodyText.replace(/\s+/g, ' ').trim()).slice(0, 120);
    const made = await ctx.db.begin(async (tx) => {
      const [t] = await tx.sql<{ id: string }>`
        insert into orbit.group_threads (group_slug, user_id, track, company, company_key, title, last_post_at, created_at)
        values (${def.slug}, ${me}::uuid, ${track}, ${company}, ${key}, ${title}, ${now}::timestamptz, ${now}::timestamptz)
        returning id`;
      return { threadId: t!.id, postId: await addPost(tx, t!.id, def.slug, me, bodyText, now) };
    });
    const [[t], view] = await Promise.all([
      threadIn(ctx.db, def.slug, made.threadId).then((x) => threadViews(ctx.db, [x])),
      postViewOf(ctx.db, me, made.postId),
    ]);
    const out: ForumStartResponse = { thread: t!, post: view };
    return json(200, out);
  }
  const company = text(b, 'company', 80);
  const key = (normalizeCompany(company) || company.toLowerCase()).slice(0, 80);
  const made = await ctx.db.begin(async (tx) => {
    let [t] = await tx.query<ThreadRow>(
      `${THREAD_SELECT} where t.group_slug = $1 and t.track = $2 and t.company_key = $3 and t.deleted_at is null`,
      [def.slug, track, key],
    );
    if (!t) {
      await tx.sql`
        insert into orbit.group_threads (group_slug, user_id, track, company, company_key, title, last_post_at, created_at)
        values (${def.slug}, ${me}::uuid, ${track}, ${company}, ${key}, ${`${company} recruiting`}, ${now}::timestamptz,
                ${now}::timestamptz)
        on conflict do nothing`;
      [t] = await tx.query<ThreadRow>(
        `${THREAD_SELECT} where t.group_slug = $1 and t.track = $2 and t.company_key = $3 and t.deleted_at is null`,
        [def.slug, track, key],
      );
    }
    const postId = await addPost(tx, t!.id, def.slug, me, bodyText, now);
    return { threadId: t!.id, postId };
  });
  const [[t], view] = await Promise.all([
    threadIn(ctx.db, def.slug, made.threadId).then((x) => threadViews(ctx.db, [x])),
    postViewOf(ctx.db, me, made.postId),
  ]);
  const out: ForumStartResponse = { thread: t!, post: view };
  return json(200, out);
}

/** A post in this group's thread, live; 404 otherwise. */
async function livePost(db: Db, me: string, slug: string, id: string): Promise<PostRow> {
  const row = await postById(db, me, id);
  if (!row || row.group_slug !== slug || row.deleted_at)
    throw new HttpError(404, 'not_found', 'that post is not in this group');
  return row;
}

async function postResponse(ctx: Ctx, me: string, id: string, extra: Partial<ForumPostResponse> = {}) {
  const [view, standing] = await Promise.all([postViewOf(ctx.db, me, id), standingOf(ctx.db, me)]);
  const out: ForumPostResponse = { post: view, standing, ...extra };
  return json(200, out);
}

async function reply(ctx: Ctx): Promise<Response> {
  const { def, b, me } = await memberOnly(ctx);
  const t = await threadIn(ctx.db, def.slug, uuid(b, 'threadId'));
  const bodyText = text(b, 'body', POST_MAX);
  // an answer to a post hangs one level under it: an answer to an answer joins the same conversation
  let parentId: string | null = null;
  const asked = optUuid(b, 'parentId');
  if (asked) {
    const parent = await livePost(ctx.db, me, def.slug, asked);
    if (parent.thread_id !== t.id) throw badRequest('parentId is not in this thread');
    parentId = parent.parent_id ?? parent.id;
    const [first] = await ctx.db.sql<{ id: string }>`
      select id from orbit.group_posts where thread_id = ${t.id}::uuid order by created_at, id limit 1`;
    if (first?.id === parentId) parentId = null;
  }
  await underPostLimit(ctx, me);
  const id = await ctx.db.begin((tx) => addPost(tx, t.id, def.slug, me, bodyText, ctx.now(), parentId));
  return postResponse(ctx, me, id);
}

/**
 * A vote: 1 (helpful), -1 (not helpful) or 0 (none). No value toggles helpful, as before. Only a helpful vote gives
 * the author ELO, and moving off it takes that back. Never on one's own post.
 */
async function vote(ctx: Ctx): Promise<Response> {
  const { def, b, me } = await memberOnly(ctx);
  const postId = uuid(b, 'postId');
  const post = await livePost(ctx.db, me, def.slug, postId);
  if (post.user_id === me) throw new HttpError(409, 'own_post', 'You cannot vote on your own post.');
  const raw = b.value;
  if (raw !== undefined && raw !== 1 && raw !== -1 && raw !== 0) throw badRequest('value must be 1, -1 or 0');
  const value = raw === undefined ? (post.my_vote === 1 ? 0 : 1) : raw;
  await ctx.db.begin(async (tx) => {
    if (value === 0)
      await tx.sql`delete from orbit.group_post_votes where post_id = ${postId}::uuid and user_id = ${me}::uuid`;
    else
      await tx.sql`
        insert into orbit.group_post_votes (post_id, user_id, value) values (${postId}::uuid, ${me}::uuid, ${value})
        on conflict (post_id, user_id) do update set value = excluded.value, created_at = now()`;
    if (value === 1)
      await tx.sql`
        insert into orbit.reputation_events (user_id, group_slug, delta, kind, ref, from_user_id)
        values (${post.user_id}::uuid, ${def.slug}, ${ELO_HELPFUL}, 'post_helpful', ${postId}::uuid, ${me}::uuid)
        on conflict do nothing`;
    else
      await tx.sql`
        delete from orbit.reputation_events
         where kind = 'post_helpful' and ref = ${postId}::uuid and from_user_id = ${me}::uuid`;
  });
  return postResponse(ctx, me, postId);
}

/** The author rewrites their post; it says "edited" from then on. */
async function edit(ctx: Ctx): Promise<Response> {
  const { def, b, me } = await memberOnly(ctx);
  const postId = uuid(b, 'postId');
  const post = await livePost(ctx.db, me, def.slug, postId);
  if (post.user_id !== me) throw new HttpError(403, 'not_yours', 'Only its author can edit a post.');
  const bodyText = text(b, 'body', POST_MAX);
  if (bodyText !== post.body)
    await ctx.db.sql`
      update orbit.group_posts set body = ${bodyText}, edited_at = ${ctx.now()}::timestamptz where id = ${postId}::uuid`;
  return postResponse(ctx, me, postId);
}

/**
 * The author takes their post down. The ELO its helpful votes gave goes with it; a post others answered keeps its
 * place, empty, so the answers still read; a thread left with no posts closes.
 */
async function remove(ctx: Ctx): Promise<Response> {
  const { def, b, me } = await memberOnly(ctx);
  const postId = uuid(b, 'postId');
  const post = await livePost(ctx.db, me, def.slug, postId);
  if (post.user_id !== me) throw new HttpError(403, 'not_yours', 'Only its author can delete a post.');
  const now = ctx.now();
  const threadGone = await ctx.db.begin(async (tx) => {
    await tx.sql`update orbit.group_posts set deleted_at = ${now}::timestamptz where id = ${postId}::uuid`;
    await tx.sql`delete from orbit.reputation_events where kind = 'post_helpful' and ref = ${postId}::uuid`;
    const [t] = await tx.sql<{ posts: number }>`
      update orbit.group_threads set posts = greatest(posts - 1, 0) where id = ${post.thread_id}::uuid returning posts`;
    if ((t?.posts ?? 0) > 0) return false;
    await tx.sql`update orbit.group_threads set deleted_at = ${now}::timestamptz where id = ${post.thread_id}::uuid`;
    return true;
  });
  return postResponse(ctx, me, postId, { threadGone });
}

/** A member flags a post; enough flags hide it from everyone but its author. Once each, never one's own. */
async function report(ctx: Ctx): Promise<Response> {
  const { def, b, me } = await memberOnly(ctx);
  const postId = uuid(b, 'postId');
  const post = await livePost(ctx.db, me, def.slug, postId);
  if (post.user_id === me) throw new HttpError(409, 'own_post', 'You cannot report your own post.');
  const reason = typeof b.reason === 'string' ? b.reason.trim().slice(0, 200) || null : null;
  await ctx.db.begin(async (tx) => {
    await tx.sql`
      insert into orbit.group_post_reports (post_id, user_id, reason) values (${postId}::uuid, ${me}::uuid, ${reason})
      on conflict do nothing`;
    await tx.sql`
      update orbit.group_posts set hidden_at = ${ctx.now()}::timestamptz
       where id = ${postId}::uuid and hidden_at is null
         and (select count(*) from orbit.group_post_reports r where r.post_id = ${postId}::uuid) >= ${REPORTS_TO_HIDE}`;
  });
  return postResponse(ctx, me, postId);
}

// ---- bounties ----------------------------------------------------------------------------------------------------------

type BountyRow = {
  id: string;
  user_id: string;
  ask: string;
  company: string | null;
  reward: number;
  status: BountyStatus;
  helper_user_id: string | null;
  created_at: Date | string;
  expires_at: Date | string;
};

/** Bounties that ran out give the stake back to the one who asked, once. */
async function expireBounties(db: Db, slug: string, now: Date): Promise<void> {
  await db.begin(async (tx) => {
    const gone = await tx.sql<{ id: string; user_id: string; reward: number }>`
      update orbit.group_bounties set status = 'expired'
       where group_slug = ${slug} and status in ('open', 'claimed') and expires_at < ${now}::timestamptz
       returning id, user_id, reward`;
    if (gone.length)
      await tx.sql`
        insert into orbit.reputation_events (user_id, group_slug, delta, kind, ref)
        select g.user_id, ${slug}, g.reward, 'bounty_refund', g.id
          from jsonb_to_recordset(${JSON.stringify(gone)}::jsonb) as g(id uuid, user_id uuid, reward int)
        on conflict do nothing`;
  });
}

async function bountyViews(db: Db, me: string, rows: BountyRow[]): Promise<Bounty[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const offers = await db.query<{ bounty_id: string; user_id: string; note: string }>(
    `select bounty_id, user_id, note from orbit.group_bounty_offers
      where bounty_id = any($1::uuid[]) order by created_at`,
    [ids],
  );
  const people = await cards(db, [
    ...rows.map((r) => r.user_id),
    ...rows.flatMap((r) => (r.helper_user_id ? [r.helper_user_id] : [])),
    ...offers.filter((o) => rows.find((r) => r.id === o.bounty_id)?.user_id === me).map((o) => o.user_id),
  ]);
  return rows.map((r): Bounty => {
    const mine = r.user_id === me;
    const own = offers.filter((o) => o.bounty_id === r.id);
    return {
      id: r.id,
      ask: r.ask,
      ...(r.company ? { company: r.company } : {}),
      reward: r.reward,
      status: r.status,
      author: people.get(r.user_id) ?? unknownMember(r.user_id),
      mine,
      createdAt: iso(r.created_at),
      expiresAt: iso(r.expires_at),
      // who offered is for the one who asked; everyone else sees how many, and whether they did
      offers: mine
        ? own.map((o) => ({
            member: people.get(o.user_id) ?? unknownMember(o.user_id),
            note: o.note,
            mine: false,
          }))
        : [],
      offerCount: own.length,
      offered: own.some((o) => o.user_id === me),
      ...(r.helper_user_id
        ? { helper: people.get(r.helper_user_id) ?? unknownMember(r.helper_user_id) }
        : {}),
    };
  });
}

const BOUNTY_COLUMNS = 'id, user_id, ask, company, reward, status, helper_user_id, created_at, expires_at';

async function bountyIn(db: Db, slug: string, id: string): Promise<BountyRow> {
  const [r] = await db.query<BountyRow & { group_slug: string }>(
    `select ${BOUNTY_COLUMNS}, group_slug from orbit.group_bounties where id = $1`,
    [id],
  );
  if (!r || r.group_slug !== slug) throw new HttpError(404, 'not_found', 'that bounty is not in this group');
  return r;
}

async function oneBounty(ctx: Ctx, me: string, id: string): Promise<BountyResponse> {
  const [r] = await ctx.db.query<BountyRow>(
    `select ${BOUNTY_COLUMNS} from orbit.group_bounties where id = $1`,
    [id],
  );
  const [[bounty], standing] = await Promise.all([bountyViews(ctx.db, me, [r!]), standingOf(ctx.db, me)]);
  return { bounty: bounty!, standing };
}

async function bounties(ctx: Ctx): Promise<Response> {
  const { def, me } = await memberOnly(ctx);
  await expireBounties(ctx.db, def.slug, ctx.now());
  const since = new Date(ctx.now().getTime() - 30 * DAY_MS);
  const rows = await ctx.db.query<BountyRow>(
    `select ${BOUNTY_COLUMNS} from orbit.group_bounties
      where group_slug = $1 and (status in ('open', 'claimed') or (status = 'done' and done_at > $2))
      order by (status = 'open') desc, created_at desc limit 100`,
    [def.slug, since],
  );
  const [views, standing] = await Promise.all([bountyViews(ctx.db, me, rows), standingOf(ctx.db, me)]);
  const out: BountiesResponse = { slug: def.slug, bounties: views, standing };
  return json(200, out);
}

async function newBounty(ctx: Ctx): Promise<Response> {
  const { def, b, me } = await memberOnly(ctx);
  const ask = text(b, 'ask', ASK_MAX);
  const company = typeof b.company === 'string' && b.company.trim() ? b.company.trim().slice(0, 80) : null;
  const reward = Number(b.reward);
  if (!Number.isInteger(reward) || reward < BOUNTY_MIN || reward > BOUNTY_MAX)
    throw badRequest(`reward is a whole number from ${BOUNTY_MIN} to ${BOUNTY_MAX}`);
  const now = ctx.now();
  const id = await ctx.db.begin(async (tx) => {
    const [open] = await tx.sql<{ n: number }>`
      select count(*)::int as n from orbit.group_bounties
       where user_id = ${me}::uuid and status in ('open', 'claimed')`;
    if ((open?.n ?? 0) >= BOUNTIES_OPEN_MAX)
      throw new HttpError(
        409,
        'too_many',
        `You have ${BOUNTIES_OPEN_MAX} bounties open. Finish or cancel one first.`,
      );
    const elo = await eloOf(tx, me);
    if (reward > maxStake(elo))
      throw new HttpError(
        409,
        'not_enough_elo',
        `You can stake up to ${maxStake(elo)} ELO now. Help someone or write a helpful post to earn more.`,
      );
    const [r] = await tx.sql<{ id: string }>`
      insert into orbit.group_bounties (group_slug, user_id, ask, company, reward, expires_at, created_at)
      values (${def.slug}, ${me}::uuid, ${ask}, ${company}, ${reward},
              ${new Date(now.getTime() + BOUNTY_DAYS * DAY_MS)}::timestamptz, ${now}::timestamptz)
      returning id`;
    await tx.sql`
      insert into orbit.reputation_events (user_id, group_slug, delta, kind, ref)
      values (${me}::uuid, ${def.slug}, ${-reward}, 'bounty_stake', ${r!.id}::uuid)`;
    return r!.id;
  });
  return json(200, await oneBounty(ctx, me, id));
}

async function offer(ctx: Ctx): Promise<Response> {
  const { def, b, me } = await memberOnly(ctx);
  const r = await bountyIn(ctx.db, def.slug, uuid(b, 'id'));
  if (r.user_id === me) throw new HttpError(409, 'own_bounty', 'You asked for this one.');
  if (r.status !== 'open') throw new HttpError(409, 'not_open', 'This bounty is no longer open.');
  const note = typeof b.note === 'string' ? b.note.trim().slice(0, 200) : '';
  await ctx.db.sql`
    insert into orbit.group_bounty_offers (bounty_id, user_id, note) values (${r.id}::uuid, ${me}::uuid, ${note})
    on conflict (bounty_id, user_id) do update set note = excluded.note`;
  return json(200, await oneBounty(ctx, me, r.id));
}

async function pick(ctx: Ctx): Promise<Response> {
  const { def, b, me } = await memberOnly(ctx);
  const r = await bountyIn(ctx.db, def.slug, uuid(b, 'id'));
  if (r.user_id !== me) throw new HttpError(403, 'not_yours', 'Only the one who asked can choose.');
  if (r.status !== 'open') throw new HttpError(409, 'not_open', 'This bounty is no longer open.');
  const helper = uuid(b, 'helperUserId');
  const [o] = await ctx.db.sql<{ user_id: string }>`
    select o.user_id from orbit.group_bounty_offers o
      join orbit.group_members g on g.user_id = o.user_id and g.group_slug = ${def.slug} and g.status = 'member'
     where o.bounty_id = ${r.id}::uuid and o.user_id = ${helper}::uuid`;
  if (!o) throw new HttpError(409, 'no_offer', 'They have not offered to help.');
  await ctx.db.sql`
    update orbit.group_bounties set status = 'claimed', helper_user_id = ${helper}::uuid,
           claimed_at = ${ctx.now()}::timestamptz where id = ${r.id}::uuid`;
  return json(200, await oneBounty(ctx, me, r.id));
}

/** Pays the helper the stake. Once: a bounty that is not 'claimed' pays nobody. */
async function settle(db: Db, bountyId: string, now: Date): Promise<boolean> {
  return db.begin(async (tx) => {
    const [r] = await tx.sql<{ helper_user_id: string | null; reward: number; group_slug: string }>`
      update orbit.group_bounties set status = 'done', done_at = ${now}::timestamptz
       where id = ${bountyId}::uuid and status = 'claimed' and helper_user_id is not null
       returning helper_user_id, reward, group_slug`;
    if (!r) return false;
    await tx.sql`
      insert into orbit.reputation_events (user_id, group_slug, delta, kind, ref)
      values (${r.helper_user_id}::uuid, ${r.group_slug}, ${r.reward}, 'bounty_paid', ${bountyId}::uuid)
      on conflict do nothing`;
    return true;
  });
}

async function done(ctx: Ctx): Promise<Response> {
  const { def, b, me } = await memberOnly(ctx);
  const r = await bountyIn(ctx.db, def.slug, uuid(b, 'id'));
  if (r.user_id !== me)
    throw new HttpError(403, 'not_yours', 'Only the one who asked can confirm the intro.');
  if (r.status !== 'claimed') throw new HttpError(409, 'not_claimed', 'Choose who is helping first.');
  await settle(ctx.db, r.id, ctx.now());
  return json(200, await oneBounty(ctx, me, r.id));
}

async function cancelOne(tx: Db, id: string, slug: string): Promise<boolean> {
  const [r] = await tx.sql<{ user_id: string; reward: number }>`
    update orbit.group_bounties set status = 'cancelled'
     where id = ${id}::uuid and status in ('open', 'claimed') returning user_id, reward`;
  if (!r) return false;
  await tx.sql`
    insert into orbit.reputation_events (user_id, group_slug, delta, kind, ref)
    values (${r.user_id}::uuid, ${slug}, ${r.reward}, 'bounty_refund', ${id}::uuid) on conflict do nothing`;
  return true;
}

async function cancel(ctx: Ctx): Promise<Response> {
  const { def, b, me } = await memberOnly(ctx);
  const r = await bountyIn(ctx.db, def.slug, uuid(b, 'id'));
  if (r.user_id !== me) throw new HttpError(403, 'not_yours', 'Only the one who asked can cancel.');
  if (r.status !== 'open' && r.status !== 'claimed')
    throw new HttpError(409, 'closed', 'This bounty is already closed.');
  await ctx.db.begin((tx) => cancelOne(tx, r.id, def.slug));
  return json(200, await oneBounty(ctx, me, r.id));
}

/**
 * A student leaves a group: what they asked there is cancelled and the stake goes back; where they were the one
 * helping, the bounty opens again for the others.
 */
export async function releaseBounties(tx: Db, slug: string, userId: string): Promise<void> {
  const mine = await tx.sql<{ id: string }>`
    select id from orbit.group_bounties
     where group_slug = ${slug} and user_id = ${userId}::uuid and status in ('open', 'claimed')`;
  for (const m of mine) await cancelOne(tx, m.id, slug);
  await tx.sql`
    update orbit.group_bounties set status = 'open', helper_user_id = null, claimed_at = null
     where group_slug = ${slug} and helper_user_id = ${userId}::uuid and status = 'claimed'`;
  await tx.sql`
    delete from orbit.group_bounty_offers o using orbit.group_bounties b
     where o.bounty_id = b.id and b.group_slug = ${slug} and o.user_id = ${userId}::uuid and b.status = 'open'`;
}

/**
 * An intro a friend just forwarded: when it answers a bounty the asker posted and this friend was chosen for, the
 * bounty settles and the friend is paid. A forward that matches no bounty changes nothing.
 */
export async function settleBountyForAsk(
  db: Db,
  ask: { asker_user_id: string; friend_user_id: string; group_slug: string | null },
  now: Date,
): Promise<boolean> {
  if (!ask.group_slug) return false;
  const [b] = await db.sql<{ id: string }>`
    select id from orbit.group_bounties
     where group_slug = ${ask.group_slug} and user_id = ${ask.asker_user_id}::uuid
       and helper_user_id = ${ask.friend_user_id}::uuid and status = 'claimed'
     order by claimed_at limit 1`;
  return b ? settle(db, b.id, now) : false;
}

export const communityRoutes: Record<string, Route> = {
  '/friends/groups/forum': { method: 'POST', auth: true, run: forum },
  '/friends/groups/forum/posts': { method: 'POST', auth: true, run: thread },
  '/friends/groups/forum/thread': { method: 'POST', auth: true, run: startThread },
  '/friends/groups/forum/post': { method: 'POST', auth: true, run: reply },
  '/friends/groups/forum/vote': { method: 'POST', auth: true, run: vote },
  '/friends/groups/forum/edit': { method: 'POST', auth: true, run: edit },
  '/friends/groups/forum/delete': { method: 'POST', auth: true, run: remove },
  '/friends/groups/forum/report': { method: 'POST', auth: true, run: report },
  '/friends/groups/bounties': { method: 'POST', auth: true, run: bounties },
  '/friends/groups/bounty': { method: 'POST', auth: true, run: newBounty },
  '/friends/groups/bounty/offer': { method: 'POST', auth: true, run: offer },
  '/friends/groups/bounty/pick': { method: 'POST', auth: true, run: pick },
  '/friends/groups/bounty/done': { method: 'POST', auth: true, run: done },
  '/friends/groups/bounty/cancel': { method: 'POST', auth: true, run: cancel },
};
