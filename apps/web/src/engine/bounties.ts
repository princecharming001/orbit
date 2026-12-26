/**
 * The student's bounties as the screens show them (plan 52): one copy of each, whichever list it stands in, so a press
 * under Yours is already true under Open. A move shows at once (`expected`), the server's answer replaces it, and a
 * refusal puts the bounty back and hands the reason to the card that was pressed.
 */

import {
  BOUNTY_DAYS,
  type Bounty,
  type BountyChat,
  type BountyClaim,
  type BountyClaimStatus,
  type SchoolGroupSlug,
  type User,
} from '@orbit/core';
import { bountyLines, reachable, rememberChat } from './bountyChats';
import { type BountyMove, type BountyWords, moveBounty, readBounties, readMyBounties } from './community';
import { GENERIC_FAILURE, liveValue, whyFailed } from './instant';

type Who = Pick<User, 'id'>;
type Slug = SchoolGroupSlug;

export interface BountyState {
  userId?: string;
  byId: Readonly<Record<string, Bounty>>;
  /** the ids each group lists, in the server's order */
  groups: Partial<Record<Slug, readonly string[]>>;
  /** undefined until the first answer */
  asked?: readonly string[];
  helping?: readonly string[];
}

const EMPTY: BountyState = { byId: {}, groups: {} };
export const bountyState = liveValue<BountyState>(EMPTY);

/** How many moves on a bounty are on their way: until they are answered, no older answer replaces what was pressed. */
const moving = new Map<string, number>();

/** The state for this student; another one's is dropped. */
const of = (s: BountyState, user: Who): BountyState =>
  s.userId === user.id ? s : { ...EMPTY, userId: user.id };

const put = (s: BountyState, list: readonly Bounty[], slug?: Slug): BountyState => {
  const byId = { ...s.byId };
  for (const b of list) if (!moving.get(b.id)) byId[b.id] = slug ? { groupSlug: slug, ...b } : b;
  return { ...s, byId };
};

/** Reads a group's list. Answers why it could not be read, or nothing. */
export async function loadGroupBounties(user: Who, slug: Slug): Promise<string | undefined> {
  const r = await readBounties(user, slug);
  if (!r.ok) return r.message;
  bountyState.set((s) => {
    const next = put(of(s, user), r.value.bounties, slug);
    return { ...next, groups: { ...next.groups, [slug]: r.value.bounties.map((b) => b.id) } };
  });
  return undefined;
}

/** Reads what the student asked and offered on, in every group. */
export async function loadMyBounties(user: Who): Promise<string | undefined> {
  const r = await readMyBounties(user);
  if (!r.ok) return r.message;
  bountyState.set((s) => ({
    ...put(of(s, user), [...r.value.asked, ...r.value.helping]),
    asked: r.value.asked.map((b) => b.id),
    helping: r.value.helping.map((b) => b.id),
  }));
  return undefined;
}

export const listed = (s: BountyState, ids: readonly string[] | undefined): Bounty[] =>
  (ids ?? []).flatMap((id) => s.byId[id] ?? []);

/** The group a chat is in, for a link to it: undefined when no list of the student's shows that chat. */
export async function groupOfChat(user: Who, claimId: string): Promise<SchoolGroupSlug | undefined> {
  const line = (await bountyLines(user.id)).get(claimId);
  if (line) return reachable(line) ? line.groupSlug : undefined;
  // a line the pull has not brought yet
  await loadMyBounties(user);
  const s = bountyState.get();
  return [...listed(s, s.asked), ...listed(s, s.helping)].find(
    (b) => b.myClaim?.id === claimId || b.claims?.some((c) => c.id === claimId),
  )?.groupSlug;
}

const isOpen = (b: Bounty) => b.status === 'open' || b.status === 'claimed';

export { isOpen as bountyOpen };

/** Members helping now. A server older than claims says it as a count of offers. */
export const helpingCount = (b: Bounty) => b.claimCount ?? b.offerCount;

/**
 * The viewer's own claim. An older server only says that they offered: there is no chat to open then, so the id is
 * empty.
 */
export const ownClaim = (b: Bounty): { id: string; status: BountyClaimStatus } | undefined =>
  b.myClaim ?? (b.offered ? { id: '', status: 'active' } : undefined);

