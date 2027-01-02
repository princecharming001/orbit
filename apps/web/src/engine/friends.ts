/**
 * Friends (plan 29 Part A), the browser's side: two Orbit users pool their networks as signal, never content. Every
 * call here goes to orbit-api with the account; local mode gets `needs_account` and the one paragraph, since nothing
 * leaves the browser without an account (plans 14 and 24). The list and the asks are kept in Dexie (`friends`,
 * `friendAsks`) for the tab to read live; a friend's shared people are never a table here, they are read on demand
 * and live in the paths cache only.
 */
import type {
  Friend,
  FriendAskNotSent,
  FriendCloseness,
  FriendIntroAsk,
  FriendInvite,
  FriendNetworkRequest,
  FriendShare,
  FriendShareMode,
  FriendSuggestion,
  FriendsFindRequest,
  FriendsFindResponse,
  FriendsLinkResponse,
  FriendsSuggestResponse,
  InviteSuggestion,
  PathTarget,
  SchoolGroup,
  SchoolGroupMember,
  SchoolGroupSlug,
  ServerDraft,
  User,
  WarmPath,
} from '@orbit/core';
import { newId } from '@orbit/core';
import { allPeople } from '../db/rows';
import { db, type FriendAskRow, type FriendRow } from '../db/schema';
import { callApi, isAccountMode, isServerUser } from '../integrations/orbitApi';
import { track } from '../lib/analytics';
import { askNotSentWhy } from './askWords';
import { finishSchoolCheck } from './googleConnect';
import { forgetFriendPaths, forgetGroupPaths, keepPaths, type ServerPath } from './paths';
import { queueChange, serverIdOf } from './serverSync';

export { askNotSentWhy } from './askWords';

/** The empty state of the tab, in plain words: what a friend sees, what you see, and what never crosses. */
export const FRIENDS_EMPTY =
  'Friends show each other who they know. You see the people a friend shares, they see the people you choose, and intros take one tap. Your messages, notes and contact details never cross.';

/** What a friend sees of the student, said once for the tab, the chat and the privacy page. */
export const FRIENDS_WHAT_CROSSES =
  'A friend, or a member of a school group you join, sees name, title, company, public LinkedIn profile, school, whether someone is your alum, and a closeness word built from LinkedIn, your labels and your own answers. Never your emails, notes, drafts, scores, addresses or anyone you hid.';

/** The tab in local mode: one paragraph, then the Google sign-in (plan 29 §A2.1). */
export const FRIENDS_NEEDS_ACCOUNT = `${FRIENDS_EMPTY} Friends needs an Orbit account, because in this copy nothing leaves your browser: sign in with Google to share people with a friend.`;

export const SHARE_MODE_LABELS: Record<FriendShareMode, string> = {
  all: 'Everyone I know',
  companies: 'Only at these companies',
  none: 'Nothing yet',
};

export const CLOSENESS_WORDS: Record<FriendCloseness, string> = { 1: 'knows', 2: 'knows well', 3: 'close' };

/** "knows Dan", "knows Dan well", "is close to Dan": how a friend's closeness reads in a sentence. */
export function closenessPhrase(closeness: FriendCloseness, first: string): string {
  return closeness === 3
    ? `is close to ${first}`
    : closeness === 2
      ? `knows ${first} well`
      : `knows ${first}`;
}

export type FriendsFailReason = 'needs_account' | 'signed_out' | 'network' | 'rate_limited' | 'error';
export type FriendsFail = { ok: false; reason: FriendsFailReason; message: string; code?: string };
export type FriendsResult<T> = { ok: true; value: T } | FriendsFail;

/** Friends is an account feature: available only to a student signed in to an Orbit account. */
export function friendsAvailable(user: Pick<User, 'id'> | undefined): boolean {
  return !!user && isServerUser(user.id);
}

export function needsAccount(): FriendsFail {
  return {
    ok: false,
    reason: 'needs_account',
    message: isAccountMode()
      ? 'Friends needs an Orbit account. Sign in with Google first (Settings, Account).'
      : 'Friends needs an Orbit account, and this copy of Orbit runs only on your device, so it is not available here.',
  };
}

type Api = Awaited<ReturnType<typeof callApi>>;
export function fail(r: Extract<Api, { ok: false }>): FriendsFail {
  const reason: FriendsFailReason =
    r.reason === 'signed_out'
      ? 'signed_out'
      : r.reason === 'network'
        ? 'network'
        : r.reason === 'rate_limited'
          ? 'rate_limited'
          : 'error';
  return { ok: false, reason, message: r.message, code: r.code };
}

