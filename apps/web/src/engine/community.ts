/**
 * The community inside a school group, the browser's side: forums by recruiting track (a thread per company), intro
 * bounties (what each is worth to the one asking), and the student's standing. Every call goes to orbit-api; nothing is kept here but the last
 * standing, in db.kv, so the Profile page can count group reach and helped intros without asking the server.
 */
import type {
  BountiesMineResponse,
  BountiesResponse,
  Bounty,
  BountyEditRequest,
  ForumPost,
  ForumResponse,
  ForumSort,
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
  sort: ForumSort = 'hot',
): Promise<FriendsResult<ForumResponse>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/groups/forum', { slug, sort, ...(track ? { track } : { all: true }) });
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
  input: { track?: string; company?: string; body: string },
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
  parentId?: string,
): Promise<FriendsResult<ForumPost>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/groups/forum/post', {
    slug,
    threadId,
    body,
    ...(parentId ? { parentId } : {}),
  });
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

export type PostMove =
  | { move: 'vote'; value: -1 | 0 | 1 }
  | { move: 'edit'; body: string }
  | { move: 'delete' }
  | { move: 'report'; reason?: string };

/** A vote (1 helpful, -1 not, 0 none), an edit, a delete or a report on one post: the post as it now stands. */
export async function movePost(
  user: Pick<User, 'id'>,
  slug: Slug,
  postId: string,
  m: PostMove,
): Promise<FriendsResult<{ post: ForumPost; threadGone: boolean }>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r =
    m.move === 'vote'
      ? await callApi('/friends/groups/forum/vote', { slug, postId, value: m.value })
      : m.move === 'edit'
        ? await callApi('/friends/groups/forum/edit', { slug, postId, body: m.body })
        : m.move === 'delete'
          ? await callApi('/friends/groups/forum/delete', { slug, postId })
          : await callApi('/friends/groups/forum/report', { slug, postId, reason: m.reason });
  if (!r.ok) return fail(r);
  await keepStanding(user.id, r.value.standing);
  return { ok: true, value: { post: r.value.post, threadGone: !!r.value.threadGone } };
}

const seenKey = (userId: string) => `forum:seen:${userId}`;

/** How many posts the student had read in each thread when they last opened it. */
export async function seenCounts(userId: string): Promise<Record<string, number>> {
  const row = await db.kv.get(seenKey(userId)).catch(() => undefined);
  const v = row?.value;
  return v && typeof v === 'object' ? (v as Record<string, number>) : {};
}

/** Opening a thread marks every post in it read. */
export async function markSeen(userId: string, threadId: string, posts: number): Promise<void> {
  const all = await seenCounts(userId);
  if (all[threadId] === posts) return;
  await db.kv.put({ key: seenKey(userId), value: { ...all, [threadId]: posts } }).catch(() => undefined);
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

/** The student's bounties in every group they are in: the ones they asked, and the ones they offered on. */
export async function readMyBounties(user: Pick<User, 'id'>): Promise<FriendsResult<BountiesMineResponse>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/bounties/mine', {});
  if (!r.ok) return fail(r);
  await keepStanding(user.id, r.value.standing);
  return { ok: true, value: r.value };
}

/** What a bounty is asked with, or changed to. */
export interface BountyWords {
  ask: string;
  company?: string;
  bio?: string;
  reward: number;
  neededBy?: string;
}
export type BountyMove =
  | ({ move: 'new' } & BountyWords)
  | { move: 'edit'; id: string; change: Omit<BountyEditRequest, 'slug' | 'id'> }
  | { move: 'claim'; id: string; note?: string }
  | { move: 'withdraw'; id: string }
  | { move: 'pass'; id: string; helperUserId: string; undo?: boolean }
  | { move: 'resolve'; id: string; helped: string[]; thanks?: string }
  | { move: 'reopen'; id: string }
  | { move: 'extend'; id: string }
  | { move: 'cancel'; id: string }
  | { move: 'report'; id: string; claimId?: string };

function callBounty(slug: Slug, m: BountyMove) {
  switch (m.move) {
    case 'new': {
      const { move: _, ...words } = m;
      return callApi('/friends/groups/bounty', { slug, ...words });
    }
    case 'edit':
      return callApi('/friends/groups/bounty/edit', { slug, id: m.id, ...m.change });
    case 'claim':
      return callApi('/friends/groups/bounty/claim', { slug, id: m.id, note: m.note });
    case 'pass':
      return callApi('/friends/groups/bounty/pass', {
        slug,
        id: m.id,
        helperUserId: m.helperUserId,
        ...(m.undo ? { undo: true } : {}),
      });
    case 'resolve':
      return callApi('/friends/groups/bounty/resolve', {
        slug,
        id: m.id,
        helped: m.helped,
        ...(m.thanks ? { thanks: m.thanks } : {}),
      });
    case 'report':
      return callApi('/friends/groups/bounty/report', {
        slug,
        id: m.id,
        ...(m.claimId ? { claimId: m.claimId } : {}),
      });
    case 'withdraw':
      return callApi('/friends/groups/bounty/withdraw', { slug, id: m.id });
    case 'reopen':
      return callApi('/friends/groups/bounty/reopen', { slug, id: m.id });
    case 'extend':
      return callApi('/friends/groups/bounty/extend', { slug, id: m.id });
    case 'cancel':
      return callApi('/friends/groups/bounty/cancel', { slug, id: m.id });
  }
}

/** Every step of a bounty, one call each; the answer is the bounty as it stands and the student's new standing. */
export async function moveBounty(
  user: Pick<User, 'id'>,
  slug: Slug,
  m: BountyMove,
): Promise<FriendsResult<{ bounty: Bounty; standing: GroupStanding }>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callBounty(slug, m);
  // a day's limit is said as the server says it: another try in a minute would not go either
  if (!r.ok) return { ...fail(r), ...(r.said ? { message: r.said } : {}) };
  await keepStanding(user.id, r.value.standing);
  return { ok: true, value: r.value };
}

/** Ends every chat with someone, and hides each from the other. */
export async function blockMember(user: Pick<User, 'id'>, userId: string): Promise<FriendsResult<true>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/block', { userId });
  return r.ok ? { ok: true, value: true } : fail(r);
}
