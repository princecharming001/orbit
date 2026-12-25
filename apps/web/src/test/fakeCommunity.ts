/**
 * The forum and bounty routes of the fake orbit-api, with the student as the user 'me'. The rules the real server
 * keeps (limits, ledger, expiry) are the server's own tests; here the same moves change the same few numbers so the
 * screens can be driven end to end.
 */
import {
  type Bounty,
  type CommunityMember,
  eloLevel,
  FORUM_TRACKS,
  type ForumPost,
  type ForumSort,
  type ForumThread,
  type GroupStanding,
  type SchoolGroupSlug,
  sortThreads,
} from '@orbit/core';

/** A post as the fake keeps it: who voted up (`voters`) and down (`downs`), and the rest of a post, all optional. */
export interface FakePost {
  id: string;
  author: CommunityMember;
  body: string;
  createdAt: string;
  voters: Set<string>;
  downs?: Set<string>;
  parentId?: string | null;
  editedAt?: string | null;
  deleted?: boolean;
  hidden?: boolean;
  reported?: boolean;
}
export interface FakeThread {
  id: string;
  slug: SchoolGroupSlug;
  track: string;
  company: string;
  title: string;
  startedBy: string;
  createdAt?: string;
  list: FakePost[];
}
export interface FakeCommunity {
  /** the student's ELO */
  elo: number;
  helped: number;
  threads: FakeThread[];
  /** bounties as the student sees them; `mine` is the student asking */
  bounties: (Bounty & { slug: SchoolGroupSlug })[];
  calls: string[];
}

export const createFakeCommunity = (): FakeCommunity => ({
  elo: 1000,
  helped: 0,
  threads: [],
  bounties: [],
  calls: [],
});

export const member = (userId: string, name: string, elo = 1000): CommunityMember => ({
  userId,
  name,
  avatarUrl: null,
  elo,
  level: eloLevel(elo),
});
const ME = member('me', 'You');
let seq = 0;
const nid = (p: string) => `${p}_${++seq}`;

const viewPost = (p: FakePost): ForumPost => {
  const up = p.voters.size;
  const down = p.downs?.size ?? 0;
  const mine = p.author.userId === 'me';
  const myVote = p.voters.has('me') ? 1 : p.downs?.has('me') ? -1 : 0;
  return {
    id: p.id,
    author: p.deleted ? member('', 'Deleted') : p.author,
    body: p.deleted || (p.hidden && !mine) ? '' : p.body,
    createdAt: p.createdAt,
    parentId: p.parentId ?? null,
    editedAt: p.editedAt ?? null,
    up,
    down,
    score: up - down,
    myVote,
    deleted: !!p.deleted,
    hidden: !p.deleted && !!p.hidden,
    reported: !!p.reported,
    helpful: up,
    mine: mine && !p.deleted,
    voted: myVote === 1,
  };
};
const live = (t: FakeThread) => t.list.filter((p) => !p.deleted);
const viewThread = (t: FakeThread): ForumThread => {
  const posts = live(t);
  const faces: ForumThread['faces'] = [];
  for (const p of [...posts].reverse())
    if (faces.length < 3 && !faces.some((f) => f.name === p.author.name))
      faces.push({ name: p.author.name, avatarUrl: p.author.avatarUrl });
  return {
    id: t.id,
    track: t.track,
    company: t.company,
    title: t.title,
    startedBy: t.startedBy,
    posts: posts.length,
    lastPostAt: posts.at(-1)?.createdAt ?? t.createdAt ?? new Date().toISOString(),
    createdAt: t.createdAt ?? t.list[0]?.createdAt ?? new Date().toISOString(),
    score: posts.reduce((n, p) => n + p.voters.size - (p.downs?.size ?? 0), 0),
    snippet: (posts[0]?.body ?? '').slice(0, 180),
    faces,
    author: { name: t.list[0]?.author.name ?? t.startedBy, avatarUrl: t.list[0]?.author.avatarUrl ?? null },
  };
};

export function standingFor(c: FakeCommunity, reach: number): GroupStanding {
  return { elo: c.elo, level: eloLevel(c.elo), reach, helped: c.helped };
}