const stamp = () => new Date().toISOString();

async function keepFriends(ownerId: string, friends: Friend[]): Promise<void> {
  const at = stamp();
  await db.transaction('rw', db.friends, async () => {
    await db.friends.where('ownerId').equals(ownerId).delete();
    await db.friends.bulkPut(friends.map((f): FriendRow => ({ ...f, ownerId, pulledAt: at })));
  });
  // a friend who is gone (they ended it, or stopped sharing) takes the routes kept through them along
  forgetFriendPaths(new Set(friends.filter((f) => f.network !== 'not_sharing').map((f) => f.userId)));
  noSharingFriendUntil = 0;
}

/**
 * Until when nobody shares with the student, as the server last said (`/friends/routes` answers `friends: 0`): the
 * Map and the company page open a person or a company many times a minute, and without a friend there is nothing to
 * ask the server for. Cleared the moment the friends list is read again or a friend is accepted.
 */
let noSharingFriendUntil = 0;
export const NO_FRIEND_RECHECK_MS = 10 * 60_000;

/** Test hook. */
export function resetFriendRoutesForTests(): void {
  noSharingFriendUntil = 0;
  friendsReadFor.clear();
}

const friendsReadFor = new Set<string>();

/**
 * The friends list read once a visit for a page that only marks who is a friend (the Map, a company): it is otherwise
 * read on the Friends page, and a student who opens the Map first would see their friends as strangers.
 */
export async function knowFriends(user: Pick<User, 'id'>): Promise<void> {
  if (!friendsAvailable(user) || friendsReadFor.has(user.id)) return;
  friendsReadFor.add(user.id);
  const r = await listFriends(user).catch(() => undefined);
  if (!r?.ok) friendsReadFor.delete(user.id);
}

/** The friends and what is pending either way, from the server; the list the tab reads is kept here too. */
export async function listFriends(
  user: Pick<User, 'id'>,
): Promise<FriendsResult<{ friends: Friend[]; pending: FriendInvite[] }>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends', {});
  if (!r.ok) return fail(r);
  await keepFriends(user.id, r.value.friends);
  return { ok: true, value: r.value };
}

/** Invite by email (a request when they are on Orbit, a sign-in link when not), or a link to copy with no email. */
export async function inviteFriend(user: Pick<User, 'id'>, email?: string) {
  if (!friendsAvailable(user)) return needsAccount();
  const e = email?.trim();
  if (e && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e))
    return { ok: false, reason: 'error', message: 'That is not an email address.' } as FriendsFail;
  const r = await callApi('/friends/invite', e ? { email: e } : {});
  if (!r.ok) return fail(r);
  return { ok: true as const, value: r.value };
}

/** Invite someone in the student's People by id: the server sends to the address it has for them. */
export async function invitePerson(user: Pick<User, 'id'>, personId: string) {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/invite', { personId });
  if (!r.ok) return fail(r);
  return { ok: true as const, value: r.value };
}

/** People on Orbit the student may know, and people in their People worth inviting (plan 37 follow-up). */
export async function suggestFriends(
  user: Pick<User, 'id'>,
  /** "Show more": how many of each list are already on screen; the answer is the batch after them */
  shown: { onOrbit?: number; toInvite?: number } = {},
): Promise<FriendsResult<FriendsSuggestResponse>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/suggest', {
    ...(shown.onOrbit ? { onOrbitShown: shown.onOrbit } : {}),
    ...(shown.toInvite ? { toInviteShown: shown.toInvite } : {}),
  });
  if (!r.ok) return fail(r);
  return { ok: true, value: r.value };
}

/** Someone on Orbit by name (among people with a tie to the student) or by exact address. */
export async function searchOrbit(
  user: Pick<User, 'id'>,
  q: string,
): Promise<FriendsResult<FriendSuggestion[]>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/search', { q });
  if (!r.ok) return fail(r);
  return { ok: true, value: r.value.results };
}

/** A friend request to someone on Orbit; they accept it from their Friends page. */
export async function requestFriend(user: Pick<User, 'id'>, userId: string) {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/request', { userId });
  if (!r.ok) return fail(r);
  return { ok: true as const, value: r.value };
}

