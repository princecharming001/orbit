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
  type ForumThread,
  type GroupStanding,
  type SchoolGroupSlug,
} from '@orbit/core';

export interface FakePost extends Omit<ForumPost, 'mine' | 'voted' | 'helpful'> {
  voters: Set<string>;
}
export interface FakeThread extends Omit<ForumThread, 'posts' | 'lastPostAt'> {
  slug: SchoolGroupSlug;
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

const viewPost = (p: FakePost): ForumPost => ({
  id: p.id,
  author: p.author,
  body: p.body,
  createdAt: p.createdAt,
  helpful: p.voters.size,
  mine: p.author.userId === 'me',
  voted: p.voters.has('me'),
});
const viewThread = (t: FakeThread): ForumThread => ({
  id: t.id,
  track: t.track,
  company: t.company,
  title: t.title,
  startedBy: t.startedBy,
  posts: t.list.length,
  lastPostAt: t.list.at(-1)?.createdAt ?? new Date().toISOString(),
});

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
    const mine = c.threads.filter((t) => t.slug === slug);
    const track = typeof body.track === 'string' ? body.track : undefined;
    return ok({
      slug,
      tracks: FORUM_TRACKS.map((t) => ({
        track: t.id,
        threads: mine.filter((x) => x.track === t.id).length,
        posts: mine.filter((x) => x.track === t.id).reduce((n, x) => n + x.list.length, 0),
      })),
      threads: track ? mine.filter((t) => t.track === track).map(viewThread) : [],
    });
  }
  if (route === '/friends/groups/forum/posts') {
    const t = c.threads.find((x) => x.id === body.threadId && x.slug === slug);
    return t
      ? ok({ thread: viewThread(t), posts: t.list.map(viewPost) })
      : err(404, 'not_found', 'not in this group');
  }
  if (route === '/friends/groups/forum/thread') {
    const company = String(body.company ?? '').trim();
    let t = c.threads.find(
      (x) => x.slug === slug && x.track === body.track && x.company.toLowerCase() === company.toLowerCase(),
    );
    if (!t) {
      t = {
        id: nid('th'),
        slug,
        track: String(body.track),
        company,
        title: `${company} recruiting`,
        startedBy: 'You',
        list: [],
      };
      c.threads.push(t);
    }
    const post: FakePost = {
      id: nid('po'),
      author: ME,
      body: String(body.body),
      createdAt: when,
      voters: new Set(),
    };
    t.list.push(post);
    return ok({ thread: viewThread(t), post: viewPost(post) });
  }
  if (route === '/friends/groups/forum/post' || route === '/friends/groups/forum/vote') {
    if (route.endsWith('/post')) {
      const t = c.threads.find((x) => x.id === body.threadId && x.slug === slug);
      if (!t) return err(404, 'not_found', 'not in this group');
      const post: FakePost = {
        id: nid('po'),
        author: ME,
        body: String(body.body),
        createdAt: when,
        voters: new Set(),
      };
      t.list.push(post);
      return ok({ post: viewPost(post), standing: standing() });
    }
    const p = c.threads.flatMap((t) => t.list).find((x) => x.id === body.postId);
    if (!p) return err(404, 'not_found', 'not in this group');
    if (p.author.userId === 'me') return err(409, 'own_post', 'You cannot mark your own post helpful.');
    if (p.voters.has('me')) p.voters.delete('me');
    else p.voters.add('me');
    return ok({ post: viewPost(p), standing: standing() });
  }
  if (route === '/friends/groups/bounties')
    return ok({
      slug,
      bounties: c.bounties.filter((b) => b.slug === slug && ['open', 'claimed', 'done'].includes(b.status)),
      standing: standing(),
    });
  if (route === '/friends/groups/bounty') {
    const reward = Number(body.reward);
    if (!Number.isInteger(reward) || reward < 10 || reward > 100)
      return err(400, 'bad_request', 'reward is 10 to 100');
    if (reward > Math.min(100, c.elo - 900))
      return err(409, 'not_enough_elo', `You can stake up to ${Math.max(0, c.elo - 900)} ELO now.`);
    c.elo -= reward;
    const b = {
      slug,
      id: nid('bo'),
      ask: String(body.ask),
      ...(body.company ? { company: String(body.company) } : {}),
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
  if (route === '/friends/groups/bounty/pick') {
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
    c.elo += b.reward;
  } else return undefined;
  return ok({ bounty: b, standing: standing() });
}