/** The bounty as it will be once a move went through. */
export function expected(b: Bounty, m: BountyMove, now = new Date()): Bounty {
  const count = helpingCount(b);
  const claims = (change: (c: BountyClaim) => BountyClaimStatus) =>
    b.claims?.map((c) => ({ ...c, status: change(c) }));
  const stands = new Date(now.getTime() + BOUNTY_DAYS * 86_400_000).toISOString();
  switch (m.move) {
    case 'claim':
      return {
        ...b,
        offered: true,
        myClaim: { id: b.myClaim?.id ?? '', status: 'active' },
        claimCount: count + (ownClaim(b)?.status === 'active' ? 0 : 1),
      };
    case 'withdraw':
      return {
        ...b,
        offered: false,
        myClaim: { id: b.myClaim?.id ?? '', status: 'withdrawn' },
        claimCount: Math.max(0, count - 1),
      };
    case 'pass': {
      const to = m.undo ? 'active' : 'passed';
      return {
        ...b,
        claims: claims((c) => (c.helper.userId === m.helperUserId ? to : c.status)),
        claimCount: Math.max(0, count + (m.undo ? 1 : -1)),
      };
    }
    case 'resolve': {
      const helped = new Set(m.helped);
      return {
        ...b,
        status: 'done',
        canReopen: true,
        claimCount: 0,
        helpers: (b.claims ?? []).filter((c) => helped.has(c.helper.userId)).map((c) => c.helper),
        claims: claims((c) =>
          helped.has(c.helper.userId) ? 'helped' : c.status === 'active' ? 'closed' : c.status,
        ),
      };
    }
    case 'reopen': {
      const back = claims((c) => (c.status === 'helped' || c.status === 'closed' ? 'active' : c.status));
      return {
        ...b,
        status: 'open',
        canReopen: false,
        helpers: undefined,
        helper: undefined,
        expiresAt: stands,
        claims: back,
        claimCount: back?.filter((c) => c.status === 'active').length ?? 0,
      };
    }
    case 'extend':
      return { ...b, expiresAt: stands, extendsLeft: Math.max(0, (b.extendsLeft ?? 1) - 1) };
    case 'cancel':
      return {
        ...b,
        status: 'cancelled',
        claimCount: 0,
        claims: claims((c) => (c.status === 'active' ? 'closed' : c.status)),
      };
    case 'edit': {
      const { neededBy, ...rest } = m.change;
      return {
        ...b,
        ...rest,
        ...(rest.company === undefined ? {} : { company: rest.company || undefined }),
        ...(rest.bio === undefined ? {} : { bio: rest.bio || undefined }),
        ...(neededBy === undefined ? {} : { neededBy: neededBy ?? undefined }),
      };
    }
    default:
      return b;
  }
}

/**
 * One press on a bounty: true on screen at once, the call behind it. Answers why it was refused, with the bounty put
 * back as it was, or nothing when it went through.
 */
export async function pressBounty(
  user: Who,
  b: Bounty,
  m: Exclude<BountyMove, { move: 'new' }>,
): Promise<string | undefined> {
  const slug = b.groupSlug;
  if (!slug) return GENERIC_FAILURE;
  const was = bountyState.get().byId[b.id] ?? b;
  const show = (x: Bounty) =>
    bountyState.set((s) => {
      const mine = of(s, user);
      return { ...mine, byId: { ...mine.byId, [b.id]: x } };
    });
  moving.set(b.id, (moving.get(b.id) ?? 0) + 1);
  show(expected(was, m));
  if (m.move === 'claim')
    // from here on it is one of theirs
    bountyState.set((s) =>
      s.helping && !s.helping.includes(b.id) ? { ...s, helping: [b.id, ...s.helping] } : s,
    );
  const r = await moveBounty(user, slug, m).catch((e: unknown) => ({
    ok: false as const,
    message: whyFailed(e),
  }));
  const left = (moving.get(b.id) ?? 1) - 1;
  if (left > 0) moving.set(b.id, left);
  else moving.delete(b.id);
  if (!r.ok) {
    show(was);
    if (m.move === 'claim' && !was.myClaim)
      bountyState.set((s) => ({ ...s, helping: s.helping?.filter((id) => id !== b.id) }));
    return r.message;
  }
  // a later press on the same bounty is already on screen: its own answer comes last
  if (!left) show({ groupSlug: slug, ...r.value.bounty });
  // the chat this opened, or closed: read once, so its row and its words are there before it is opened
  const after = r.value.bounty;
  const chat =
    m.move === 'pass'
      ? after.claims?.find((c) => c.helper.userId === m.helperUserId)?.id
      : m.move === 'claim' || m.move === 'withdraw' || (m.move === 'report' && m.claimId)
        ? after.myClaim?.id
        : undefined;
  if (chat) void rememberChat(user, chat);
  return undefined;
}

/** Asks for an intro. Answers why it was refused, or nothing when it is up. */
export async function postBounty(user: Who, slug: Slug, words: BountyWords): Promise<string | undefined> {
  const r = await moveBounty(user, slug, { move: 'new', ...words });
  if (!r.ok) return r.message;
  const b = { groupSlug: slug, ...r.value.bounty };
  bountyState.set((s) => {
    const mine = put(of(s, user), [b]);
    return {
      ...mine,
      groups: { ...mine.groups, [slug]: [b.id, ...(mine.groups[slug] ?? [])] },
      ...(mine.asked ? { asked: [b.id, ...mine.asked] } : {}),
    };
  });
  return undefined;
}

/**
 * Whether the lines the pull brought say something the lists do not: someone new offered, a claim moved, a bounty
 * ended. A new message alone does not, so a busy chat reads nothing again.
 */
export function listsBehind(s: BountyState, lines: readonly BountyChat[]): boolean {
  if (!s.asked) return false;
  return lines.some((l) => {
    // an offer taken back leaves the student's list, and may still be in the group's
    if (
      moving.get(l.bountyId) ||
      (l.role === 'helper' && l.state === 'withdrawn' && !s.helping?.includes(l.bountyId))
    )
      return false;
    const b = s.byId[l.bountyId];
    const claim = b && (l.role === 'asker' ? b.claims?.find((c) => c.id === l.claimId) : b.myClaim);
    return !b || claim?.status !== l.state || (isOpen(b) ? 'open' : b.status) !== l.bountyState;
  });
}

/** Test hook. */
export function resetBountiesForTests(): void {
  moving.clear();
  bountyState.set(EMPTY);
}