/** The standing invite link for a group chat; `reset` ends the old one and makes a new one. */
export async function inviteLink(
  user: Pick<User, 'id'>,
  reset = false,
): Promise<FriendsResult<FriendsLinkResponse>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/link', reset ? { reset: true } : {});
  if (!r.ok) return fail(r);
  return { ok: true, value: r.value };
}

/** Accept a request or an invite code, sharing back in `mode` (the whole network, as for every new friend). */
export async function acceptFriend(
  user: Pick<User, 'id'>,
  by: { code?: string; friendshipId?: string },
  mode: FriendShareMode = 'all',
  companyDomains: string[] = [],
): Promise<FriendsResult<Friend>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/accept', { ...by, mode, companyDomains });
  if (!r.ok) return fail(r);
  noSharingFriendUntil = 0;
  await listFriends(user).catch(() => undefined);
  return { ok: true, value: r.value.friend };
}

export async function declineFriend(user: Pick<User, 'id'>, by: { code?: string; friendshipId?: string }) {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/decline', by);
  if (!r.ok) return fail(r);
  return { ok: true as const, value: r.value };
}

/**
 * End a friendship: visibility ends both ways at once, and the open asks between the two expire. Nothing of theirs
 * stays on this device either: the friend's row goes, and so does every route kept through them.
 */
export async function endFriendship(
  user: Pick<User, 'id'>,
  friendshipId: string,
  /** whose friendship it is, when the page has already taken their row down */
  friendUserId?: string,
) {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/end', { friendshipId });
  if (!r.ok) return fail(r);
  const row = await db.friends.get(friendshipId).catch(() => undefined);
  await db.friends.delete(friendshipId).catch(() => undefined);
  const left = await db.friends
    .where('ownerId')
    .equals(user.id)
    .toArray()
    .catch(() => [] as FriendRow[]);
  // by who is still a friend, so the routes go even when the row was never on this device
  forgetFriendPaths(
    new Set(left.filter((f) => f.userId !== (row?.userId ?? friendUserId)).map((f) => f.userId)),
  );
  await db.friendAsks
    .where('friendshipId')
    .equals(friendshipId)
    .modify((a) => {
      if (a.status === 'asked') a.status = 'expired';
    })
    .catch(() => undefined);
  return { ok: true as const, value: r.value };
}

/**
 * What the student shares: with one friend (`friendshipId`) or with everyone. The default for new friends is kept in
 * the settings row too, so the tab and the chat can say it without a call.
 */
export async function setShareMode(
  user: Pick<User, 'id'>,
  mode: FriendShareMode,
  opts: { friendshipId?: string; companyDomains?: string[] } = {},
) {
  if (!friendsAvailable(user)) return needsAccount();
  const companyDomains = (opts.companyDomains ?? []).map((d) => d.trim().toLowerCase()).filter(Boolean);
  const r = await callApi('/friends/settings', {
    ...(opts.friendshipId ? { friendshipId: opts.friendshipId } : {}),
    mode,
    companyDomains,
  });
  if (!r.ok) return fail(r);
  if (opts.friendshipId)
    await db.friends
      .update(opts.friendshipId, { myMode: mode, myCompanyDomains: companyDomains })
      .catch(() => 0);
  else {
    await db.settings
      .update(user.id, { friendShareMode: mode, friendShareDomains: companyDomains })
      .catch(() => 0);
    await db.friends
      .where('ownerId')
      .equals(user.id)
      .modify({ myMode: mode, myCompanyDomains: companyDomains })
      .catch(() => 0);
  }
  return { ok: true as const, value: r.value };
}

/**
 * The student's own projection, row for row as a friend (or the one friend named) sees it (plan 29 §A1), a page at a
 * time: the people the student is closest to first. `limit: 0` asks for the mode and the count alone.
 */
export async function previewShares(
  user: Pick<User, 'id'>,
  friendshipId?: string,
  page: { limit?: number; cursor?: string; q?: string; minScore?: number; maxScore?: number } = {},
) {
  if (!friendsAvailable(user)) return needsAccount();
  const q = page.q?.trim();
  const r = await callApi('/friends/preview', {
    ...(friendshipId ? { friendshipId } : {}),
    ...(page.limit !== undefined ? { limit: page.limit } : {}),
    ...(page.cursor ? { cursor: page.cursor } : {}),
    ...(q ? { q } : {}),
    ...(page.minScore !== undefined ? { minScore: page.minScore } : {}),
    ...(page.maxScore !== undefined ? { maxScore: page.maxScore } : {}),
  });
  if (!r.ok) return fail(r);
  return { ok: true as const, value: r.value };
}

