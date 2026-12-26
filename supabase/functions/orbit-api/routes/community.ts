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
 *   POST /friends/groups/bounty {slug, ask, company?, bio?, reward, neededBy?}  → asks for an intro; reward is 1 to 50
 *                                                                play dollars, neededBy a day in the next 60
 *   POST /friends/groups/bounty/edit {slug, id, bio?, neededBy?, reward?, ask?, company?}  → the asker changes it; the
 *                                                                ask and the company only until someone offers
 *   POST /friends/groups/bounty/claim {slug, id, note?}        → "I can help": opens a private chat with the asker
 *   POST /friends/groups/bounty/withdraw {slug, id}            → the helper steps back
 *   POST /friends/groups/bounty/pass {slug, id, helperUserId, undo?}  → the asker goes another way with one helper
 *   POST /friends/groups/bounty/resolve {slug, id, helped, thanks?}   → found, and who helped: none, one or several
 *   POST /friends/groups/bounty/reopen, /extend, /cancel {slug, id}   → the asker opens it again, keeps it open longer,
 *                                                                or takes it down
 *   POST /friends/groups/bounty/report {slug, id, claimId?, reason?}  → a flag on the bounty (three hide it), or on the
 *                                                                reporter's own chat about it (closes it)
 *   POST /friends/groups/bounty/offer, /pick, /done, /bio      → what a browser from before claims sends: /claim, the
 *                                                                asker's choice of helper, found with them, the bio
 *
 * Any number of members help with one bounty (plan 52), each a claim (orbit.group_bounty_claims) with its own private
 * chat (bountyChats.ts reads and writes it, bountyInbox.ts keeps each side's line). Only the asker reads who offered;
 * those they thank are named to everyone.
 *
 * The intro itself is never made here: the asker finds the helper's people in the group and asks the normal way, and
 * the helper forwards (orbit.friend_intro_asks), so the friend always forwards. That forward counts as help
 * (settleBountyForAsk). A bounty's dollars are play money that say how much it matters: nothing is held, paid or
 * taken from anyone's ELO. Reputation is a ledger (orbit.reputation_events): 1000 plus its sum, and a bounty never
 * writes to it.
 */
import type {
  BountiesMineResponse,
  BountiesResponse,
  Bounty,
  BountyClaimStatus,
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
  BOUNTY_BIO_MAX,
  BOUNTY_CLAIMS_MAX,
  BOUNTY_DAYS,
  BOUNTY_EXTENDS_MAX,
  BOUNTY_MAX,
  BOUNTY_MESSAGES_PER_DAY,
  BOUNTY_MIN,
  BOUNTY_NOTE_MAX,
  bountyOrder,
  CLAIMS_PER_DAY,
  ELO_HELPFUL,
  ELO_START,
  eloLevel,
  FORUM_CHANNEL,
  FORUM_SORTS,
  FORUM_TRACK_IDS,
  FORUM_TRACKS,
  type ForumSort,
  neededByRange,
  POST_MAX,
  POSTS_PER_DAY,
  REOPEN_DONE_DAYS,
  REOPEN_EXPIRED_DAYS,
  REPORTS_TO_HIDE,
  sortThreads,
  validNeededBy,
} from '@orbit/core/text/groupCommunity';
import { normalizeCompany } from '@orbit/core/text/normalize';
import { type SchoolGroupDef, type SchoolGroupSlug, schoolGroup } from '@orbit/core/text/schoolGroups';
import { started } from '../../_shared/behind.ts';
import type { Db } from '../../_shared/db.ts';
import { badRequest, HttpError, json } from '../../_shared/http.ts';
import { validZone } from '../../_shared/zones.ts';
import type { Ctx, Route } from '../api.ts';
import { body, optUuid, optWords, text, UUID, uuid } from './body.ts';
import {
  addMessage,
  type BountyNotice,
  type BountySide,
  blockedBetween,
  chatWhy,
  type InboxMove,
  mailBehind,
  oneAtATime,
  sideNames,
  touchInbox,
} from './bountyInbox.ts';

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
    // help counts once per asker a month: two friends closing bounties for each other all day earn nothing by it
    db.sql<{ n: number }>`
      select count(distinct (asker_user_id, date_trunc('month', coalesce(helped_at, updated_at) at time zone 'UTC')))::int as n
        from orbit.group_bounty_claims where user_id = ${me}::uuid and status = 'helped'`,
  ]);
  const elo = ELO_START + (rep?.n ?? 0);
  return { elo, level: eloLevel(elo), reach: reach?.n ?? 0, helped: helped?.n ?? 0 };
}