type Out = { status: number; body: unknown };
const ok = (body: unknown): Out => ({ status: 200, body });
const err = (status: number, code: string, message: string): Out => ({
  status,
  body: { error: { code, message } },
});

export function handleCommunity(
  c: FakeCommunity,
  route: string,
  body: Record<string, unknown>,
  ctx: { joined: (slug: SchoolGroupSlug) => boolean; reach: number; now: Date },
): Out | undefined {
  if (
    !route.startsWith('/friends/groups/forum') &&
    !route.startsWith('/friends/groups/bounty') &&
    route !== '/friends/groups/bounties'
  )
    return undefined;
  c.calls.push(route);
  const slug = body.slug as SchoolGroupSlug;
  if (!ctx.joined(slug)) return err(403, 'not_a_member', 'Join the group to take part.');
  const standing = () => standingFor(c, ctx.reach);
  const when = ctx.now.toISOString();
  if (route === '/friends/groups/forum') {
    const mine = c.threads.filter((t) => t.slug === slug && live(t).length);
    const track = typeof body.track === 'string' ? body.track : undefined;
    const sort = (['hot', 'new', 'top'].includes(String(body.sort)) ? body.sort : 'hot') as ForumSort;
    const views = mine.map(viewThread);
    if (body.all === true)
      return ok({ slug, tracks: [], threads: sortThreads(views, sort, ctx.now), hot: [] });
    return ok({
      slug,
      tracks: FORUM_TRACKS.map((t) => ({
        track: t.id,
        threads: mine.filter((x) => x.track === t.id).length,
        posts: mine.filter((x) => x.track === t.id).reduce((n, x) => n + live(x).length, 0),
      })),
      threads: track
        ? sortThreads(
            views.filter((t) => t.track === track),
            sort,
            ctx.now,
          )
        : [],
      hot: track ? [] : sortThreads(views, 'hot', ctx.now).slice(0, 3),
    });
  }
  if (route === '/friends/groups/forum/posts') {
    const t = c.threads.find((x) => x.id === body.threadId && x.slug === slug && live(x).length);
    if (!t) return err(404, 'not_found', 'not in this group');
    const answered = new Set(live(t).map((p) => p.parentId));
    return ok({
      thread: viewThread(t),
      posts: t.list.filter((p) => !p.deleted || answered.has(p.id)).map(viewPost),
    });
  }
  const newPost = (text: string, parentId: string | null = null): FakePost => ({
    id: nid('po'),
    author: ME,
    body: text,
    createdAt: when,
    voters: new Set(),
    downs: new Set(),
    parentId,
  });
  if (route === '/friends/groups/forum/thread') {
    const company = String(body.company ?? '').trim();
    if (!body.track || body.track === 'general') {
      const post = newPost(String(body.body));
      const t: FakeThread = {
        id: nid('th'),
        slug,
        track: 'general',
        company,
        title: company || String(body.body).slice(0, 120),
        startedBy: 'You',
        createdAt: when,
        list: [post],
      };
      c.threads.push(t);
      return ok({ thread: viewThread(t), post: viewPost(post) });
    }
    let t = c.threads.find(
      (x) =>
        x.slug === slug &&
        x.track === body.track &&
        live(x).length &&
        x.company.toLowerCase() === company.toLowerCase(),
    );
    if (!t) {
      t = {
        id: nid('th'),
        slug,
        track: String(body.track),
        company,
        title: `${company} recruiting`,
        startedBy: 'You',
        createdAt: when,
        list: [],
      };
      c.threads.push(t);
    }
    const post = newPost(String(body.body));
    t.list.push(post);
    return ok({ thread: viewThread(t), post: viewPost(post) });
  }
  if (route === '/friends/groups/forum/post') {
    const t = c.threads.find((x) => x.id === body.threadId && x.slug === slug);
    if (!t) return err(404, 'not_found', 'not in this group');
    let parentId = typeof body.parentId === 'string' ? body.parentId : null;
    if (parentId) {
      const parent = t.list.find((p) => p.id === parentId && !p.deleted);
      if (!parent) return err(404, 'not_found', 'not in this group');
      parentId = parent.parentId ?? parent.id;
      if (parentId === t.list[0]?.id) parentId = null;
    }
    const post = newPost(String(body.body), parentId);
    t.list.push(post);
    return ok({ post: viewPost(post), standing: standing() });
  }
  if (route.startsWith('/friends/groups/forum/')) {
    const t = c.threads.find((x) => x.slug === slug && x.list.some((p) => p.id === body.postId));
    const p = t?.list.find((x) => x.id === body.postId && !x.deleted);
    if (!t || !p) return err(404, 'not_found', 'not in this group');
    const own = p.author.userId === 'me';
    if (route.endsWith('/vote')) {
      if (own) return err(409, 'own_post', 'You cannot vote on your own post.');
      p.downs ??= new Set();
      const value = body.value === undefined ? (p.voters.has('me') ? 0 : 1) : Number(body.value);
      p.voters.delete('me');
      p.downs.delete('me');
      if (value === 1) {
        p.voters.add('me');
      } else if (value === -1) p.downs.add('me');
      return ok({ post: viewPost(p), standing: standing() });
    }
    if (route.endsWith('/report')) {
      if (own) return err(409, 'own_post', 'You cannot report your own post.');
      p.reported = true;
      return ok({ post: viewPost(p), standing: standing() });
    }
    if (!own) return err(403, 'not_yours', 'Only its author can do that.');
    if (route.endsWith('/edit')) {
      const text = String(body.body ?? '').trim();
      if (!text) return err(400, 'bad_request', 'body is required');
      if (text !== p.body) {
        p.body = text;
        p.editedAt = when;
      }
      return ok({ post: viewPost(p), standing: standing() });
    }
    if (route.endsWith('/delete')) {
      p.deleted = true;
      return ok({ post: viewPost(p), standing: standing(), threadGone: live(t).length === 0 });
    }
    return undefined;
  }
  if (route === '/friends/groups/bounties')
    return ok({
      slug,
      bounties: c.bounties.filter((b) => b.slug === slug && ['open', 'claimed', 'done'].includes(b.status)),
      standing: standing(),
    });
  if (route === '/friends/groups/bounty') {
    const reward = Number(body.reward);
    if (!Number.isInteger(reward) || reward < 1 || reward > 50)
      return err(400, 'bad_request', 'reward is 1 to 50');
    const b = {
      slug,
      id: nid('bo'),
      ask: String(body.ask),
      ...(body.company ? { company: String(body.company) } : {}),
      ...(body.bio ? { bio: String(body.bio) } : {}),
      reward,
      status: 'open' as const,
      author: ME,
      mine: true,
      createdAt: when,
      expiresAt: new Date(ctx.now.getTime() + 21 * 86_400_000).toISOString(),
      offers: [],
      offerCount: 0,
      offered: false,
    };
    c.bounties.unshift(b);
    return ok({ bounty: b, standing: standing() });
  }
  const b = c.bounties.find((x) => x.id === body.id && x.slug === slug);
  if (!b) return err(404, 'not_found', 'not in this group');
  if (route === '/friends/groups/bounty/offer') {
    if (b.mine) return err(409, 'own_bounty', 'You asked for this one.');
    b.offered = true;
    b.offerCount = Math.max(b.offerCount, 1);
    return ok({ bounty: b, standing: standing() });
  }
  if (!b.mine) return err(403, 'not_yours', 'Only the one who asked can do that.');
  if (route === '/friends/groups/bounty/bio') {
    if (b.status !== 'open') return err(409, 'not_open', 'This bounty is no longer open.');
    b.bio = String(body.bio ?? '').trim() || undefined;
  } else if (route === '/friends/groups/bounty/pick') {
    const o = b.offers.find((x) => x.member.userId === body.helperUserId);
    if (!o) return err(409, 'no_offer', 'They have not offered to help.');
    b.status = 'claimed';
    b.helper = o.member;
  } else if (route === '/friends/groups/bounty/done') {
    if (b.status !== 'claimed') return err(409, 'not_claimed', 'Choose who is helping first.');
    b.status = 'done';
  } else if (route === '/friends/groups/bounty/cancel') {
    if (b.status !== 'open' && b.status !== 'claimed')
      return err(409, 'closed', 'This bounty is already closed.');
    b.status = 'cancelled';
  } else return undefined;
  return ok({ bounty: b, standing: standing() });
}