/** What narrows a read of a friend's shared people: a company, words to search for, one person, the next page. */
export interface FriendSharesQuery {
  company?: string;
  /** a name, a company or a title: searched on the server over everyone the friend shares */
  q?: string;
  /** one shared person, by the friend's own id for them */
  personId?: string;
  /** only people the friend knows at least this well: 2 knows well, 3 close */
  minCloseness?: 2 | 3;
  cursor?: string;
}

/**
 * One friend's shared people, the ones they are closest to first, a page of 50: those at a company, those a search
 * finds, or one person by id. Never stored. A company may be given as a plain string, as it always could.
 */
export async function friendShares(
  user: Pick<User, 'id'>,
  friendUserId: string,
  query: string | FriendSharesQuery = {},
) {
  if (!friendsAvailable(user)) return needsAccount();
  const o = typeof query === 'string' ? { company: query } : query;
  const r = await callApi('/friends/shares', {
    friendUserId,
    ...(o.company ? { company: o.company } : {}),
    ...(o.q?.trim() ? { q: o.q.trim() } : {}),
    ...(o.personId ? { personId: o.personId } : {}),
    ...(o.minCloseness ? { minCloseness: o.minCloseness } : {}),
    ...(o.cursor ? { cursor: o.cursor } : {}),
  });
  if (!r.ok) return fail(r);
  return { ok: true as const, value: r.value };
}

/** Several people's networks searched as one, a page of 50, the closest first. Never stored. */
export async function groupNetwork(user: Pick<User, 'id'>, query: FriendNetworkRequest) {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/network', query);
  if (!r.ok) return fail(r);
  return { ok: true as const, value: r.value };
}

/**
 * Everyone any friend or fellow group member shares, searched at once by words for a title, a company and a school.
 * The student and the people they already have are never among them. Never stored.
 */
export async function findThroughFriends(
  user: Pick<User, 'id'>,
  query: FriendsFindRequest,
  opts: { signal?: AbortSignal } = {},
): Promise<FriendsResult<FriendsFindResponse>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/find', query, opts);
  if (!r.ok) return fail(r);
  return { ok: true as const, value: r.value };
}

/**
 * Hide a person from friends, or show them again (plan 29 §A1): a private person is never in the projection, and the
 * server drops their row the moment the flag lands. Local mode keeps the flag too, so it travels when an account comes.
 * The flag is kept as true or false, never removed: a flag that was only deleted never reached the server, so someone
 * shown again stayed hidden from every friend.
 */
export async function markPrivate(personId: string, on: boolean, now = new Date()): Promise<boolean> {
  const person = await db.people.get(personId);
  if (!person) return false;
  const n = await db.people.update(personId, { private: on, updatedAt: now.toISOString() });
  // only an account has a server to tell; a local student's network never leaves this browser
  if (n > 0 && isServerUser(person.userId)) queueChange('people', personId);
  return n > 0;
}

/**
 * The same for a row of the student's own preview, which names the person by the server's id: a person made in this
 * browser keeps an id of its own here (`p_<uuid>`), so the row is found by the uuid inside it.
 */
export async function markSharedPrivate(
  user: Pick<User, 'id'>,
  sharedPersonId: string,
  on: boolean,
): Promise<boolean> {
  if (await db.people.get(sharedPersonId)) return markPrivate(sharedPersonId, on);
  const row = await allPeople(user.id).then((all) =>
    all.find((p) => serverIdOf(p.id) === sharedPersonId.toLowerCase()),
  );
  return row ? markPrivate(row.id, on) : false;
}

