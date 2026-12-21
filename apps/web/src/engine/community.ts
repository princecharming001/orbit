/**
 * The community inside a school group, the browser's side: forums by recruiting track (a thread per company), intro
 * bounties paid in ELO, and the student's standing. Every call goes to orbit-api; nothing is kept here but the last
 * standing, in db.kv, so the Profile page can count group reach and helped intros without asking the server.
 */
import type {
  BountiesResponse,
  Bounty,
  ForumPost,
  ForumResponse,
  ForumThreadResponse,
  GroupStanding,
  SchoolGroupSlug,
  User,
} from '@orbit/core';
import { db } from '../db/schema';
import { callApi } from '../integrations/orbitApi';
import { type FriendsResult, fail, friendsAvailable, needsAccount } from './friends';

const standingKey = (userId: string) => `groups:standing:${userId}`;

/** Written whenever the server sends the standing along, so it is never more than one visit old. */
export async function keepStanding(userId: string, standing: GroupStanding | undefined): Promise<void> {
  if (!standing) return;
  await db.kv.put({ key: standingKey(userId), value: standing }).catch(() => undefined);
}

/** The standing as last seen, for the Profile page; undefined until the student has opened Groups once. */
export async function savedStanding(userId: string): Promise<GroupStanding | undefined> {
  const row = await db.kv.get(standingKey(userId)).catch(() => undefined);
  const v = row?.value as Partial<GroupStanding> | undefined;
  return v && typeof v.elo === 'number'
    ? { elo: v.elo, level: v.level ?? 'Member', reach: v.reach ?? 0, helped: v.helped ?? 0 }
    : undefined;
}

type Slug = SchoolGroupSlug;

/** The tracks with their counts, and the threads of one track. */
export async function readForum(
  user: Pick<User, 'id'>,
  slug: Slug,
  track?: string,
): Promise<FriendsResult<ForumResponse>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/groups/forum', { slug, ...(track ? { track } : {}) });
  return r.ok ? { ok: true, value: r.value } : fail(r);
}

export async function readThread(
  user: Pick<User, 'id'>,
  slug: Slug,
  threadId: string,
): Promise<FriendsResult<ForumThreadResponse>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/groups/forum/posts', { slug, threadId });
  return r.ok ? { ok: true, value: r.value } : fail(r);
}

/** Starts the company's thread in a track, or adds the first line to the one that is there. */
export async function startThread(
  user: Pick<User, 'id'>,
  slug: Slug,
  input: { track: string; company: string; body: string },
): Promise<FriendsResult<{ threadId: string }>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/groups/forum/thread', { slug, ...input });
  return r.ok ? { ok: true, value: { threadId: r.value.thread.id } } : fail(r);
}

export async function replyInThread(
  user: Pick<User, 'id'>,
  slug: Slug,
  threadId: string,
  body: string,
): Promise<FriendsResult<ForumPost>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/groups/forum/post', { slug, threadId, body });
  if (!r.ok) return fail(r);
  await keepStanding(user.id, r.value.standing);
  return { ok: true, value: r.value.post };
}

/** Marks a post helpful, or takes the mark back. */
export async function toggleHelpful(
  user: Pick<User, 'id'>,
  slug: Slug,
  postId: string,
): Promise<FriendsResult<ForumPost>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/groups/forum/vote', { slug, postId });
  if (!r.ok) return fail(r);
  await keepStanding(user.id, r.value.standing);
  return { ok: true, value: r.value.post };
}

export async function readBounties(
  user: Pick<User, 'id'>,
  slug: Slug,
): Promise<FriendsResult<BountiesResponse>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/groups/bounties', { slug });
  if (!r.ok) return fail(r);
  await keepStanding(user.id, r.value.standing);
  return { ok: true, value: r.value };
}

export type BountyMove =
  | { move: 'new'; ask: string; company?: string; reward: number }
  | { move: 'offer'; id: string; note?: string }
  | { move: 'pick'; id: string; helperUserId: string }
  | { move: 'done'; id: string }
  | { move: 'cancel'; id: string };

/** Every step of a bounty, one call each; the answer is the bounty as it stands and the student's new standing. */
export async function moveBounty(
  user: Pick<User, 'id'>,
  slug: Slug,
  m: BountyMove,
): Promise<FriendsResult<{ bounty: Bounty; standing: GroupStanding }>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r =
    m.move === 'new'
      ? await callApi('/friends/groups/bounty', { slug, ask: m.ask, company: m.company, reward: m.reward })
      : m.move === 'offer'
        ? await callApi('/friends/groups/bounty/offer', { slug, id: m.id, note: m.note })
        : m.move === 'pick'
          ? await callApi('/friends/groups/bounty/pick', { slug, id: m.id, helperUserId: m.helperUserId })
          : m.move === 'done'
            ? await callApi('/friends/groups/bounty/done', { slug, id: m.id })
            : await callApi('/friends/groups/bounty/cancel', { slug, id: m.id });
  if (!r.ok) return fail(r);
  await keepStanding(user.id, r.value.standing);
  return { ok: true, value: r.value };
}