/** The members as the community shows them: name, face and reputation, in one read each. */
export async function cards(db: Db, ids: string[]): Promise<Map<string, CommunityMember>> {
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

export const unknownMember = (id: string): CommunityMember => ({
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

export type BountyRow = {
  id: string;
  group_slug: SchoolGroupSlug;
  user_id: string;
  ask: string;
  company: string | null;
  bio: string | null;
  reward: number;
  status: BountyStatus;
  /** YYYY-MM-DD, read as text: a date has no zone to be wrong about */
  needed_by: string | null;
  extended: number;
  hidden_at: Date | string | null;
  done_at: Date | string | null;
  created_at: Date | string;
  expires_at: Date | string;
};

export const BOUNTY_COLUMNS = `b.id, b.group_slug, b.user_id, b.ask, b.company, b.bio, b.reward, b.status,
  to_char(b.needed_by, 'YYYY-MM-DD') as needed_by, b.extended, b.hidden_at, b.done_at, b.created_at, b.expires_at`;

/** Not a bounty of someone the viewer ($1) has a block with, either way. */
const NOT_BLOCKED = `not exists (select 1 from orbit.friendships x where x.status = 'blocked'
  and ((x.a = b.user_id and x.b = $1::uuid) or (x.b = b.user_id and x.a = $1::uuid)))`;

/** The student's own zone: their evening is already tomorrow in UTC, and "today" has to be their day. */
export async function zoneOf(db: Db, me: string): Promise<string | undefined> {
  const [u] = await db.sql<{ timezone: string | null }>`
    select timezone from orbit.users where id = ${me}::uuid`;
  return validZone(u?.timezone);
}

/** Whether a bounty still stored as open has run out. */
const ranOut = (r: Pick<BountyRow, 'status' | 'expires_at'>, now: Date) =>
  (r.status === 'open' || r.status === 'claimed') && new Date(r.expires_at).getTime() < now.getTime();

/**
 * A bounty as it stands now. One that ran out reads as expired from that moment, whether or not its row is closed yet:
 * reading writes nothing. The row closes with the nightly sweep (orbit.expire_group_bounties) or with the next move in
 * its group (tidyBounties), whichever comes first.
 */
export function bountyNow<T extends Pick<BountyRow, 'status' | 'expires_at'>>(r: T, now: Date): T {
  return ranOut(r, now) ? { ...r, status: 'expired' } : r;
}

type ClaimRow = {
  id: string;
  bounty_id: string;
  user_id: string;
  status: BountyClaimStatus;
  note: string;
  picked_at: Date | string | null;
  helped_at: Date | string | null;
  created_at: Date | string;
  last_text: string | null;
  last_at: Date | string | null;
  unread: number | null;
  is_friend: boolean;
};

/**
 * Bounties as one member reads them. Who is helping, their notes and what they last wrote are for the one who asked;
 * everyone else reads how many, their own claim, and once it is done who was thanked.
 *
 * A browser from before claims reads the same rows by their old names: a bounty where the asker chose a helper says
 * `claimed`, and `offers`, `offerCount`, `offered` and `helper` stand for the claims.
 */
export async function bountyViews(db: Db, me: string, rows: BountyRow[], now: Date): Promise<Bounty[]> {
  if (!rows.length) return [];
  const claims = await db.query<ClaimRow>(
    `select c.id, c.bounty_id, c.user_id, c.status, c.note, c.picked_at, c.helped_at, c.created_at,
            i.last_text, i.last_at, i.unread,
            exists (select 1 from orbit.friendships f where f.status = 'active'
                       and ((f.a = c.user_id and f.b = $2::uuid) or (f.b = c.user_id and f.a = $2::uuid))) as is_friend
       from orbit.group_bounty_claims c
       left join orbit.bounty_chats i on i.claim_id = c.id and i.user_id = $2::uuid and i.deleted_at is null
      where c.bounty_id = any($1::uuid[]) order by c.created_at, c.id`,
    [rows.map((r) => r.id), me],
  );
  const mineIds = new Set(rows.filter((r) => r.user_id === me).map((r) => r.id));
  const people = await cards(db, [
    ...rows.map((r) => r.user_id),
    ...claims
      .filter((c) => mineIds.has(c.bounty_id) || c.user_id === me || c.status === 'helped')
      .map((c) => c.user_id),
  ]);
  const member = (id: string) => people.get(id) ?? unknownMember(id);
  const at = (d: Date | string | null) => (d ? new Date(d).getTime() : 0);
  return rows.map((stored): Bounty => {
    const r = bountyNow(stored, now);
    const mine = r.user_id === me;
    const open = r.status === 'open' || r.status === 'claimed';
    // on a bounty that ran out nobody is still helping, closed yet or not
    const own = claims
      .filter((c) => c.bounty_id === r.id)
      .map((c) =>
        r.status === 'expired' && c.status === 'active' ? { ...c, status: 'closed' as const } : c,
      );
    const active = own.filter((c) => c.status === 'active');
    const helped = own.filter((c) => c.status === 'helped').sort((a, b) => at(a.helped_at) - at(b.helped_at));
    // one who forwarded and was not chosen still stands in an older browser's list, or it could not finish with them
    const standing = open ? own.filter((c) => c.status === 'active' || c.status === 'helped') : active;
    const picked = standing.find((c) => c.picked_at);
    const my = own.find((c) => c.user_id === me);
    const helper = open
      ? picked && (mine || picked.user_id === me)
        ? picked
        : undefined
      : r.status === 'done'
        ? (helped.find((c) => c.picked_at) ?? helped[0])
        : undefined;
    return {
      id: r.id,
      ask: r.ask,
      ...(r.company ? { company: r.company } : {}),
      ...(r.bio ? { bio: r.bio } : {}),
      reward: r.reward,
      status: open ? (picked ? 'claimed' : 'open') : r.status,
      author: member(r.user_id),
      mine,
      createdAt: iso(r.created_at),
      expiresAt: iso(r.expires_at),
      // who offered is for the one who asked; everyone else sees how many, and whether they did
      offers: mine ? standing.map((c) => ({ member: member(c.user_id), note: c.note, mine: false })) : [],
      offerCount: standing.length,
      offered: standing.some((c) => c.user_id === me),
      ...(helper ? { helper: member(helper.user_id) } : {}),
      ...(r.needed_by ? { neededBy: r.needed_by } : {}),
      claimCount: active.length,
      ...(my ? { myClaim: { id: my.id, status: my.status } } : {}),
      ...(mine
        ? {
            claims: [...own]
              .sort((a, b) => at(b.last_at ?? b.created_at) - at(a.last_at ?? a.created_at))
              .map((c) => ({
                id: c.id,
                helper: member(c.user_id),
                status: c.status,
                note: c.note,
                createdAt: iso(c.created_at),
                ...(c.last_text ? { lastText: c.last_text } : {}),
                ...(c.last_at ? { lastAt: iso(c.last_at) } : {}),
                unread: c.unread ?? 0,
                isFriend: c.is_friend,
              })),
            canReopen: canReopen(r, now),
            ...(open ? { extendsLeft: Math.max(0, BOUNTY_EXTENDS_MAX - r.extended) } : {}),
            ...(r.hidden_at ? { hidden: true } : {}),
          }
        : {}),
      ...(r.status === 'done' ? { helpers: helped.map((c) => member(c.user_id)) } : {}),
      groupSlug: r.group_slug,
    };
  });
}

/** Whether the asker may still open it again: soon after it was done, or ran out. */
function canReopen(r: BountyRow, now: Date): boolean {
  const since = (d: Date | string | null) => (d ? now.getTime() - new Date(d).getTime() : Infinity);
  if (r.status === 'done') return since(r.done_at) <= REOPEN_DONE_DAYS * DAY_MS;
  return r.status === 'expired' && since(r.expires_at) <= REOPEN_EXPIRED_DAYS * DAY_MS;
}

// what each side's line says when a bounty ends around a claim, and whether the helper has something new to read
const ENDED: Record<
  'resolved' | 'cancelled' | 'expired' | 'left',
  { line: NonNullable<InboxMove['line']>; bump?: BountySide }
> = {
  resolved: {
    line: (n) => ({ helper: `${n.asker} found what they needed`, asker: 'You found it' }),
    bump: 'helper',
  },
  cancelled: {
    line: (n) => ({ helper: `${n.asker} cancelled this bounty`, asker: 'You cancelled this bounty' }),
  },
  expired: { line: () => ({ helper: 'This bounty ran out', asker: 'This bounty ran out' }) },
  left: { line: (n) => ({ helper: `${n.asker} left the group`, asker: 'You left the group' }) },
};

/** Closes every claim still active on a bounty that ended. */
async function endClaims(tx: Db, bountyId: string, reason: keyof typeof ENDED, now: Date): Promise<void> {
  const ended = await tx.sql<{ id: string }>`
    update orbit.group_bounty_claims set status = 'closed', closed_reason = ${reason}, ended_at = ${now}::timestamptz
     where bounty_id = ${bountyId}::uuid and status = 'active' returning id`;
  for (const c of ended) await touchInbox(tx, c.id, { now, ...ENDED[reason] });
  await tellTheRest(tx, bountyId, now);
}

/** The lines of every chat of a bounty that opened or ended say where it stands; their words and unread stay. */
async function tellTheRest(tx: Db, bountyId: string, now: Date): Promise<void> {
  const behind = await tx.sql<{ claim_id: string }>`
    select distinct i.claim_id from orbit.bounty_chats i join orbit.group_bounties b on b.id = i.bounty_id
     where b.id = ${bountyId}::uuid and i.deleted_at is null and i.bounty_state <> b.status`;
  for (const c of behind) await touchInbox(tx, c.claim_id, { now });
}

/**
 * Brings the bounties of these groups (or the one named) up to date before one is moved: the ones that ran out expire,
 * and rows the server before claims wrote while both ran are carried over. Only a move calls it. A read writes nothing
 * (bountyNow says what ran out), and the nightly sweep closes what no move reached. It kept a helper on the
 * bounty (`claimed`, helper_user_id) and offers in their own table: each becomes a claim, and `claimed` reads as open
 * with that claim chosen. A claim that exists is never made again, so one withdrawn stays withdrawn.
 * The carrying over (syncLegacy) goes one release after claims.
 */
export async function tidyBounties(db: Db, slugs: readonly string[], now: Date, id?: string): Promise<void> {
  if (!slugs.length) return;
  await db.sql`
    update orbit.group_bounties set status = 'expired', closed_at = expires_at
     where group_slug = any(${[...slugs]}::text[]) and (${id ?? null}::uuid is null or id = ${id ?? null}::uuid)
       and status in ('open', 'claimed') and expires_at < ${now}::timestamptz`;
  const stale = await db.sql<{ id: string }>`
    select b.id from orbit.group_bounties b
     where b.group_slug = any(${[...slugs]}::text[]) and (${id ?? null}::uuid is null or b.id = ${id ?? null}::uuid)
       and (b.status = 'claimed'
            or (b.status <> 'open' and exists (
                  select 1 from orbit.group_bounty_claims c where c.bounty_id = b.id and c.status = 'active'))
            or exists (select 1 from orbit.group_bounty_offers o
                        where o.bounty_id = b.id and o.user_id <> b.user_id and not exists (
                          select 1 from orbit.group_bounty_claims c where c.bounty_id = b.id and c.user_id = o.user_id))
            or (b.helper_user_id <> b.user_id and not exists (
                  select 1 from orbit.group_bounty_claims c where c.bounty_id = b.id and c.user_id = b.helper_user_id)))`;
  for (const b of stale) await db.begin((tx) => syncLegacy(tx, b.id, now));
}

async function syncLegacy(tx: Db, id: string, now: Date): Promise<void> {
  const [b] = await tx.sql<{ status: BountyStatus; helper_user_id: string | null }>`
    select status, helper_user_id from orbit.group_bounties where id = ${id}::uuid for update`;
  if (!b) return;
  const made = await tx.sql<{ id: string; user_id: string; note: string; created_at: Date }>`
    insert into orbit.group_bounty_claims (bounty_id, group_slug, asker_user_id, user_id, note, created_at)
    select b.id, b.group_slug, b.user_id, h.user_id, h.note, h.at
      from orbit.group_bounties b
      join lateral (
        select o.user_id, o.note, o.created_at as at from orbit.group_bounty_offers o where o.bounty_id = b.id
        union all
        select b.helper_user_id, '', coalesce(b.claimed_at, b.created_at)
         where b.helper_user_id is not null and not exists (
           select 1 from orbit.group_bounty_offers o where o.bounty_id = b.id and o.user_id = b.helper_user_id)) h on true
     where b.id = ${id}::uuid and h.user_id <> b.user_id
    on conflict (bounty_id, user_id) do nothing returning id, user_id, note, created_at`;
  for (const c of made) {
    if (c.note)
      await addMessage(tx, c.id, {
        userId: c.user_id,
        kind: 'note',
        body: c.note,
        now: new Date(c.created_at),
      });
    // carried over, not news: nobody is told
    await touchInbox(tx, c.id, {
      now: new Date(c.created_at),
      ...(c.note ? { from: 'helper', line: () => ({ asker: c.note, helper: c.note }) } : {}),
    });
  }
  if (b.helper_user_id && (b.status === 'claimed' || b.status === 'done'))
    await tx.sql`
      update orbit.group_bounty_claims c
         set picked_at = coalesce(c.picked_at, b.claimed_at, ${now}::timestamptz),
             status = case when b.status = 'done' then 'helped' else c.status end,
             helped_at = case when b.status = 'done' then coalesce(b.done_at, ${now}::timestamptz) end
        from orbit.group_bounties b
       where b.id = ${id}::uuid and c.bounty_id = b.id and c.user_id = b.helper_user_id and c.status = 'active'`;
  if (b.status === 'claimed')
    await tx.sql`
      update orbit.group_bounties set status = 'open', helper_user_id = null, claimed_at = null where id = ${id}::uuid`;
  else if (b.status !== 'open') await endClaims(tx, id, b.status === 'done' ? 'resolved' : b.status, now);
}

/** The bio in a request, or null for none. */
function bioOf(b: Record<string, unknown>): string | null {
  if (b.bio === undefined || b.bio === null) return null;
  if (typeof b.bio !== 'string') throw badRequest('bio must be text');
  const bio = b.bio.trim();
  if (bio.length > BOUNTY_BIO_MAX) throw badRequest(`bio is at most ${BOUNTY_BIO_MAX} characters`);
  return bio || null;
}

const companyOf = (b: Record<string, unknown>): string | null =>
  typeof b.company === 'string' && b.company.trim() ? b.company.trim().slice(0, 80) : null;

function rewardOf(b: Record<string, unknown>): number {
  const reward = Number(b.reward);
  if (!Number.isInteger(reward) || reward < BOUNTY_MIN || reward > BOUNTY_MAX)
    throw badRequest(`reward is a whole number from ${BOUNTY_MIN} to ${BOUNTY_MAX}`);
  return reward;
}

/** The day it is needed by, or null for none. `kept` is the day it already has, which may have passed since. */
async function neededByOf(
  ctx: Ctx,
  me: string,
  b: Record<string, unknown>,
  kept: string | null = null,
): Promise<string | null> {
  if (b.neededBy === undefined || b.neededBy === null) return null;
  if (b.neededBy === kept) return kept;
  const now = ctx.now();
  const tz = await zoneOf(ctx.db, me);
  if (validNeededBy(b.neededBy, now, tz)) return b.neededBy;
  const { min, max } = neededByRange(now, tz);
  throw badRequest(`Pick a day from ${min} to ${max}.`);
}

const notOpen = (status = 409) => new HttpError(status, 'not_open', 'This bounty is no longer open.');

/** The asker alone: 403 for anyone else. */
function askerOnly(r: BountyRow, me: string, may: string): void {
  if (r.user_id !== me) throw new HttpError(403, 'not_yours', `Only the one who asked can ${may}.`);
}

/** Room for one more open bounty. */
async function underOpenLimit(tx: Db, me: string, now: Date): Promise<void> {
  const [open] = await tx.sql<{ n: number }>`
    select count(*)::int as n from orbit.group_bounties
     where user_id = ${me}::uuid and status in ('open', 'claimed') and expires_at >= ${now}::timestamptz`;
  if ((open?.n ?? 0) >= BOUNTIES_OPEN_MAX)
    throw new HttpError(
      409,
      'too_many',
      `You have ${BOUNTIES_OPEN_MAX} bounties open. Finish or cancel one first.`,
    );
}

async function oneBounty(ctx: Ctx, me: string, id: string): Promise<BountyResponse> {
  const rows = await ctx.db.query<BountyRow>(
    `select ${BOUNTY_COLUMNS} from orbit.group_bounties b where b.id = $1`,
    [id],
  );
  const [[bounty], standing] = await Promise.all([
    bountyViews(ctx.db, me, rows, ctx.now()),
    standingOf(ctx.db, me),
  ]);
  return { bounty: bounty!, standing };
}

/** What a move on a bounty gets: the bounty as it stands, its row held until the move is done. */
type Move = {
  r: BountyRow;
  b: Record<string, unknown>;
  me: string;
  now: Date;
  /** the emails the move calls for, sent once it is stored */
  mail: BountyNotice[];
};

/**
 * A move on one bounty, by a member of its group: the bounty is brought up to date, held, moved in one transaction,
 * and read again for the answer. The emails the move calls for go out behind it.
 */
function move(run: (tx: Db, m: Move, ctx: Ctx) => Promise<void>): Route['run'] {
  return async (ctx) => {
    const { def, b, me } = await memberOnly(ctx);
    const id = uuid(b, 'id');
    const now = ctx.now();
    await tidyBounties(ctx.db, [def.slug], now, id);
    const mail: BountyNotice[] = [];
    await ctx.db.begin(async (tx) => {
      const [r] = await tx.query<BountyRow>(
        `select ${BOUNTY_COLUMNS} from orbit.group_bounties b where b.id = $1 for update`,
        [id],
      );
      if (!r || r.group_slug !== def.slug)
        throw new HttpError(404, 'not_found', 'that bounty is not in this group');
      await run(tx, { r, b, me, now, mail }, ctx);
    });
    await mailBehind(ctx, mail);
    return json(200, await oneBounty(ctx, me, id));
  };
}

async function bounties(ctx: Ctx): Promise<Response> {
  const { def, me } = await memberOnly(ctx);
  const now = ctx.now();
  const since = new Date(now.getTime() - 30 * DAY_MS);
  const [rows, tz] = await Promise.all([
    // one that ran out is not listed, closed yet or not
    ctx.db.query<BountyRow>(
      `select ${BOUNTY_COLUMNS} from orbit.group_bounties b
        where b.group_slug = $2
          and ((b.status in ('open', 'claimed') and b.expires_at >= $4) or (b.status = 'done' and b.done_at > $3))
          and (b.hidden_at is null or b.user_id = $1::uuid) and ${NOT_BLOCKED}
        order by (b.status in ('open', 'claimed')) desc, b.created_at desc limit 100`,
      [me, def.slug, since, now],
    ),
    zoneOf(ctx.db, me),
  ]);
  const [views, standing] = await Promise.all([bountyViews(ctx.db, me, rows, now), standingOf(ctx.db, me)]);
  const out: BountiesResponse = {
    slug: def.slug,
    bounties: views.sort((a, b) => bountyOrder(a, b, now, tz)),
    standing,
  };
  return json(200, out);
}

/** The student's bounties across the groups they are in: what they asked for, and what they are helping with. */
export async function myBounties(ctx: Ctx): Promise<Response> {
  const me = ctx.userId!;
  const now = ctx.now();
  const slugs = (
    await ctx.db.sql<{ group_slug: string }>`
      select group_slug from orbit.group_members where user_id = ${me}::uuid and status = 'member'`
  ).map((g) => g.group_slug);
  const [rows, tz] = await Promise.all([
    // one they stepped back from is not one they are helping with; one the asker passed on stays, with its last word
    ctx.db.query<BountyRow>(
      `select ${BOUNTY_COLUMNS} from orbit.group_bounties b
        where b.group_slug = any($2::text[])
          and ((b.status in ('open', 'claimed') and b.expires_at > $3)
               or coalesce(b.closed_at, b.done_at, b.updated_at) > $3)
          and (b.user_id = $1::uuid or (${NOT_BLOCKED} and exists (
                select 1 from orbit.group_bounty_claims c
                 where c.bounty_id = b.id and c.user_id = $1::uuid and c.status <> 'withdrawn')))
        order by (b.status in ('open', 'claimed')) desc, b.created_at desc limit 200`,
      [me, slugs, new Date(now.getTime() - 30 * DAY_MS)],
    ),
    zoneOf(ctx.db, me),
  ]);
  const [views, standing] = await Promise.all([bountyViews(ctx.db, me, rows, now), standingOf(ctx.db, me)]);
  views.sort((a, b) => bountyOrder(a, b, now, tz));
  const out: BountiesMineResponse = {
    asked: views.filter((v) => v.mine),
    helping: views.filter((v) => !v.mine),
    standing,
  };
  return json(200, out);
}

async function newBounty(ctx: Ctx): Promise<Response> {
  const { def, b, me } = await memberOnly(ctx);
  const ask = text(b, 'ask', ASK_MAX);
  const company = companyOf(b);
  const bio = bioOf(b);
  const reward = rewardOf(b);
  const neededBy = await neededByOf(ctx, me, b);
  const now = ctx.now();
  const id = await ctx.db.begin(async (tx) => {
    await underOpenLimit(tx, me, now);
    const [r] = await tx.sql<{ id: string }>`
      insert into orbit.group_bounties (group_slug, user_id, ask, company, bio, reward, needed_by, expires_at, created_at)
      values (${def.slug}, ${me}::uuid, ${ask}, ${company}, ${bio}, ${reward}, ${neededBy}::text::date,
              ${new Date(now.getTime() + BOUNTY_DAYS * DAY_MS)}::timestamptz, ${now}::timestamptz)
      returning id`;
    return r!.id;
  });
  return json(200, await oneBounty(ctx, me, id));
}

const setBio = move(async (tx, { r, b, me }) => {
  askerOnly(r, me, 'change the bio');
  const bio = bioOf(b);
  if (r.status !== 'open') throw notOpen();
  await tx.sql`update orbit.group_bounties set bio = ${bio} where id = ${r.id}::uuid`;
});

/** Only what was sent changes; the ask and the company are locked once anyone offered on that wording. */
const editBounty = move(async (tx, { r, b, me }, ctx) => {
  askerOnly(r, me, 'change it');
  const next = {
    bio: b.bio === undefined ? r.bio : bioOf(b),
    reward: b.reward === undefined ? r.reward : rewardOf(b),
    neededBy:
      b.neededBy === undefined ? r.needed_by : await neededByOf({ ...ctx, db: tx }, me, b, r.needed_by),
    ask: b.ask === undefined ? r.ask : text(b, 'ask', ASK_MAX),
    company: b.company === undefined ? r.company : companyOf(b),
  };
  if (r.status !== 'open') throw notOpen();
  if (next.ask !== r.ask || next.company !== r.company) {
    const [any] = await tx.sql`
      select 1 from orbit.group_bounty_claims where bounty_id = ${r.id}::uuid limit 1`;
    if (any) throw new HttpError(409, 'has_claims', 'People already offered on this wording.');
  }
  await tx.sql`
    update orbit.group_bounties set bio = ${next.bio}, reward = ${next.reward}, needed_by = ${next.neededBy}::text::date,
           ask = ${next.ask}, company = ${next.company}
     where id = ${r.id}::uuid`;
});

type Claim = {
  id: string;
  user_id: string;
  status: BountyClaimStatus;
  closed_reason: string | null;
  note: string;
};

/** Room for `more` messages in the member's day, in all their chats together. Call it under oneAtATime. */
export async function underMessageLimit(tx: Db, me: string, now: Date, more = 1): Promise<void> {
  const [n] = await tx.sql<{ n: number }>`
    select count(*)::int as n from orbit.group_bounty_messages
     where user_id = ${me}::uuid and created_at > ${new Date(now.getTime() - DAY_MS)}::timestamptz`;
  if ((n?.n ?? 0) + more > BOUNTY_MESSAGES_PER_DAY)
    throw new HttpError(
      429,
      'rate_limited',
      `At most ${BOUNTY_MESSAGES_PER_DAY} messages a day. Come back tomorrow.`,
    );
}

/** A member's claim on a bounty, held until the move is done. */
async function claimOf(tx: Db, bountyId: string, userId: string): Promise<Claim | undefined> {
  const [c] = await tx.sql<Claim>`
    select id, user_id, status, closed_reason, note from orbit.group_bounty_claims
     where bounty_id = ${bountyId}::uuid and user_id = ${userId}::uuid for update`;
  return c;
}

/** Room for one more helper. */
async function underClaimLimit(tx: Db, bountyId: string): Promise<void> {
  const [n] = await tx.sql<{ n: number }>`
    select count(*)::int as n from orbit.group_bounty_claims
     where bounty_id = ${bountyId}::uuid and status = 'active'`;
  if ((n?.n ?? 0) >= BOUNTY_CLAIMS_MAX) throw new HttpError(409, 'full', 'Eight people are already helping.');
}

/** Room for one more offer today; coming back to a bounty counts like a new one. Call it under oneAtATime. */
async function underDayOfClaims(tx: Db, me: string, now: Date): Promise<void> {
  const since = new Date(now.getTime() - DAY_MS);
  const [n] = await tx.sql<{ n: number }>`
    select ((select count(*) from orbit.group_bounty_claims
              where user_id = ${me}::uuid and created_at > ${since}::timestamptz)
          + (select count(*) from orbit.audit_log
              where user_id = ${me}::uuid and action = 'bounty.claim_again'
                and created_at > ${since}::timestamptz))::int as n`;
  if ((n?.n ?? 0) >= CLAIMS_PER_DAY)
    throw new HttpError(429, 'rate_limited', `At most ${CLAIMS_PER_DAY} offers a day. Come back tomorrow.`);
}

/**
 * "I can help": the member's claim, and a private chat with the one who asked, which their note opens. Someone who
 * stepped back comes back to the same chat, which tells the asker only when they have something new to say; pressed
 * again with other words, the new words are one more message.
 */
const claim = move(async (tx, { r, b, me, now, mail }) => {
  if (r.user_id === me) throw new HttpError(409, 'own_bounty', 'You asked for this one.');
  const blocked = await blockedBetween(tx, me, r.user_id);
  if (blocked) throw notOpen(403);
  if (r.status !== 'open') throw notOpen();
  const note = (typeof b.note === 'string' && optWords(b.note, 'note', BOUNTY_NOTE_MAX, true)) || '';
  await oneAtATime(tx, me);
  const had = await claimOf(tx, r.id, me);
  if (had?.status === 'passed') throw new HttpError(409, 'passed', 'They went another way on this one.');
  const live = had?.status === 'active' || had?.status === 'helped';
  // a chat closed by a report or a block stays closed, and a bounty hidden by reports takes nobody new
  const why = had && (await chatWhy(tx, had.id, now));
  if ((r.hidden_at && !live) || why === 'reported' || why === 'blocked') throw notOpen();
  if (live && (!note || note === had.note)) return;
  let id = had?.id;
  if (!live) {
    await underClaimLimit(tx, r.id);
    await underDayOfClaims(tx, me, now);
  }
  if (!id) {
    const [made] = await tx.sql<{ id: string }>`
      insert into orbit.group_bounty_claims (bounty_id, group_slug, asker_user_id, user_id, note, created_at)
      values (${r.id}::uuid, ${r.group_slug}, ${r.user_id}::uuid, ${me}::uuid, ${note}, ${now}::timestamptz)
      returning id`;
    id = made!.id;
  } else {
    if (!live)
      await tx.sql`
        insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details, created_at)
        values (${me}::uuid, 'user', 'bounty.claim_again', 'group_bounty_claims', ${id}, '{}'::jsonb,
                ${now}::timestamptz)`;
    await tx.sql`
      update orbit.group_bounty_claims
         set status = case when status = 'helped' then 'helped' else 'active' end, closed_reason = null, ended_at = null,
             note = case when ${note} = '' then note else ${note} end
       where id = ${id}::uuid`;
  }
  // the note is a message once: back with the same words, they are already in the chat
  const words = note && note !== had?.note ? note : '';
  if (words) {
    await underMessageLimit(tx, me, now);
    await addMessage(tx, id, { userId: me, kind: 'note', body: words, now });
  }
  await touchInbox(tx, id, {
    now,
    ...(words || !had ? { bump: 'asker' } : {}),
    ...(words
      ? { from: 'helper', line: () => ({ asker: words, helper: words }) }
      : { line: (n) => ({ asker: `${n.helper} offered to help`, helper: 'You offered to help' }) }),
  });
  if (words || !had) mail.push({ claimId: id, to: 'asker', what: live ? 'message' : 'claim' });
});

/** The helper steps back. Pressed again, or on a claim that ended another way, nothing changes. */
const withdraw = move(async (tx, { r, me, now }) => {
  const c = await claimOf(tx, r.id, me);
  if (!c) throw new HttpError(409, 'no_offer', 'You have not offered to help with this one.');
  if (c.status !== 'active') return;
  await tx.sql`
    update orbit.group_bounty_claims set status = 'withdrawn', ended_at = ${now}::timestamptz, picked_at = null
     where id = ${c.id}::uuid`;
  await touchInbox(tx, c.id, {
    now,
    bump: 'asker',
    line: (n) => ({ asker: `${n.helper} stepped back`, helper: 'You stepped back' }),
  });
});

const noOffer = () => new HttpError(409, 'no_offer', 'They have not offered to help.');

/** The asker goes another way with one helper, or with `undo` brings them back. */
const pass = move(async (tx, { r, b, me, now }) => {
  askerOnly(r, me, 'choose');
  const c = await claimOf(tx, r.id, uuid(b, 'helperUserId'));
  if (!c) throw noOffer();
  if (b.undo === true) {
    if (c.status === 'active') return;
    if (c.status !== 'passed') throw noOffer();
    if (r.status !== 'open') throw notOpen();
    if (!(await canStandAgain(tx, r, c.user_id))) throw noOffer();
    await underClaimLimit(tx, r.id);
    await tx.sql`
      update orbit.group_bounty_claims set status = 'active', ended_at = null where id = ${c.id}::uuid`;
    return touchInbox(tx, c.id, {
      now,
      bump: 'helper',
      line: (n) => ({ helper: `${n.asker} asked you back`, asker: `You asked ${n.helper} back` }),
    });
  }
  if (c.status === 'passed') return;
  if (c.status !== 'active') throw noOffer();
  await tx.sql`
    update orbit.group_bounty_claims set status = 'passed', ended_at = ${now}::timestamptz, picked_at = null
     where id = ${c.id}::uuid`;
  await touchInbox(tx, c.id, {
    now,
    bump: 'helper',
    line: (n) => ({ helper: `${n.asker} went another way`, asker: 'You went another way' }),
  });
});

/** Whether a helper may stand on the bounty again: still in the group, and no block or report, now or in the chat. */
async function canStandAgain(tx: Db, r: BountyRow, helper: string): Promise<boolean> {
  const [v] = await tx.sql<{ ok: boolean }>`
    select exists (select 1 from orbit.group_members g
                    where g.group_slug = ${r.group_slug} and g.user_id = ${helper}::uuid and g.status = 'member')
       and not exists (select 1 from orbit.group_bounty_claims c
                        where c.bounty_id = ${r.id}::uuid and c.user_id = ${helper}::uuid
                          and (c.closed_reason in ('blocked', 'reported')
                               or exists (select 1 from orbit.group_bounty_reports p where p.claim_id = c.id))) as ok`;
  return !!v?.ok && !(await blockedBetween(tx, r.user_id, helper));
}

/** An older browser's "Choose": the bounty reads as `claimed` to it, and Done settles with the one chosen. */
const pick = move(async (tx, { r, b, me, now }) => {
  askerOnly(r, me, 'choose');
  if (r.status !== 'open') throw notOpen();
  const c = await claimOf(tx, r.id, uuid(b, 'helperUserId'));
  if (!c || (c.status !== 'active' && c.status !== 'helped') || !(await canStandAgain(tx, r, c.user_id)))
    throw noOffer();
  await tx.sql`
    update orbit.group_bounty_claims set picked_at = case when id = ${c.id}::uuid then ${now}::timestamptz end
     where bounty_id = ${r.id}::uuid and (picked_at is not null or id = ${c.id}::uuid)`;
});

/**
 * The asker found it: the bounty is done, those who helped are thanked, and the rest hear it is over. Someone whose chat
 * is closed (a block, a report, one of the two gone from the group) keeps the credit and hears nothing.
 */
async function settle(
  tx: Db,
  r: BountyRow,
  helped: readonly string[],
  now: Date,
  thanks = '',
): Promise<BountyNotice[]> {
  const open = new Set<string>();
  for (const id of helped) if (!(await chatWhy(tx, id, now))) open.add(id);
  if (thanks && open.size) await underMessageLimit(tx, r.user_id, now, open.size);
  await tx.sql`
    update orbit.group_bounties set status = 'done', done_at = ${now}::timestamptz, closed_at = ${now}::timestamptz
     where id = ${r.id}::uuid`;
  for (const id of helped) {
    await tx.sql`
      update orbit.group_bounty_claims set status = 'helped', helped_at = coalesce(helped_at, ${now}::timestamptz),
             ended_at = ${now}::timestamptz
       where id = ${id}::uuid`;
    if (!open.has(id)) continue;
    if (thanks) await addMessage(tx, id, { userId: r.user_id, kind: 'thanks', body: thanks, now });
    await touchInbox(tx, id, {
      now,
      bump: 'helper',
      line: (n) => ({ helper: `${n.asker} found it and thanked you`, asker: 'You found it' }),
    });
  }
  await endClaims(tx, r.id, 'resolved', now);
  return [...open].map((claimId) => ({ claimId, to: 'helper', what: 'thanked' }));
}

const resolve = move(async (tx, { r, b, me, now, mail }) => {
  askerOnly(r, me, 'say it is found');
  if (!Array.isArray(b.helped) || b.helped.some((x) => typeof x !== 'string' || !UUID.test(x)))
    throw badRequest('helped is a list of ids');
  const thanks =
    typeof b.thanks === 'string' && b.thanks.trim() ? text(b, 'thanks', BOUNTY_NOTE_MAX) : undefined;
  if (r.status === 'done') return;
  if (r.status !== 'open') throw notOpen();
  await oneAtATime(tx, me);
  const ids: string[] = [];
  for (const user of new Set((b.helped as string[]).map((x) => x.toLowerCase()))) {
    const c = await claimOf(tx, r.id, user);
    if (!c || (c.status !== 'active' && c.status !== 'helped')) throw noOffer();
    ids.push(c.id);
  }
  mail.push(...(await settle(tx, r, ids, now, thanks)));
});

/** An older browser's Done: found, with the one who was chosen. */
const done = move(async (tx, { r, me, now, mail }) => {
  askerOnly(r, me, 'confirm the intro');
  const picked =
    r.status === 'open'
      ? await tx.sql<{ id: string }>`
          select id from orbit.group_bounty_claims
           where bounty_id = ${r.id}::uuid and picked_at is not null and status in ('active', 'helped') for update`
      : [];
  if (!picked.length) throw new HttpError(409, 'not_claimed', 'Choose who is helping first.');
  const helped = picked.map((c) => c.id);
  mail.push(...(await settle(tx, r, helped, now)));
});

/** Soon after it was done, or ran out: open again for BOUNTY_DAYS, with the people who were helping. */
const reopen = move(async (tx, { r, me, now }) => {
  askerOnly(r, me, 'open it again');
  if (r.status === 'open') return;
  if (!canReopen(r, now))
    throw new HttpError(409, 'too_late', 'It is too late to open this one again. Ask again instead.');
  await underOpenLimit(tx, me, now);
  await tx.sql`
    update orbit.group_bounties set status = 'open', done_at = null, closed_at = null, helper_user_id = null,
           claimed_at = null, expires_at = ${new Date(now.getTime() + BOUNTY_DAYS * DAY_MS)}::timestamptz
     where id = ${r.id}::uuid`;
  const were = await tx.sql<{ id: string; user_id: string }>`
    select id, user_id from orbit.group_bounty_claims
     where bounty_id = ${r.id}::uuid
       and (status = 'helped' or (status = 'closed' and closed_reason in ('resolved', 'expired')))
     order by created_at for update`;
  for (const c of were) {
    if (!(await canStandAgain(tx, r, c.user_id))) continue;
    await tx.sql`
      update orbit.group_bounty_claims set status = 'active', closed_reason = null, helped_at = null, ended_at = null,
             picked_at = null
       where id = ${c.id}::uuid`;
    await touchInbox(tx, c.id, {
      now,
      line: (n) => ({ helper: `${n.asker} opened this again`, asker: 'You opened this again' }),
    });
  }
  await tellTheRest(tx, r.id, now);
});

/** The asker keeps it open for another BOUNTY_DAYS from now. */
const extend = move(async (tx, { r, me, now }) => {
  askerOnly(r, me, 'keep it open');
  if (r.status !== 'open') throw notOpen();
  if (r.extended >= BOUNTY_EXTENDS_MAX)
    throw new HttpError(409, 'no_more', 'You already kept this one open twice.');
  await tx.sql`
    update orbit.group_bounties set extended = extended + 1,
           expires_at = ${new Date(now.getTime() + BOUNTY_DAYS * DAY_MS)}::timestamptz
     where id = ${r.id}::uuid`;
});

const cancel = move(async (tx, { r, me, now }) => {
  askerOnly(r, me, 'cancel');
  if (r.status !== 'open') throw new HttpError(409, 'closed', 'This bounty is already closed.');
  await tx.sql`
    update orbit.group_bounties set status = 'cancelled', closed_at = ${now}::timestamptz where id = ${r.id}::uuid`;
  await endClaims(tx, r.id, 'cancelled', now);
});

/**
 * A member flags a bounty, and enough flags hide it from everyone but its asker; or one of a chat's two people flags
 * the chat, which closes it for both and goes to the owner (audit_log `bounty.report`). Once each.
 */
const reportBounty = move(async (tx, { r, b, me, now }) => {
  const claimId = optUuid(b, 'claimId');
  const reason = optWords(b.reason, 'reason', 200) ?? null;
  if (!claimId) {
    if (r.user_id === me) throw new HttpError(409, 'own_bounty', 'You cannot report your own bounty.');
    await tx.sql`
      insert into orbit.group_bounty_reports (bounty_id, user_id, reason)
      values (${r.id}::uuid, ${me}::uuid, ${reason}) on conflict do nothing`;
    await tx.sql`
      update orbit.group_bounties set hidden_at = ${now}::timestamptz
       where id = ${r.id}::uuid and hidden_at is null
         and (select count(*) from orbit.group_bounty_reports p
               where p.bounty_id = ${r.id}::uuid and p.claim_id is null) >= ${REPORTS_TO_HIDE}`;
    return;
  }
  const [c] = await tx.sql<{ user_id: string; asker_user_id: string }>`
    select user_id, asker_user_id from orbit.group_bounty_claims
     where id = ${claimId}::uuid and bounty_id = ${r.id}::uuid
       and (user_id = ${me}::uuid or asker_user_id = ${me}::uuid) for update`;
  if (!c) throw new HttpError(404, 'not_found', 'no such chat');
  const [first] = await tx.sql`
    insert into orbit.group_bounty_reports (bounty_id, claim_id, user_id, reason)
    values (${r.id}::uuid, ${claimId}::uuid, ${me}::uuid, ${reason}) on conflict do nothing returning 1`;
  if (!first) return;
  // help already given keeps its credit, with the reason its chat closed beside it
  await tx.sql`
    update orbit.group_bounty_claims set status = case when status = 'helped' then 'helped' else 'closed' end,
           closed_reason = 'reported', ended_at = ${now}::timestamptz, picked_at = null
     where id = ${claimId}::uuid`;
  await touchInbox(tx, claimId, {
    now,
    line: () => ({ asker: 'This chat is closed', helper: 'This chat is closed' }),
  });
  await tx.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${me}::uuid, 'user', 'bounty.report', 'group_bounty_claims', ${claimId},
            ${{ bountyId: r.id, reportedUserId: c.user_id === me ? c.asker_user_id : c.user_id, reason }}::jsonb)`;
});

/**
 * A student leaves a group: what they asked there is cancelled, and they step back from what they were helping with.
 * Call it wherever a membership stops being one.
 */
export async function releaseBounties(tx: Db, slug: string, userId: string, now: Date): Promise<void> {
  await tidyBounties(tx, [slug], now);
  const asked = await tx.sql<{ id: string }>`
    update orbit.group_bounties set status = 'cancelled', closed_at = ${now}::timestamptz
     where group_slug = ${slug} and user_id = ${userId}::uuid and status = 'open' returning id`;
  for (const b of asked) await endClaims(tx, b.id, 'left', now);
  const helping = await tx.sql<{ id: string }>`
    update orbit.group_bounty_claims set status = 'withdrawn', ended_at = ${now}::timestamptz, picked_at = null
     where group_slug = ${slug} and user_id = ${userId}::uuid and status = 'active' returning id`;
  for (const c of helping)
    await touchInbox(tx, c.id, {
      now,
      line: (n) => ({ asker: `${n.helper} left the group`, helper: 'You left the group' }),
    });
}

/** Two students with a block between them: every chat still open between them closes. Help given keeps its credit. */
export async function closeClaimsBetween(tx: Db, a: string, b: string, now: Date): Promise<void> {
  const closed = await tx.sql<{ id: string }>`
    update orbit.group_bounty_claims set status = case when status = 'helped' then 'helped' else 'closed' end,
           closed_reason = 'blocked', ended_at = ${now}::timestamptz, picked_at = null
     where (status = 'active' or (status = 'helped' and closed_reason is null)) and ((user_id = ${a}::uuid and asker_user_id = ${b}::uuid)
                               or (user_id = ${b}::uuid and asker_user_id = ${a}::uuid)) returning id`;
  for (const c of closed)
    await touchInbox(tx, c.id, {
      now,
      line: () => ({ asker: 'This chat is closed', helper: 'This chat is closed' }),
    });
}

type AskParties = { id: string; asker_user_id: string; friend_user_id: string; group_slug: string | null };

/**
 * An intro asked between two students who are in a bounty chat: a line there that leads to the ask. The chat where
 * the one asking is the one who posted comes first, then the newest. An ask through a group belongs to a chat in it.
 */
export async function noteIntroAsk(db: Db, ask: AskParties, target: string, now: Date): Promise<void> {
  await db.begin(async (tx) => {
    const [c] = await tx.sql<{ id: string; asker_user_id: string }>`
      select c.id, c.asker_user_id from orbit.group_bounty_claims c
        join orbit.group_bounties b on b.id = c.bounty_id and b.status = 'open'
                                   and b.expires_at >= ${now}::timestamptz
       where c.status in ('active', 'helped')
         and (${ask.group_slug}::text is null or c.group_slug = ${ask.group_slug}::text)
         and ((c.asker_user_id = ${ask.asker_user_id}::uuid and c.user_id = ${ask.friend_user_id}::uuid)
           or (c.asker_user_id = ${ask.friend_user_id}::uuid and c.user_id = ${ask.asker_user_id}::uuid))
       order by (c.asker_user_id = ${ask.asker_user_id}::uuid) desc, (c.picked_at is not null) desc,
                coalesce(c.last_message_at, c.created_at) desc
       limit 1 for update of c`;
    if (!c || (await chatWhy(tx, c.id, now))) return;
    const from: BountySide = c.asker_user_id === ask.asker_user_id ? 'asker' : 'helper';
    const names = await sideNames(tx, c.id);
    const said = `${names[from]} asked for an intro to ${target}`;
    await addMessage(tx, c.id, { userId: null, kind: 'system', body: said, askId: ask.id, now });
    await touchInbox(tx, c.id, {
      now,
      bump: from === 'asker' ? 'helper' : 'asker',
      line: () => ({ asker: said, helper: said }),
    });
  });
}

/**
 * An intro a friend just forwarded, when they are helping with a bounty of the one who asked: they helped, and the
 * chat says so. The chat the ask was noted in is the one, else theirs in the ask's group. Only a friend who was
 * chosen (an older browser's Choose) closes the bounty with it; otherwise the asker says when they found it.
 */
export async function settleBountyForAsk(db: Db, ask: AskParties, now: Date): Promise<boolean> {
  const [found] = await db.sql<{ claim_id: string; bounty_id: string; group_slug: string }>`
    select c.id as claim_id, c.bounty_id, c.group_slug from orbit.group_bounty_claims c
      join orbit.group_bounties b on b.id = c.bounty_id
     where c.asker_user_id = ${ask.asker_user_id}::uuid and c.user_id = ${ask.friend_user_id}::uuid
       and c.status = 'active' and b.status in ('open', 'claimed')
       and (c.group_slug = ${ask.group_slug}::text or exists (
             select 1 from orbit.group_bounty_messages m where m.claim_id = c.id and m.ask_id = ${ask.id}::uuid))
     order by exists (select 1 from orbit.group_bounty_messages m where m.claim_id = c.id and m.ask_id = ${ask.id}::uuid)
              desc, (c.picked_at is not null) desc, c.picked_at, c.created_at
     limit 1`;
  if (!found) return false;
  await tidyBounties(db, [found.group_slug], now, found.bounty_id);
  return db.begin(async (tx) => {
    const [r] = await tx.query<BountyRow>(
      `select ${BOUNTY_COLUMNS} from orbit.group_bounties b where b.id = $1 for update`,
      [found.bounty_id],
    );
    const [c] = await tx.sql<{ picked: boolean }>`
      select picked_at is not null as picked from orbit.group_bounty_claims
       where id = ${found.claim_id}::uuid and status = 'active' for update`;
    if (r?.status !== 'open' || !c) return false;
    const { helper } = await sideNames(tx, found.claim_id);
    await tx.sql`
      update orbit.group_bounty_claims set status = 'helped', helped_at = ${now}::timestamptz
       where id = ${found.claim_id}::uuid`;
    const said = `${helper} forwarded your note`;
    await addMessage(tx, found.claim_id, { userId: null, kind: 'system', body: said, askId: ask.id, now });
    if (c.picked) {
      await tx.sql`
        update orbit.group_bounties set status = 'done', done_at = ${now}::timestamptz, closed_at = ${now}::timestamptz
         where id = ${r.id}::uuid`;
      await endClaims(tx, r.id, 'resolved', now);
    }
    await touchInbox(tx, found.claim_id, {
      now,
      bump: 'asker',
      line: () => ({ asker: said, helper: 'You forwarded their note' }),
    });
    return true;
  });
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
  '/friends/groups/bounty/bio': { method: 'POST', auth: true, run: setBio },
  '/friends/groups/bounty/edit': { method: 'POST', auth: true, run: editBounty },
  '/friends/groups/bounty/offer': { method: 'POST', auth: true, run: claim },
  '/friends/groups/bounty/claim': { method: 'POST', auth: true, run: claim },
  '/friends/groups/bounty/withdraw': { method: 'POST', auth: true, run: withdraw },
  '/friends/groups/bounty/pass': { method: 'POST', auth: true, run: pass },
  '/friends/groups/bounty/resolve': { method: 'POST', auth: true, run: resolve },
  '/friends/groups/bounty/reopen': { method: 'POST', auth: true, run: reopen },
  '/friends/groups/bounty/extend': { method: 'POST', auth: true, run: extend },
  '/friends/groups/bounty/report': { method: 'POST', auth: true, run: reportBounty },
  '/friends/groups/bounty/pick': { method: 'POST', auth: true, run: pick },
  '/friends/groups/bounty/done': { method: 'POST', auth: true, run: done },
  '/friends/groups/bounty/cancel': { method: 'POST', auth: true, run: cancel },
};