async function keepAsks(ownerId: string, asks: FriendIntroAsk[]): Promise<void> {
  const at = stamp();
  const before = new Map(
    (await db.friendAsks.where('ownerId').equals(ownerId).toArray()).map((a) => [a.id, a]),
  );
  await db.transaction('rw', db.friendAsks, db.notifications, async () => {
    await db.friendAsks.where('ownerId').equals(ownerId).delete();
    await db.friendAsks.bulkPut(asks.map((a): FriendAskRow => ({ ...a, ownerId, pulledAt: at })));
    // the asker's side learns a friend forwarded (plan 29 §A4): one line, once, when the status turns
    for (const a of asks) {
      // a forward is said only of one that went: the friend's draft still waiting is not it
      if (a.askerUserId !== ownerId || a.status !== 'forwarded' || a.forwardSent === false) continue;
      const prev = before.get(a.id);
      if (prev && prev.status === 'forwarded' && prev.forwardSent !== false) continue;
      if (!prev && before.size === 0) continue;
      const friendFirst = a.friendName.split(/\s+/)[0] ?? a.friendName;
      const targetFirst = a.targetName.split(/\s+/)[0] ?? a.targetName;
      await db.notifications.add({
        id: newId('n'),
        userId: ownerId,
        kind: 'system',
        title: `${friendFirst} forwarded your note to ${targetFirst}.`,
        body: `When ${targetFirst} replies, the thank-you to ${friendFirst} is the next step.`,
        link: '/friends',
        createdAt: at,
      });
    }
  });
}

/** The asks the student made and the ones friends made of them; kept here for the tab. */
export async function listAsks(
  user: Pick<User, 'id'>,
): Promise<FriendsResult<{ asked: FriendIntroAsk[]; received: FriendIntroAsk[] }>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/asks', {});
  if (!r.ok) return fail(r);
  const v = r.value as { asked?: FriendIntroAsk[]; received?: FriendIntroAsk[] };
  const value = { asked: v.asked ?? [], received: v.received ?? [] };
  await keepAsks(user.id, [...value.asked, ...value.received]);
  return { ok: true, value };
}

/** An ask as it stands, and why it did not go on LinkedIn when it was meant to. */
export type AskResult = FriendsResult<FriendIntroAsk> & { notSent?: FriendAskNotSent };

/**
 * What became of an ask, in one line, for the toast and the chat: where it went (the friend's LinkedIn, or Orbit
 * alone and why), who it waits on, and that the person got nothing. Never "asked" with nowhere named.
 */
export function askSaid(
  a: Pick<FriendIntroAsk, 'friendName' | 'targetName' | 'targetCompany' | 'sent'>,
  notSent?: FriendAskNotSent,
): string {
  const f = a.friendName.split(/\s+/)[0] ?? a.friendName;
  const t = a.targetName.split(/\s+/)[0] ?? a.targetName;
  const whom = `${a.targetName}${a.targetCompany ? ` at ${a.targetCompany}` : ''}`;
  const tail = `It waits on ${f}; nothing was sent to ${t}.`;
  return a.sent
    ? `Asked ${f} on LinkedIn to introduce you to ${whom}. ${tail}`
    : `Asked ${f} to introduce you to ${whom}, in Orbit only${notSent ? `: ${askNotSentWhy(notSent, f)}` : ''}. ${f} sees it when they open Orbit. ${tail}`;
}

/**
 * Ask a friend for an intro to one of the people they share (plan 29 §A4): the note is the forwardable blurb in the
 * student's words, and it goes to the friend, never to the person. With `linkedin` (the press said so) it also goes
 * to the friend as the student's own LinkedIn message, when the two are connected there; otherwise it waits in Orbit
 * alone, where the friend sees it when they open the app.
 */
export async function askFriendForIntro(
  user: Pick<User, 'id'>,
  friendUserId: string,
  targetPersonId: string,
  note: string,
  opts: { linkedin?: boolean } = {},
): Promise<AskResult> {
  if (!friendsAvailable(user)) return needsAccount();
  const text = note.trim();
  if (!text)
    return { ok: false, reason: 'error', message: 'Write the note your friend would forward first.' };
  const r = await callApi('/friends/asks', {
    friendUserId,
    targetPersonId,
    note: text,
    ...(opts.linkedin ? { linkedin: true } : {}),
  });
  if (!r.ok) return fail(r);
  track('intro_asked', { through: 'friend' });
  return keepAsk(user, r.value as { ask: FriendIntroAsk; notSent?: FriendAskNotSent });
}

/** One of the student's own asks that waits in Orbit alone, sent to the friend on LinkedIn on this press. */
export async function sendAskOnLinkedIn(user: Pick<User, 'id'>, askId: string): Promise<AskResult> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/asks/send', { id: askId });
  if (!r.ok) return fail(r);
  return keepAsk(user, r.value);
}

async function keepAsk(
  user: Pick<User, 'id'>,
  got: { ask: FriendIntroAsk; notSent?: FriendAskNotSent },
): Promise<AskResult> {
  await db.friendAsks.put({ ...got.ask, ownerId: user.id, pulledAt: stamp() }).catch(() => undefined);
  return { ok: true, value: got.ask, ...(got.notSent ? { notSent: got.notSent } : {}) };
}

/**
 * Answer a friend's ask: `forward` makes the forward draft to the student's own contact, with the friend in cc, that
 * the student approves like any draft; `decline` closes it and owes no reason.
 */
export async function respondToAsk(
  user: Pick<User, 'id'>,
  askId: string,
  action: 'forward' | 'decline',
  body?: string,
): Promise<FriendsResult<{ ask: FriendIntroAsk; draft: ServerDraft | null }>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/asks/respond', { id: askId, action, ...(body ? { body } : {}) });
  if (!r.ok) return fail(r);
  await db.friendAsks.put({ ...r.value.ask, ownerId: user.id, pulledAt: stamp() }).catch(() => undefined);
  return { ok: true, value: r.value };
}

// ---- routes through friends (plan 29 §A5) ---------------------------------------------------------------------------

/** A route whose first hop is a friend on Orbit, as the Map, Reach and the company page draw it. */
export interface FriendRoute {
  pathId: string;
  /** `group`: a classmate from that school group who is not a friend ("Berkeley") */
  friend: { userId: string; name: string; first: string; group?: string };
  /**
   * The person reached: the student's own row when they have them (`personId`), else the friend's shared person,
   * with their public LinkedIn profile when the friend shares one. `sharedPersonId` is the friend's own id for
   * them either way: what an ask to the friend names.
   */
  target: {
    nodeId: string;
    name: string;
    first: string;
    personId?: string;
    sharedPersonId?: string;
    linkedinUrl?: string;
  };
  /** how well the friend knows them, as a chance (0.35, 0.6, 0.85) and in words */
  closeness: FriendCloseness;
  phrase: string;
  /** the chance the intro happens, 0 to 1 */
  p: number;
  band: WarmPath['band'];
  path: ServerPath;
}

const FRIEND_NODE = /^friend:(.+)$/;
const FRIEND_PERSON_NODE = /^friend_person:(.+)$/;

/** A path's friend hop, when its first hop is a friend (`via` on the hops, plan 29 §A4). */
export function friendRouteOf(p: ServerPath): FriendRoute | undefined {
  const first = p.nodes[1];
  const via = p.hops[0]?.via ?? p.hops[1]?.via;
  const m = first ? FRIEND_NODE.exec(first) : null;
  if (!m || !via || via.kind !== 'friend') return undefined;
  const last = p.nodes[p.nodes.length - 1]!;
  const targetName = p.names?.[last] ?? 'someone';
  const hop = p.hops[1];
  const knowP = hop?.p ?? 0.35;
  const closeness: FriendCloseness = knowP >= 0.8 ? 3 : knowP >= 0.55 ? 2 : 1;
  const first_ = (s: string) => s.split(/\s+/)[0] ?? s;
  const node = FRIEND_PERSON_NODE.exec(last)?.[1];
  // the friend's own row for the person, which an ask names: said on the hop, since two friends who share one
  // person stand on one node, and someone the student has themselves stands on the student's own row
  const shared = hop?.via?.personId ?? node;
  return {
    pathId: p.id,
    friend: {
      userId: via.userId,
      name: via.name,
      first: first_(via.name),
      ...(via.group ? { group: via.group } : {}),
    },
    target: {
      nodeId: last,
      name: targetName,
      first: first_(targetName),
      personId: node ? undefined : last,
      sharedPersonId: shared,
      ...(p.links?.[last] ? { linkedinUrl: p.links[last] } : {}),
    },
    closeness,
    phrase: hop?.phrase ?? closenessPhrase(closeness, first_(targetName)),
    p: p.p,
    band: p.band,
    path: p,
  };
}

/**
 * The routes through friends to a person or a company: the friends' shared people alone (/friends/routes), kept by
 * id for ask_for_intro. Empty without an account, without friends, or when nobody shares anyone there. It used to
 * run the whole route search (LinkedIn's mutuals, the student's graph) for every person and company opened; now a
 * student nobody shares with asks the server once, then not again for ten minutes.
 */
export async function friendRoutes(
  user: Pick<User, 'id'>,
  target: PathTarget,
  now = Date.now(),
): Promise<FriendRoute[]> {
  if (!friendsAvailable(user)) return [];
  // a LinkedIn address is not one of the student's people yet: nothing of a friend's can be joined to it
  const to =
    'personId' in target
      ? { personId: target.personId }
      : 'linkedinUrl' in target
        ? undefined
        : { company: target.company, ...(target.domain ? { domain: target.domain } : {}) };
  if (!to || now < noSharingFriendUntil) return [];
  const r = await callApi('/friends/routes', { target: to });
  if (!r.ok) return [];
  if (r.value.friends === 0) noSharingFriendUntil = now + NO_FRIEND_RECHECK_MS;
  keepPaths(r.value.paths, { targetPersonId: 'personId' in target ? target.personId : undefined }, now);
  const out: FriendRoute[] = [];
  for (const p of r.value.paths) {
    const fr = friendRouteOf(p);
    if (fr) out.push(fr);
  }
  return out.sort((a, b) => b.p - a.p);
}

// ---- school groups -----------------------------------------------------------------------------------------------

/** What joining a school group shares, said once for the sheet, the chat and the privacy page. */
export const GROUP_WHAT_CROSSES =
  'Members see the people you know: name, title, company and public LinkedIn profile. Never your emails, notes, messages or anyone you hid.';

/** The school groups as the student sees them: theirs first, with who is in each and what joining rests on. */
export async function listGroups(user: Pick<User, 'id'>): Promise<FriendsResult<SchoolGroup[]>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/groups', {});
  if (!r.ok) return fail(r);
  // kept for the Profile page (group reach, intros helped with); see engine/community.ts
  await db.kv.put({ key: `groups:standing:${user.id}`, value: r.value.standing }).catch(() => undefined);
  return { ok: true, value: r.value.groups };
}

/**
 * Join a school group: the server checks the student is at the school (a school address on the account, else the
 * Education on their own LinkedIn) and refuses in plain words when it cannot tell (`code`: needs_proof, not_listed,
 * unchecked). From then on classmates' people are routes like a friend's.
 */
export async function joinGroup(
  user: Pick<User, 'id'>,
  slug: SchoolGroupSlug,
): Promise<FriendsResult<SchoolGroup>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/groups/join', { slug });
  if (!r.ok) return fail(r);
  // classmates share with the student now: the next person or company opened asks the server again
  noSharingFriendUntil = 0;
  return { ok: true, value: r.value.group };
}

/**
 * Back from Google with a school address: whether it joined, and the groups as they now stand. From then on classmates'
 * people are routes, as after any join.
 */
export async function finishSchoolJoin(
  user: Pick<User, 'id'>,
  state: string,
): Promise<{ group?: SchoolGroupSlug; problem?: string; groups?: SchoolGroup[] }> {
  const r = await finishSchoolCheck(state);
  if (!r.problem) noSharingFriendUntil = 0;
  const list = await listGroups(user);
  return { ...r, ...(list.ok ? { groups: list.value } : {}) };
}

/** Leave: the members stop seeing the student's people and the student theirs, and the routes kept through them go. */
export async function leaveGroup(
  user: Pick<User, 'id'>,
  group: Pick<SchoolGroup, 'slug' | 'short'>,
): Promise<FriendsResult<SchoolGroup>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/groups/leave', { slug: group.slug });
  if (!r.ok) return fail(r);
  forgetGroupPaths(group.short);
  await db.friendAsks
    .where('ownerId')
    .equals(user.id)
    .modify((a) => {
      if (a.status === 'asked' && !a.friendshipId && a.group === group.short) a.status = 'expired';
    })
    .catch(() => undefined);
  return { ok: true, value: r.value.group };
}

/** Who is in a group the student joined, whoever shares the most first. */
export async function groupMembers(
  user: Pick<User, 'id'>,
  slug: SchoolGroupSlug,
): Promise<FriendsResult<{ members: SchoolGroupMember[]; self?: SchoolGroupMember; total: number }>> {
  if (!friendsAvailable(user)) return needsAccount();
  const r = await callApi('/friends/groups/members', { slug });
  if (!r.ok) return fail(r);
  return { ok: true, value: { members: r.value.members, self: r.value.self, total: r.value.total } };
}

export type {
  Friend,
  FriendIntroAsk,
  FriendInvite,
  FriendShare,
  FriendShareMode,
  FriendSuggestion,
  InviteSuggestion,
  SchoolGroup,
  SchoolGroupMember,
  SchoolGroupSlug,
};
