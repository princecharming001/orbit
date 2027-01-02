/**
 * Friends (plan 29 Part A, §A4): two Orbit users pool their networks as signal, never content.
 *   POST /friends/invite {email?}                → {code, link, status, invite}: a request to someone on Orbit, an
 *                                                  emailed sign-in link to someone not on it (when a mailer is set),
 *                                                  or a link to copy
 *   POST /friends/accept {code | friendshipId, mode, companyDomains?}
 *                                                → the friendship goes active; the acceptor's side shares in `mode`
 *   POST /friends/decline {code | friendshipId}
 *   POST /friends/end {friendshipId}             → visibility ends both ways in the same statement
 *   POST /friends/block {userId}                 → the same, for anyone: neither reads the other's bounties, asks, or
 *                                                  writes, and their bounty chats close (plan 52)
 *   POST /friends/unblock {userId}               → only by the one who blocked; the friendship does not come back
 *   GET|POST /friends                            → the friends with their counts and where each one's network stands
 *                                                  (ready, syncing, empty, not sharing), and what is pending either
 *                                                  way, each request with the other side's name and photo
 *   POST /friends/settings {friendshipId?, mode, companyDomains?}
 *                                                → what the student shares back, with one friend or with all
 *   GET|POST /friends/preview { friendshipId?, limit?, cursor?, q?, minScore?, maxScore? }
 *                                                → the student's own projection, row for row as a friend (or one
 *                                                  friend) sees it, a page at a time
 *   GET /friends/shares/:friendUserId?company=&q= → a friend's projection, paged, the people they are closest to
 *                                                  first (also POST /friends/shares {friendUserId, q?, personId?})
 *   POST /friends/network {friendUserIds, people, q, minCloseness}
 *                                                → several people's networks searched as one, friends or not
 *   POST /friends/find {titles?, companies?, schools?, limit?}
 *                                                → everyone any friend or classmate shares, searched at once by words
 *                                                  for a title, a company and a school (friends/find.ts)
 *   POST /friends/routes {target}                → the routes through friends to a person or a company, and nothing
 *                                                  else (paths/friendRoutes.ts)
 *   POST /friends/asks {friendUserId, targetPersonId, note, linkedin?}
 *                                                → an intro asked of the friend; the friend's next list shows it, and
 *                                                  with `linkedin` it goes to them as the asker's own LinkedIn
 *                                                  message when the two are connected there
 *   POST /friends/asks/:id/send (also POST /friends/asks/send {id})
 *                                                → an ask that waits in Orbit alone, sent to the friend on LinkedIn
 *   GET|POST /friends/asks                       → asked and received
 *   POST /friends/asks/:id/respond {action, body?} (also POST /friends/asks/respond {id, ...})
 *                                                → forward makes the forward_intro draft on the friend's side, cc the
 *                                                  asker; decline closes it
 * Every read of a friend's rows goes through orbit.friend_visible; every write checks the friendship. Rate limits:
 * 20 invites a day, 10 asks a day per friendship (counted from the rows, so they hold across isolates).
 *
 * Nothing here reads a friend's whole projection to answer a small question: the counts on the list are counted in
 * the database for every friend at once, a page is cut there, and one shared person is fetched by id.
 */
import { schoolShort } from '@orbit/core/drafts/phrasing';
import type {
  Friend,
  FriendAskNotSent,
  FriendAskRespondResponse,
  FriendAskResponse,
  FriendAsksResponse,
  FriendIntroAsk,
  FriendInvite,
  FriendNetworkResponse,
  FriendPreviewResponse,
  FriendRoutesResponse,
  FriendShareMode,
  FriendSharesResponse,
  FriendsAcceptResponse,
  FriendsFindResponse,
  FriendsInviteResponse,
  FriendsListResponse,
  FriendsSettingsResponse,
} from '@orbit/core/server/api';
import { normalizeEmail } from '@orbit/core/text/normalize';
import { schoolGroup } from '@orbit/core/text/schoolGroups';
import { started } from '../../_shared/behind.ts';
import { toServerDraft } from '../../_shared/compose/drafts.ts';
import { randomToken } from '../../_shared/crypto.ts';
import type { Db } from '../../_shared/db.ts';
import { friendInviteEmail } from '../../_shared/email/messages.ts';
import { drawnPicture } from '../../_shared/email/pictures.ts';
import { FIND_LIMIT, FIND_LIMIT_MAX, findThroughFriends } from '../../_shared/friends/find.ts';
import { forwardBody, forwardSubject } from '../../_shared/friends/forward.ts';
import { GROUP_MAX, groupNetwork } from '../../_shared/friends/groupNetwork.ts';
import { type InviteWords, inviteWords } from '../../_shared/friends/inviteWords.ts';
import { type AccountSync, importStage, networkState } from '../../_shared/friends/network.ts';
import {
  matchShares,
  modeIds,
  ownerPage,
  personKeys,
  publicShare,
  type SharingFriend,
  selfKeys,
  shareCounts,
  shareRefreshKey,
  sharesPage,
  sharingFriends,
} from '../../_shared/friends/shares.ts';
import { badRequest, HttpError, json } from '../../_shared/http.ts';
import { recordLinkedinSend } from '../../_shared/ingest/linkedin.ts';
import { loadSelf } from '../../_shared/ingest/util.ts';
import { findFriendRoutes } from '../../_shared/paths/friendRoutes.ts';
import { settleCard } from '../../_shared/replies/cards.ts';
import { iso } from '../../_shared/rows.ts';
import { rawMessage } from '../../_shared/sending/mime.ts';
import { gmailSend, linkedinSend } from '../../_shared/sending/transport.ts';
import { sourcesFor } from '../../_shared/sources/states.ts';
import type { Ctx, Route } from '../api.ts';
import { body, optUuid, text, UUID, uuid } from './body.ts';
import { closeClaimsBetween, noteIntroAsk, settleBountyForAsk } from './community.ts';

export const INVITES_PER_DAY = 20;
export const ASKS_PER_DAY_PER_FRIEND = 10;
/** A classmate in a school group who is not a friend is asked less: they did not choose the asker. */
export const ASKS_PER_DAY_PER_CLASSMATE = 3;
/** And the asker has this many such asks a day in all. */
export const ASKS_PER_DAY_TO_CLASSMATES = 10;
export const INVITE_DAYS = 14;
/** An ask nobody answered ends on its own after this many days (orbit.expire_friend_asks closes the row nightly). */
export const ASK_DAYS = 14;
export const SHARES_PAGE = 50;
/** The most rows one page of the student's own preview holds. */
export const PREVIEW_PAGE_MAX = 200;
const MODES: FriendShareMode[] = ['all', 'companies', 'none'];
const DAY_MS = 86_400_000;

const forbidden = () => new HttpError(403, 'forbidden', 'not a friend or a classmate who shares with you');

function modeOf(b: Record<string, unknown>, required = true): FriendShareMode | undefined {
  const m = b.mode;
  if (m === undefined && !required) return undefined;
  if (typeof m !== 'string' || !MODES.includes(m as FriendShareMode))
    throw badRequest('mode is all, companies or none');
  return m as FriendShareMode;
}

function domainsOf(b: Record<string, unknown>): string[] {
  const v = b.companyDomains;
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((d) => typeof d !== 'string')) throw badRequest('companyDomains is a list');
  return [...new Set((v as string[]).map((d) => d.trim().toLowerCase()).filter(Boolean))].slice(0, 50);
}

/** A 22 character code for the link: base64url of 16 random bytes, letters and digits only. */
function inviteCode(): string {
  let code = '';
  while (code.length < 22) code += randomToken(24).replace(/[^A-Za-z0-9]/g, '');
  return code.slice(0, 22);
}

export type UserLite = {
  id: string;
  email: string;
  full_name: string | null;
  first_name: string | null;
  school: string | null;
  grad_year: number | null;
  avatar_url: string | null;
  settings: Record<string, unknown>;
};

export async function userLite(db: Db, userId: string): Promise<UserLite> {
  const [u] = await db.sql<UserLite>`
    select id, email, full_name, first_name, school, grad_year, avatar_url, settings
      from orbit.users where id = ${userId}::uuid and deleted_at is null`;
  if (!u) throw new HttpError(401, 'unauthorized', 'sign in again');
  return { ...u, settings: u.settings ?? {} };
}

export const nameOf = (u: Pick<UserLite, 'full_name' | 'first_name' | 'email'>) =>
  u.full_name?.trim() || u.first_name?.trim() || u.email.split('@')[0]!;
const firstOf = (u: Pick<UserLite, 'full_name' | 'first_name' | 'email'>) =>
  u.first_name?.trim() || nameOf(u).split(/\s+/)[0]!;

/** The student's default for what they share with a new friend: everyone, unless they chose otherwise. */
function defaultMode(u: UserLite): { mode: FriendShareMode; domains: string[] } {
  const m = u.settings.friend_share_mode;
  const d = u.settings.friend_share_domains;
  return {
    mode: typeof m === 'string' && MODES.includes(m as FriendShareMode) ? (m as FriendShareMode) : 'all',
    domains: Array.isArray(d) ? (d as unknown[]).filter((x): x is string => typeof x === 'string') : [],
  };
}

async function enqueueRefresh(ctx: Ctx, userIds: string[]) {
  const q = ctx.services().queue;
  await Promise.all(
    [...new Set(userIds)].map((id) =>
      q
        .enqueue({
          kind: 'friend_shares_refresh',
          userId: id,
          payload: {},
          dedupeKey: shareRefreshKey(id, ctx.now()),
        })
        .catch(() => undefined),
    ),
  );
}

async function logAudit(ctx: Ctx, action: string, table: string, targetId: string, details: unknown) {
  await ctx.db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${ctx.userId!}::uuid, 'user', ${action}, ${table}, ${targetId}, ${details}::jsonb)`;
}

// ---- the list and its counts -------------------------------------------------------------------------------------

type FriendshipRow = {
  id: string;
  a: string;
  b: string;
  status: string;
  requested_by: string;
  created_at: Date | string;
  accepted_at: Date | string | null;
};

/** The student's target company names, lowercased, from their active goals (the "at your targets" count). */
async function targetNames(db: Db, userId: string): Promise<string[]> {
  const goals = await db.sql<{ targets: { organizations?: string[] } | null }>`
    select targets from orbit.goals where user_id = ${userId}::uuid and status = 'active' and deleted_at is null`;
  const out: string[] = [];
  for (const g of goals) for (const o of g.targets?.organizations ?? []) if (!out.includes(o)) out.push(o);
  return out;
}

type Links = { personId?: string; linkedinUrl?: string };

/**
 * Where each of these people's names leads: the student's own record of them (matched by their address), else their
 * LinkedIn. One statement for all of them.
 */
export async function friendLinks(
  db: Db,
  me: string,
  otherIds: readonly string[],
): Promise<Map<string, Links>> {
  const out = new Map<string, Links>();
  if (!otherIds.length) return out;
  const rows = await db.sql<{ other: string; person_id: string | null; linkedin_url: string | null }>`
    select u.id as other, mine.person_id, coalesce(mine.linkedin_url, theirs.linkedin_url, account.linkedin_url) as linkedin_url
      from orbit.users u
      left join lateral (
        select p.id::text as person_id, p.linkedin_url
          from orbit.person_identities pi
          join orbit.people p on p.id = pi.person_id and p.deleted_at is null and p.merged_into is null
         where pi.user_id = ${me}::uuid and pi.kind = 'email' and pi.value_norm = lower(u.email)
         order by p.updated_at desc limit 1) mine on true
      left join lateral (
        select p.linkedin_url from orbit.people p
         where p.user_id = u.id and p.is_self and p.deleted_at is null and p.linkedin_url is not null
         limit 1) theirs on true
      left join lateral (
        -- their connected LinkedIn: the member id its sync keeps opens their profile, as a slug does
        select 'https://www.linkedin.com/in/' || (a.sync_state->'linkedin'->>'selfMemberId') as linkedin_url
          from orbit.integration_accounts a
         where a.user_id = u.id and a.provider in ('linkedin', 'linkedin_extension') and a.status = 'active'
           and a.sync_state->'linkedin'->>'selfMemberId' like 'ACo%'
         order by a.provider limit 1) account on true
     where u.id = any(${[...otherIds]}::uuid[])`;
  for (const r of rows)
    out.set(r.other, {
      ...(r.person_id ? { personId: r.person_id } : {}),
      ...(r.linkedin_url ? { linkedinUrl: r.linkedin_url } : {}),
    });
  return out;
}

/** These users, by id (those that still exist). */
async function usersById(db: Db, ids: readonly string[]): Promise<Map<string, UserLite>> {
  if (!ids.length) return new Map();
  const rows = await db.sql<UserLite>`
    select id, email, full_name, first_name, school, grad_year, avatar_url, settings
      from orbit.users where id = any(${[...ids]}::uuid[]) and deleted_at is null`;
  return new Map(rows.map((u) => [u.id, { ...u, settings: u.settings ?? {} }]));
}

/**
 * The friends as the tab lists them, for any number of friendships in a fixed handful of statements: who they are,
 * what each side shares, the counts (counted in the database), whether an import of theirs still runs, and where
 * their names lead. It was six statements a friend, one of which read the friend's whole projection to count it.
 */
async function friendViews(
  db: Db,
  me: string,
  rows: readonly FriendshipRow[],
  targets: readonly string[],
  known?: { users: Map<string, UserLite>; links: Map<string, Links> },
): Promise<Friend[]> {
  if (!rows.length) return [];
  const otherOf = (f: FriendshipRow) => (f.a === me ? f.b : f.a);
  const others = rows.map(otherOf);
  const [users, links, settings, sharers] = await Promise.all([
    known?.users ?? usersById(db, others),
    known?.links ?? friendLinks(db, me, others),
    db.sql<{
      friendship_id: string;
      owner_user_id: string;
      mode: FriendShareMode;
      company_domains: string[] | null;
    }>`
      select friendship_id, owner_user_id, mode, company_domains from orbit.friend_share_settings
       where friendship_id = any(${rows.map((f) => f.id)}::uuid[])`,
    sharingFriends(db, me),
  ]);
  const setting = (friendshipId: string, owner: string) =>
    settings.find((x) => x.friendship_id === friendshipId && x.owner_user_id === owner);
  // a friend who is also in one of the student's school groups shares everyone with its members, the student among
  // them, whatever the friendship itself says
  const classmates = new Set(sharers.filter((x) => x.group && x.friendshipId).map((x) => x.userId));
  const friends: (SharingFriend & { row: FriendshipRow; other: UserLite })[] = [];
  for (const f of rows) {
    const other = users.get(otherOf(f));
    // an account that is gone has no friendship left to list
    if (!other) continue;
    const theirs = setting(f.id, other.id);
    const classmate = classmates.has(other.id);
    friends.push({
      row: f,
      other,
      friendshipId: f.id,
      userId: other.id,
      name: nameOf(other),
      firstName: firstOf(other),
      mode: classmate ? 'all' : (theirs?.mode ?? 'none'),
      domains: classmate ? [] : (theirs?.company_domains ?? []),
    });
  }
  // an import is only asked about when the answer could show: a friend who shares nothing reads "not sharing"
  const sharing = friends.filter((f) => f.mode !== 'none').map((f) => f.userId);
  const [counts, accounts] = await Promise.all([
    shareCounts(db, friends, targets),
    sharing.length
      ? db.sql<AccountSync & { user_id: string }>`
          select user_id, provider, status, sync_state from orbit.integration_accounts
           where user_id = any(${sharing}::uuid[]) and provider in ('google', 'linkedin', 'linkedin_extension')`
      : [],
  ]);
  const lower = [...new Set(targets.map((t) => t.trim().toLowerCase()))];
  return friends.map((friend): Friend => {
    const c = counts.get(friend.userId) ?? { visible: 0, close: 0, at: new Map<string, number>() };
    const mine = setting(friend.row.id, me);
    const importing = importStage(accounts.filter((a) => a.user_id === friend.userId));
    return {
      friendshipId: friend.row.id,
      userId: friend.userId,
      name: friend.name,
      school: friend.other.school,
      gradYear: friend.other.grad_year,
      avatarUrl: friend.other.avatar_url,
      shares: c.visible,
      close: c.close,
      atTargets: lower.reduce((n, t) => n + (c.at.get(t) ?? 0), 0),
      knowsAt: targets
        .map((company) => ({ company, count: c.at.get(company.trim().toLowerCase()) ?? 0 }))
        .filter((k) => k.count > 0),
      myMode: mine?.mode ?? 'none',
      myCompanyDomains: mine?.company_domains ?? [],
      since: iso(friend.row.accepted_at ?? friend.row.created_at)!,
      ...(links.get(friend.userId) ?? {}),
      network: networkState(friend.mode, c.visible, importing),
    };
  });
}

async function list(ctx: Ctx): Promise<Response> {
  const db = ctx.db;
  const me = ctx.userId!;
  // the invites that wait beside everything else: one line an address, whatever the table holds: the newest invite
  // to it (rows from before one-invite-an-address was enforced may still be there twice)
  const waiting = started(
    db.sql<{
      id: string;
      to_email: string | null;
      status: FriendInvite['status'];
      created_at: Date;
      emailed_at: Date | null;
    }>`
      select distinct on (to_email) id, to_email, status, created_at, emailed_at from orbit.friend_invites
       where from_user_id = ${me}::uuid and status = 'pending' and to_email is not null
         and expires_at > ${ctx.now()}::timestamptz
         and not exists (select 1 from orbit.users u where lower(u.email) = to_email and u.deleted_at is null)
       order by to_email, created_at desc`,
  );
  // the ones that went as a LinkedIn message: by name, since Orbit keeps no address on them
  const onLinkedIn = started(
    db.sql<{ id: string; person_id: string; name: string; photo_url: string | null; created_at: Date }>`
      select i.id, p.id as person_id, p.display_name as name, p.photo_url, i.created_at
        from orbit.friend_invites i
        join orbit.people p on p.id = i.to_person_id and p.user_id = i.from_user_id and p.deleted_at is null
       where i.from_user_id = ${me}::uuid and i.status = 'pending' and i.to_email is null
         and i.expires_at > ${ctx.now()}::timestamptz
       order by i.created_at`,
  );
  const [rows, targets] = await Promise.all([
    db.sql<FriendshipRow>`
      select id, a, b, status, requested_by, created_at, accepted_at from orbit.friendships
       where (a = ${me}::uuid or b = ${me}::uuid) and status in ('active', 'pending') order by created_at`,
    targetNames(db, me),
  ]);
  const others = rows.map((f) => (f.a === me ? f.b : f.a));
  const [users, links] = await Promise.all([usersById(db, others), friendLinks(db, me, others)]);
  const friends = await friendViews(
    db,
    me,
    rows.filter((f) => f.status === 'active'),
    targets,
    { users, links },
  );
  const pending: FriendInvite[] = [];
  for (const f of rows) {
    if (f.status !== 'pending') continue;
    // a request waiting on the student (Accept or Decline), or one they sent that waits on the other side: the
    // name and photo the suggestions already show for someone on Orbit, and where the name leads
    const otherId = f.a === me ? f.b : f.a;
    const other = users.get(otherId);
    if (!other) continue;
    pending.push({
      id: f.id,
      direction: f.requested_by !== me ? 'in' : 'out',
      email: null,
      name: nameOf(other),
      avatarUrl: other.avatar_url,
      ...(links.get(otherId) ?? {}),
      status: 'pending',
      createdAt: iso(f.created_at)!,
    });
  }
  const invites = [...(await waiting)];
  invites.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
  for (const i of invites)
    pending.push({
      id: i.id,
      direction: 'out',
      email: i.to_email,
      name: null,
      status: i.status,
      createdAt: iso(i.created_at)!,
      emailed: !!i.emailed_at,
    });
  for (const i of await onLinkedIn)
    pending.push({
      id: i.id,
      direction: 'out',
      email: null,
      name: i.name,
      avatarUrl: i.photo_url,
      personId: i.person_id,
      status: 'pending',
      createdAt: iso(i.created_at)!,
    });
  const out: FriendsListResponse = { friends, pending };
  return json(200, out);
}

// ---- invite, accept, decline, end -----------------------------------------------------------------------------------

interface MailLike {
  configured: boolean;
  send(m: {
    to: string;
    subject: string;
    text: string;
    html?: string;
  }): Promise<{ ok: boolean; error?: string }>;
}

/**
 * Email the invite, and say how it went. From the student's own Gmail first: a note from a friend's own address is
 * the one people open, and it needs nothing set up on Orbit's side. Orbit's own mailer is the fallback for a student
 * with no Gmail connected. `none` means nothing could send it at all; `failed` means something tried and it did not
 * go, and the student is told either way (an invite used to sit under "Requested" as if it had been sent).
 */
async function mailInvite(
  ctx: Ctx,
  u: UserLite,
  inviteId: string,
  to: string,
  link: string,
): Promise<{ via: 'gmail' | 'orbit' } | { via: null; why: 'none' | 'failed'; error?: string }> {
  // someone without a membership passes the link on themselves: Orbit sends no mail for them
  if (ctx.unpaid) return { via: null, why: 'none' };
  const s = ctx.services();
  const { subject, text, html } = friendInviteEmail({
    name: nameOf(u),
    firstName: firstOf(u),
    link,
    days: INVITE_DAYS,
    // the inviter is the only one shown: who they know is not for someone who has not accepted
    picture: await drawnPicture({ fetch: s.fetch, storage: s.env.pictureStore }, 'invite', {
      them: { name: nameOf(u), photoUrl: u.avatar_url },
    }),
  });
  let tried = false;
  let error: string | undefined;
  if (s.tokens) {
    const sent = await gmailSend(
      s,
      u.id,
      rawMessage({
        from: u.email,
        fromName: u.full_name ?? undefined,
        to,
        subject,
        body: text,
        html,
        draftId: `invite-${inviteId}`,
        date: ctx.now(),
      }),
      null,
    ).catch((e): { ok: false; error: string } => ({
      ok: false,
      error: e instanceof Error ? e.message : 'gmail',
    }));
    if (sent.ok) return { via: 'gmail' };
    // no Google account, or one that may not send: not a failure, Orbit's own mailer is next
    if (!['needs_reauth', 'google_unconfigured', 'no_account', 'token_error'].includes(sent.error)) {
      tried = true;
      error = `gmail ${sent.error}`;
    }
  }
  const mailer = (s as unknown as { mailer?: MailLike }).mailer;
  if (mailer?.configured) {
    tried = true;
    const r = await mailer.send({ to, subject, text, html }).catch(() => ({ ok: false, error: 'mailer' }));
    if (r.ok) return { via: 'orbit' };
    error = r.error ?? error;
  }
  return { via: null, why: tried ? 'failed' : 'none', error };
}

/**
 * A friend request from `from` to someone already on Orbit, with the sender's side set to share as they chose. A
 * request already waiting is renewed; an active or blocked friendship is refused. Returns the friendship id.
 */
export async function requestFriendship(db: Db, from: UserLite, otherId: string, now: Date): Promise<string> {
  const me = from.id;
  if (otherId === me) throw badRequest('that is you');
  const [lo, hi] = me < otherId ? [me, otherId] : [otherId, me];
  const [existing] = await db.sql<{ id: string; status: string }>`
    select id, status from orbit.friendships where a = ${lo}::uuid and b = ${hi}::uuid`;
  if (existing?.status === 'active') throw new HttpError(409, 'already_friends', 'you are already friends');
  if (existing?.status === 'blocked') throw new HttpError(409, 'blocked', 'that request cannot be sent');
  const [f] = existing
    ? await db.sql<{ id: string }>`
        update orbit.friendships set status = 'pending', requested_by = ${me}::uuid, created_at = ${now}::timestamptz,
               accepted_at = null, ended_at = null, ended_by = null
         where id = ${existing.id}::uuid returning id`
    : await db.sql<{ id: string }>`
        insert into orbit.friendships (a, b, status, requested_by, created_at)
        values (${lo}::uuid, ${hi}::uuid, 'pending', ${me}::uuid, ${now}::timestamptz) returning id`;
  const mine = defaultMode(from);
  await db.sql`
    insert into orbit.friend_share_settings (friendship_id, owner_user_id, mode, company_domains)
    values (${f!.id}::uuid, ${me}::uuid, ${mine.mode}, ${mine.domains}::text[])
    on conflict (friendship_id, owner_user_id) do update set mode = excluded.mode,
      company_domains = excluded.company_domains, updated_at = now()`;
  return f!.id;
}

async function invite(ctx: Ctx): Promise<Response> {
  const b = await body(ctx, true);
  const db = ctx.db;
  const me = ctx.userId!;
  const now = ctx.now();
  // an invite to someone in the student's own People goes to the address Orbit has for them (it never crosses to the
  // browser in the suggestions)
  const personId = optUuid(b, 'personId');
  const student = started(userLite(db, me));
  let personEmail: string | null = null;
  let personName: string | null = null;
  // an invite to one of the student's LinkedIn connections goes as a LinkedIn message from their own account; the
  // address Orbit has is the way only when there is no LinkedIn to send from, or LinkedIn refused the message
  let viaLinkedIn: { member: string; first: string; accountId: string } | undefined;
  if (personId) {
    const [p] = await db.sql<{
      primary_email: string | null;
      linkedin_member_id: string | null;
      first_name: string | null;
      display_name: string;
      account: string | null;
    }>`
      select primary_email, linkedin_member_id, first_name, display_name,
             (select external_account_id from orbit.integration_accounts
               where user_id = ${me}::uuid and provider = 'linkedin' and status = 'active'
                 and external_account_id is not null limit 1) as account
        from orbit.people
       where id = ${personId}::uuid and user_id = ${me}::uuid and deleted_at is null and not do_not_contact`;
    if (!p) throw new HttpError(404, 'not_found', 'no such person');
    personEmail = p.primary_email;
    personName = p.display_name;
    if (p.linkedin_member_id && p.account && !ctx.unpaid)
      viaLinkedIn = {
        member: p.linkedin_member_id,
        first: p.first_name || p.display_name.split(/\s+/)[0] || '',
        accountId: p.account,
      };
    else if (!personEmail) throw new HttpError(404, 'not_found', 'Orbit has no address or LinkedIn for them');
  }
  const rawEmail = personEmail ?? (typeof b.email === 'string' ? b.email : '');
  let email = rawEmail.trim() ? normalizeEmail(rawEmail.trim()) : null;
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw badRequest('that is not an email address');
  const u = await student;
  if (email && email === normalizeEmail(u.email)) throw badRequest('that is your own address');
  const [other] = email
    ? await db.sql<UserLite>`
        select id, email, full_name, first_name, school, grad_year, avatar_url, settings from orbit.users
         where lower(email) = ${email} and deleted_at is null`
    : [];
  // already on Orbit: a request they accept there, never a message
  if (other) viaLinkedIn = undefined;
  // One invite an address. A second tap of Invite (two went out a second apart, each its own line under Requested),
  // or the same address typed again next week, is the invite that is already waiting: the same link, no second
  // email. Only when the first email never went out is it tried again.
  type InviteRow = {
    id: string;
    code: string;
    created_at: Date;
    emailed_at: Date | null;
    to_person_id: string | null;
  };
  const linkedInTo = viaLinkedIn ? personId! : null;
  const waiting = async () =>
    email || linkedInTo
      ? (
          await db.sql<InviteRow>`
            select id, code, created_at, emailed_at, to_person_id from orbit.friend_invites
             where from_user_id = ${me}::uuid and status = 'pending' and expires_at > ${now}::timestamptz
               and (to_email = ${email} or to_person_id = ${linkedInTo}::uuid)
             order by created_at desc limit 1`
        )[0]
      : undefined;
  const linkOf = (code: string) => `${ctx.env.appUrl}/friends/join/${code}`;
  // written before the invite is kept, so one cut short while its words are being written leaves nothing "sent"
  const wordsFor = async (code: string) =>
    viaLinkedIn
      ? inviteWords(ctx.services(), {
          userId: me,
          personId: personId!,
          first: viaLinkedIn.first,
          link: linkOf(code),
        })
      : undefined;
  let words: InviteWords | undefined;
  let row = await waiting();
  let already = !!row;
  if (!row) {
    // an invite to them that ran out is closed first, so the one-waiting-invite rule lets the new one in
    if (email || linkedInTo)
      await db.sql`
        update orbit.friend_invites set status = 'expired', answered_at = ${now}::timestamptz
         where from_user_id = ${me}::uuid and status = 'pending' and expires_at <= ${now}::timestamptz
           and (to_email = ${email} or to_person_id = ${linkedInTo}::uuid)`;
    const [today] = await db.sql<{ n: number }>`
      select count(*)::int as n from orbit.friend_invites
       where from_user_id = ${me}::uuid and created_at > ${new Date(now.getTime() - DAY_MS)}::timestamptz`;
    if ((today?.n ?? 0) >= INVITES_PER_DAY)
      throw new HttpError(429, 'rate_limited', `at most ${INVITES_PER_DAY} invites a day`);
    const expires = new Date(now.getTime() + INVITE_DAYS * DAY_MS);
    const fresh = inviteCode();
    words = await wordsFor(fresh);
    // two requests at the same moment: the index lets one in, and the other finds the row it made
    [row] = await db.sql<InviteRow>`
      insert into orbit.friend_invites (from_user_id, to_email, to_person_id, code, status, created_at, expires_at)
      values (${me}::uuid, ${linkedInTo ? null : email}, ${linkedInTo}::uuid, ${fresh}, 'pending',
              ${now}::timestamptz, ${expires}::timestamptz)
      on conflict do nothing
      returning id, code, created_at, emailed_at, to_person_id`;
    if (!row) {
      row = await waiting();
      already = !!row;
      // those words carry the link of an invite that was not kept
      words = undefined;
    }
    if (!row) throw new HttpError(409, 'conflict', 'that invite is being sent already');
  }
  const code = row.code;
  const link = linkOf(code);
  let status: FriendsInviteResponse['status'] = 'link';
  let name: string | null = null;
  let via: FriendsInviteResponse['via'];
  let notSent: FriendsInviteResponse['notSent'];
  // a LinkedIn invite that is already waiting on them went out when it was made: never a second message
  if (viaLinkedIn && already && row.to_person_id) {
    status = 'linkedin';
    email = null;
  } else if (viaLinkedIn && !row.emailed_at) {
    // an invite kept for their address that never went out: it goes on LinkedIn now, open to whichever address they
    // sign in with
    words ??= await wordsFor(code);
    if (!row.to_person_id)
      await db.sql`update orbit.friend_invites set to_email = null, to_person_id = ${personId!}::uuid
                    where id = ${row.id}::uuid`;
    const sent = await linkedinSend(ctx.services(), {
      accountId: viaLinkedIn.accountId,
      attendeeId: viaLinkedIn.member,
      connected: true,
      text: words!.text,
    });
    if (sent.ok) {
      status = 'linkedin';
      email = null;
    } else if (email && !sent.ambiguous) {
      // LinkedIn refused it: their address is the way instead
      await db.sql`update orbit.friend_invites set to_email = ${email}, to_person_id = null
                    where id = ${row.id}::uuid`;
    } else {
      // nothing went out: the invite does not stay waiting on them
      await db.sql`update orbit.friend_invites set status = 'revoked' where id = ${row.id}::uuid`;
      throw new HttpError(
        502,
        'linkedin_send_failed',
        'LinkedIn did not send the invite. Try again in a moment.',
      );
    }
  }
  if (status === 'linkedin') name = personName;
  if (email) {
    if (other) {
      // already on Orbit: a request they accept, with the student's side already set to share
      await requestFriendship(db, u, other.id, now);
      status = 'requested';
      name = nameOf(other);
    } else if (row.emailed_at) {
      // it went out before: said, not sent again
      status = 'sent';
    } else {
      // claimed before the send, so a second request arriving while this one is out sends nothing
      const [mine] = await db.sql<{ id: string }>`
        update orbit.friend_invites set emailed_at = ${now}::timestamptz
         where id = ${row.id}::uuid and emailed_at is null returning id`;
      if (!mine) status = 'sent';
      else {
        const sent = await mailInvite(ctx, u, row.id, email, link);
        if (sent.via) {
          status = 'sent';
          via = sent.via;
          await db.sql`update orbit.friend_invites set emailed_via = ${sent.via} where id = ${row.id}::uuid`;
        } else {
          // nothing went: the claim is given back, so the next tap tries again
          await db.sql`update orbit.friend_invites set emailed_at = null where id = ${row.id}::uuid`;
          notSent = sent.why;
          await logAudit(ctx, 'friends.invite_not_sent', 'friend_invites', row.id, {
            why: sent.why,
            error: sent.error ?? null,
          });
        }
      }
    }
  }
  await logAudit(ctx, 'friends.invite', 'friend_invites', row.id, {
    status,
    byEmail: !!email,
    ...(already ? { already: true } : {}),
    ...(via ? { via } : {}),
    ...(status === 'linkedin' && words ? { words: words.by } : {}),
  });
  const out: FriendsInviteResponse = {
    code,
    link,
    status,
    ...(already ? { already: true } : {}),
    ...(via ? { via } : {}),
    ...(notSent ? { notSent } : {}),
    invite: {
      id: row.id,
      direction: 'out',
      email,
      name,
      status: 'pending',
      createdAt: iso(row.created_at)!,
      ...(email ? { emailed: status === 'sent' } : {}),
    },
  };
  return json(200, out);
}

/** The pending friendship a code or an id names, as seen by the student answering it. */
async function pendingFor(
  db: Db,
  me: string,
  b: Record<string, unknown>,
): Promise<{ friendshipId?: string; inviteId?: string; fromUserId: string }> {
  const friendshipId = optUuid(b, 'friendshipId');
  if (friendshipId) {
    const [f] = await db.sql<FriendshipRow>`
      select id, a, b, status, requested_by, created_at, accepted_at from orbit.friendships
       where id = ${friendshipId}::uuid and (a = ${me}::uuid or b = ${me}::uuid)`;
    if (f?.status !== 'pending') throw new HttpError(404, 'not_found', 'no such request');
    if (f.requested_by === me) throw badRequest('that is your own request');
    return { friendshipId: f.id, fromUserId: f.a === me ? f.b : f.a };
  }
  const code = typeof b.code === 'string' ? b.code.trim() : '';
  if (!code) throw badRequest('code or friendshipId is required');
  const [inv] = await db.sql<{
    id: string;
    from_user_id: string;
    to_email: string | null;
    status: string;
    expires_at: Date;
  }>`
    select id, from_user_id, to_email, status, expires_at from orbit.friend_invites where code = ${code}`;
  if (inv?.status !== 'pending' || new Date(inv.expires_at).getTime() < Date.now())
    throw new HttpError(404, 'not_found', 'no such request, or it has expired');
  if (inv.from_user_id === me) throw badRequest('that is your own invite');
  const [u] = await db.sql<{ email: string }>`select email from orbit.users where id = ${me}::uuid`;
  if (inv.to_email && u && normalizeEmail(u.email) !== inv.to_email)
    throw new HttpError(403, 'forbidden', 'that invite was sent to a different address');
  // the friendship this invite stands for, when the inviter already requested it
  const [lo, hi] = me < inv.from_user_id ? [me, inv.from_user_id] : [inv.from_user_id, me];
  const [f] = await db.sql<{ id: string; status: string }>`
    select id, status from orbit.friendships where a = ${lo}::uuid and b = ${hi}::uuid`;
  return {
    friendshipId: f?.status === 'pending' ? f.id : undefined,
    inviteId: inv.id,
    fromUserId: inv.from_user_id,
  };
}

async function accept(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const db = ctx.db;
  const me = ctx.userId!;
  const now = ctx.now();
  const mode = modeOf(b)!;
  const domains = domainsOf(b);
  const p = await pendingFor(db, me, b);
  const inviter = await userLite(db, p.fromUserId);
  const theirs = defaultMode(inviter);
  const [lo, hi] = me < p.fromUserId ? [me, p.fromUserId] : [p.fromUserId, me];
  const friendshipId = await db.begin(async (tx) => {
    let id = p.friendshipId;
    if (id) {
      // still waiting, inside the transaction: a request withdrawn or ended a moment ago is not brought back
      const still = await tx.sql<{ id: string }>`
        update orbit.friendships set status = 'active', accepted_at = ${now}::timestamptz
         where id = ${id}::uuid and status = 'pending' returning id`;
      if (!still.length) throw new HttpError(404, 'not_found', 'no such request, or it was withdrawn');
    } else {
      const [existing] = await tx.sql<{ id: string; status: string }>`
        select id, status from orbit.friendships where a = ${lo}::uuid and b = ${hi}::uuid`;
      if (existing?.status === 'active')
        throw new HttpError(409, 'already_friends', 'you are already friends');
      if (existing?.status === 'blocked')
        throw new HttpError(409, 'blocked', 'that request cannot be accepted');
      const [f] = existing
        ? await tx.sql<{ id: string }>`
            update orbit.friendships set status = 'active', requested_by = ${p.fromUserId}::uuid,
                   accepted_at = ${now}::timestamptz, ended_at = null, ended_by = null
             where id = ${existing.id}::uuid returning id`
        : await tx.sql<{ id: string }>`
            insert into orbit.friendships (a, b, status, requested_by, created_at, accepted_at)
            values (${lo}::uuid, ${hi}::uuid, 'active', ${p.fromUserId}::uuid, ${now}::timestamptz, ${now}::timestamptz)
            returning id`;
      id = f!.id;
    }
    // the inviter's side: what they share by default, unless they set it on this friendship already
    await tx.sql`
      insert into orbit.friend_share_settings (friendship_id, owner_user_id, mode, company_domains)
      values (${id}::uuid, ${p.fromUserId}::uuid, ${theirs.mode}, ${theirs.domains}::text[])
      on conflict (friendship_id, owner_user_id) do nothing`;
    await tx.sql`
      insert into orbit.friend_share_settings (friendship_id, owner_user_id, mode, company_domains)
      values (${id}::uuid, ${me}::uuid, ${mode}, ${domains}::text[])
      on conflict (friendship_id, owner_user_id) do update set mode = excluded.mode,
        company_domains = excluded.company_domains, updated_at = now()`;
    // an invite sent to one person (an email, a LinkedIn message) is theirs and closes; a link shared in a group chat stays open for the next friend until it
    // expires or the student resets it
    if (p.inviteId)
      await tx.sql`update orbit.friend_invites set status = 'accepted', answered_at = ${now}::timestamptz
                     where id = ${p.inviteId}::uuid
                       and (to_email is not null or to_person_id is not null)`;
    return id;
  });
  const [[f], targets] = await Promise.all([
    db.sql<FriendshipRow>`
      select id, a, b, status, requested_by, created_at, accepted_at from orbit.friendships where id = ${friendshipId}::uuid`,
    targetNames(db, me),
    enqueueRefresh(ctx, [me, p.fromUserId]),
    logAudit(ctx, 'friends.accept', 'friendships', friendshipId, { mode }),
  ]);
  const [friend] = await friendViews(db, me, [f!], targets);
  const out: FriendsAcceptResponse = { friend: friend! };
  return json(200, out);
}

async function decline(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const db = ctx.db;
  const me = ctx.userId!;
  const now = ctx.now();
  const p = await pendingFor(db, me, b);
  await db.begin(async (tx) => {
    // a declined request leaves no row behind: a later invite starts clean
    if (p.friendshipId) await tx.sql`delete from orbit.friendships where id = ${p.friendshipId}::uuid`;
    if (p.inviteId)
      await tx.sql`update orbit.friend_invites set status = 'declined', answered_at = ${now}::timestamptz where id = ${p.inviteId}::uuid`;
  });
  await logAudit(ctx, 'friends.decline', 'friendships', p.friendshipId ?? p.inviteId ?? '', {});
  return json(200, { ok: true });
}

async function end(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const db = ctx.db;
  const me = ctx.userId!;
  const now = ctx.now();
  const friendshipId = uuid(b, 'friendshipId');
  const rows = await db.begin(async (tx) => {
    const r = await tx.sql<{ id: string }>`
      update orbit.friendships set status = 'ended', ended_at = ${now}::timestamptz, ended_by = ${me}::uuid
       where id = ${friendshipId}::uuid and (a = ${me}::uuid or b = ${me}::uuid) and status in ('active', 'pending')
       returning id`;
    if (r.length)
      await tx.sql`
        update orbit.friend_intro_asks set status = 'expired', answered_at = ${now}::timestamptz
         where friendship_id = ${friendshipId}::uuid and status = 'asked'`;
    return r;
  });
  if (!rows.length) throw new HttpError(404, 'not_found', 'no such friend');
  await logAudit(ctx, 'friends.end', 'friendships', friendshipId, {});
  return json(200, { ok: true });
}

/** Blocks someone, a friend or not: whatever the two had ends, and stays ended until the one who blocked undoes it. */
async function block(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const me = ctx.userId!;
  const now = ctx.now();
  const other = uuid(b, 'userId').toLowerCase();
  if (other === me) throw badRequest('that is you');
  const [lo, hi] = me < other ? [me, other] : [other, me];
  const id = await ctx.db.begin(async (tx) => {
    const [there] = await tx.sql`
      select 1 from orbit.users where id = ${other}::uuid and deleted_at is null`;
    if (!there) throw new HttpError(404, 'not_found', 'no such person');
    // each side's block is its own, so undoing one leaves the other
    const [f] = await tx.sql<{ id: string }>`
      insert into orbit.friendships as f
        (a, b, status, requested_by, created_at, ended_at, ended_by, a_blocked, b_blocked)
      values (${lo}::uuid, ${hi}::uuid, 'blocked', ${me}::uuid, ${now}::timestamptz, ${now}::timestamptz, ${me}::uuid,
              ${me === lo}::boolean, ${me === hi}::boolean)
      on conflict (a, b) do update set status = 'blocked', ended_at = excluded.ended_at, ended_by = excluded.ended_by,
             a_blocked = f.a_blocked or excluded.a_blocked, b_blocked = f.b_blocked or excluded.b_blocked
       where f.status <> 'blocked' or (excluded.a_blocked and not f.a_blocked)
          or (excluded.b_blocked and not f.b_blocked)
      returning id`;
    if (!f) return undefined;
    await tx.sql`
      update orbit.friend_intro_asks set status = 'expired', answered_at = ${now}::timestamptz
       where status = 'asked' and ((asker_user_id = ${me}::uuid and friend_user_id = ${other}::uuid)
                                or (asker_user_id = ${other}::uuid and friend_user_id = ${me}::uuid))`;
    await closeClaimsBetween(tx, me, other, now);
    return f.id;
  });
  if (id) await logAudit(ctx, 'friends.block', 'friendships', id, {});
  return json(200, { ok: true });
}

async function unblock(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const me = ctx.userId!;
  const other = uuid(b, 'userId').toLowerCase();
  const [f] = await ctx.db.sql<{ id: string }>`
    update orbit.friendships
       set a_blocked = a_blocked and a <> ${me}::uuid, b_blocked = b_blocked and b <> ${me}::uuid,
           status = case when (a = ${me}::uuid and b_blocked) or (b = ${me}::uuid and a_blocked)
                         then 'blocked' else 'ended' end,
           ended_by = case when (a = ${me}::uuid and b_blocked) or (b = ${me}::uuid and a_blocked)
                           then ${other}::uuid else ${me}::uuid end,
           ended_at = ${ctx.now()}::timestamptz
     where a = least(${me}::uuid, ${other}::uuid) and b = greatest(${me}::uuid, ${other}::uuid)
       and status = 'blocked' and ((a = ${me}::uuid and a_blocked) or (b = ${me}::uuid and b_blocked)) returning id`;
  if (!f) throw new HttpError(404, 'not_found', 'you have not blocked them');
  await logAudit(ctx, 'friends.unblock', 'friendships', f.id, {});
  return json(200, { ok: true });
}

// ---- what the student shares ---------------------------------------------------------------------------------------

/** The student's own side as a friend reads it: their projection under a mode. */
const ownSide = (me: string, mode: FriendShareMode, domains: string[]): SharingFriend => ({
  friendshipId: '',
  userId: me,
  name: '',
  firstName: '',
  mode,
  domains,
});

async function settings(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const db = ctx.db;
  const me = ctx.userId!;
  const mode = modeOf(b)!;
  const domains = domainsOf(b);
  const friendshipId = optUuid(b, 'friendshipId');
  if (friendshipId) {
    const r = await db.sql<{ id: string }>`
      update orbit.friend_share_settings set mode = ${mode}, company_domains = ${domains}::text[], updated_at = now()
       where friendship_id = ${friendshipId}::uuid and owner_user_id = ${me}::uuid
         and exists (select 1 from orbit.friendships f where f.id = ${friendshipId}::uuid and f.status = 'active'
                       and (f.a = ${me}::uuid or f.b = ${me}::uuid))
       returning friendship_id as id`;
    if (!r.length) throw new HttpError(404, 'not_found', 'no such friend');
  } else {
    await db.sql`
      update orbit.friend_share_settings set mode = ${mode}, company_domains = ${domains}::text[], updated_at = now()
       where owner_user_id = ${me}::uuid`;
    await db.sql`
      update orbit.users set settings = settings || jsonb_build_object('friend_share_mode', ${mode}::text,
                                                                        'friend_share_domains', ${JSON.stringify(domains)}::jsonb)
       where id = ${me}::uuid`;
  }
  const [shared] = await Promise.all([
    sharesPage(db, ownSide(me, mode, domains), { limit: 0 }),
    enqueueRefresh(ctx, [me]),
    logAudit(ctx, 'friends.settings', 'friend_share_settings', friendshipId ?? me, { mode, domains }),
  ]);
  const out: FriendsSettingsResponse = { mode, companyDomains: domains, shares: shared.total };
  return json(200, out);
}

async function preview(ctx: Ctx): Promise<Response> {
  const db = ctx.db;
  const me = ctx.userId!;
  const b = ctx.req.method === 'POST' ? await body(ctx, true) : {};
  const friendshipId = optUuid(b, 'friendshipId') ?? ctx.url.searchParams.get('friendshipId') ?? undefined;
  const u = await userLite(db, me);
  let mine = defaultMode(u);
  // one friend's view: what this student shares with that friend alone (plan 29 §A1, "See exactly what Ana sees")
  if (friendshipId) {
    if (!/^[0-9a-f-]{36}$/i.test(friendshipId)) throw badRequest('friendshipId must be a uuid');
    const [own] = await db.sql<{ mode: FriendShareMode; company_domains: string[] }>`
      select mode, company_domains from orbit.friend_share_settings
       where friendship_id = ${friendshipId}::uuid and owner_user_id = ${me}::uuid`;
    if (!own) throw forbidden();
    mine = { mode: own.mode, domains: own.company_domains ?? [] };
  }
  // a page at a time, the people the student is closest to first; `limit: 0` is the mode and the count alone
  const asked = Number(b.limit ?? ctx.url.searchParams.get('limit') ?? PREVIEW_PAGE_MAX);
  const limit = Number.isFinite(asked)
    ? Math.max(0, Math.min(PREVIEW_PAGE_MAX, Math.floor(asked)))
    : PREVIEW_PAGE_MAX;
  const cursor = ctx.url.searchParams.get('cursor') ?? (typeof b.cursor === 'string' ? b.cursor : null);
  const offset = cursor && /^c\d+$/.test(cursor) ? Number(cursor.slice(1)) : 0;
  // a name, a company or a title: searched over everyone the friend sees, and `total` then counts the matches
  const q = (ctx.url.searchParams.get('q') ?? (typeof b.q === 'string' ? b.q : '')).trim().slice(0, 120);
  // how close, 0 to 100: a range over everyone the friend sees, and `total` then counts who is in it
  const bound = (key: 'minScore' | 'maxScore') => {
    const raw = ctx.url.searchParams.get(key) ?? b[key];
    const n = raw === undefined || raw === null || raw === '' ? Number.NaN : Number(raw);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : undefined;
  };
  const minScore = bound('minScore');
  const maxScore = bound('maxScore');
  const side = ownSide(me, mine.mode, mine.domains);
  const page = await ownerPage(db, me, await modeIds(db, side), {
    limit,
    offset,
    scored: true,
    ...(q ? { q } : {}),
    ...(minScore !== undefined ? { minScore } : {}),
    ...(maxScore !== undefined ? { maxScore } : {}),
  });
  const out: FriendPreviewResponse = {
    mode: mine.mode,
    companyDomains: mine.domains,
    // the score is the owner's own to read; a friend's read (publicShare alone) never carries it
    shares: page.rows.map((r) => ({ ...publicShare(r), score: Number(r.score) })),
    total: page.total,
    nextCursor: limit > 0 && offset + limit < page.total ? `c${offset + limit}` : null,
  };
  return json(200, out);
}

// ---- a friend's shares -----------------------------------------------------------------------------------------------

async function friendFor(db: Db, me: string, friendUserId: string): Promise<SharingFriend> {
  // both must say yes
  const [[v], sharers] = await Promise.all([
    db.sql<{ v: boolean }>`select orbit.friend_visible(${me}::uuid, ${friendUserId}::uuid) as v`,
    sharingFriends(db, me),
  ]);
  if (!v?.v) throw forbidden();
  const f = sharers.find((x) => x.userId === friendUserId);
  if (!f) throw forbidden();
  return f;
}

async function shares(ctx: Ctx, friendUserId: string, b: Record<string, unknown> = {}): Promise<Response> {
  const db = ctx.db;
  const me = ctx.userId!;
  const param = (name: string) =>
    (ctx.url.searchParams.get(name) ?? (typeof b[name] === 'string' ? (b[name] as string) : '')).trim();
  const company = param('company');
  // a name, a company or a title: the search runs over everyone the friend shares, never over one page of them
  const q = param('q').slice(0, 120);
  const personId = param('personId');
  if (personId && !/^[0-9a-f-]{36}$/i.test(personId)) throw badRequest('personId must be a uuid');
  // how well the friend knows them, at least: 2 (knows well) or 3 (close); anything else is everyone
  const least = Number(ctx.url.searchParams.get('minCloseness') ?? b.minCloseness);
  const cursor = param('cursor') || null;
  const offset = cursor && /^c\d+$/.test(cursor) ? Number(cursor.slice(1)) : 0;
  // the first page of everyone they share is what the ask card opens on: it says where an ask would go
  const opening = !company && !q && !personId && !offset;
  const [friend, targets, self, reach] = await Promise.all([
    friendFor(db, me, friendUserId),
    targetNames(db, me),
    selfKeys(db, me),
    opening ? askReach(db, me, friendUserId) : undefined,
  ]);
  const page = await sharesPage(db, friend, {
    ...(company ? { company } : {}),
    ...(q ? { q } : {}),
    ...(personId ? { personIds: [personId] } : {}),
    ...(least === 2 || least === 3 ? { minCloseness: least } : {}),
    // the student is among their friend's people too: nobody to look up or be introduced to
    without: self,
    // among people the friend knows equally well, those where the student wants to be come first
    first: targets,
    offset,
    limit: SHARES_PAGE,
  });
  const out: FriendSharesResponse = {
    friendUserId,
    shares: page.rows.map(publicShare),
    total: page.total,
    nextCursor: offset + SHARES_PAGE < page.total ? `c${offset + SHARES_PAGE}` : null,
    ...(reach ? (reach.ok ? { linkedin: true } : { linkedin: false, notOnLinkedin: reach.why }) : {}),
  };
  return json(200, out);
}

async function sharesFlat(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  return shares(ctx, uuid(b, 'friendUserId'), b);
}

/** Several people's networks searched as one (friends/groupNetwork.ts): friends who share, and the student's own people. */
async function network(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const db = ctx.db;
  const me = ctx.userId!;
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const id = (v: unknown, name: string): string => {
    if (typeof v !== 'string' || !UUID.test(v)) throw badRequest(`${name} must be a uuid`);
    return v.toLowerCase();
  };
  const friendIds = [...new Set(list(b.friendUserIds).map((v) => id(v, 'friendUserIds')))];
  const people = new Map(
    list(b.people).map((v) => {
      const p = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
      const mutualIds = list(p.mutualIds)
        .filter((x): x is string => typeof x === 'string' && UUID.test(x))
        .slice(0, 500);
      const personId = id(p.personId, 'personId');
      return [personId, { personId, mutualIds }] as const;
    }),
  );
  const picked = friendIds.length + people.size;
  if (!picked) throw badRequest('pick someone to search');
  if (picked > GROUP_MAX) throw badRequest(`at most ${GROUP_MAX} people at once`);
  const q = typeof b.q === 'string' ? b.q.trim().slice(0, 120) : '';
  const least = Number(b.minCloseness);
  const offset = typeof b.cursor === 'string' && /^c\d{1,9}$/.test(b.cursor) ? Number(b.cursor.slice(1)) : 0;
  const [sharers, first, sources, ...keys] = await Promise.all([
    sharingFriends(db, me),
    targetNames(db, me),
    sourcesFor(db, me, ctx.offered),
    // the student is among everyone's people, and the picked are among each other's: none of them is a result
    selfKeys(db, me),
    ...friendIds.map((f) => selfKeys(db, f)),
    ...[...people.keys()].map((p) => personKeys(db, me, p)),
  ]);
  const byId = new Map(sharers.map((f) => [f.userId, f]));
  const friends = friendIds.map((f) => {
    const s = byId.get(f);
    if (!s) throw forbidden();
    return s;
  });
  const page = await groupNetwork(db, me, {
    friends,
    people: [...people.values()],
    ...(q ? { q } : {}),
    ...(least === 2 || least === 3 ? { minCloseness: least } : {}),
    without: {
      members: keys.flatMap((k) => k.members),
      slugs: keys.flatMap((k) => k.slugs),
      emailHashes: keys.flatMap((k) => k.emailHashes),
    },
    first,
    offset,
    limit: SHARES_PAGE,
    now: ctx.now(),
    sources,
  });
  const out: FriendNetworkResponse = {
    ...page,
    nextCursor: offset + SHARES_PAGE < page.total ? `c${offset + SHARES_PAGE}` : null,
  };
  return json(200, out);
}

const FIND_TERMS_MAX = 24;

/** One list of words for /friends/find: each 2 to 60 characters once trimmed, a repeat counted once. */
function findTerms(b: Record<string, unknown>, key: string): string[] {
  const v = b[key];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string'))
    throw badRequest(`${key} is a list of words`);
  if (v.length > FIND_TERMS_MAX) throw badRequest(`${key} holds at most ${FIND_TERMS_MAX} words`);
  const terms = (v as string[]).map((x) => x.trim().toLowerCase());
  if (terms.some((x) => x.length < 2 || x.length > 60 || x.includes('\0')))
    throw badRequest(`each of ${key} is 2 to 60 characters`);
  return [...new Set(terms)];
}

/** Everyone any friend or fellow group member shares with the student, by words (friends/find.ts). */
async function find(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const titles = findTerms(b, 'titles');
  const companies = findTerms(b, 'companies');
  const schools = findTerms(b, 'schools');
  if (!titles.length && !companies.length && !schools.length)
    throw badRequest('name a title, a company or a school');
  const asked = typeof b.limit === 'number' && Number.isFinite(b.limit) ? Math.floor(b.limit) : FIND_LIMIT;
  const src = await sourcesFor(ctx.db, ctx.userId!, ctx.offered);
  const out: FriendsFindResponse = await findThroughFriends(ctx.db, ctx.userId!, {
    titles,
    companies,
    schools,
    limit: Math.max(1, Math.min(FIND_LIMIT_MAX, asked)),
    hidden: src.hidden,
  });
  return json(200, out);
}

/** The routes through friends to one of the student's people or to a company (paths/friendRoutes.ts). */
async function routes(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const t = (b.target ?? {}) as Record<string, unknown>;
  const target =
    typeof t.personId === 'string'
      ? { personId: uuid(t, 'personId') }
      : typeof t.company === 'string' && t.company.trim()
        ? {
            company: t.company.trim().slice(0, 200),
            ...(typeof t.domain === 'string' && t.domain.trim()
              ? { domain: t.domain.trim().toLowerCase() }
              : {}),
          }
        : undefined;
  if (!target) throw badRequest('target needs personId or company');
  const src = await sourcesFor(ctx.db, ctx.userId!, ctx.offered);
  const out: FriendRoutesResponse = await findFriendRoutes(ctx.db, ctx.userId!, target, ctx.now(), src);
  return json(200, out);
}

// ---- asks --------------------------------------------------------------------------------------------------------------

type AskRow = {
  id: string;
  friendship_id: string | null;
  group_slug: string | null;
  asker_user_id: string;
  friend_user_id: string;
  target_person_id: string;
  asker_person_id: string | null;
  note: string;
  status: FriendIntroAsk['status'];
  created_at: Date | string;
  answered_at: Date | string | null;
  forwarded_message_id: string | null;
  sent_channel: 'linkedin' | null;
  sent_at: Date | string | null;
};

/**
 * Asks as both sides read them, for any number of asks in two statements (it was three an ask): the two students'
 * names, and the target as the friend's own row says, never more than the projection would: a name, a
 * company and a photo.
 */
async function askViews(db: Db, rows: readonly AskRow[]): Promise<FriendIntroAsk[]> {
  if (!rows.length) return [];
  const forwards = rows.flatMap((r) => (r.forwarded_message_id ? [r.forwarded_message_id] : []));
  const [users, targets, drafts] = await Promise.all([
    usersById(db, [...new Set(rows.flatMap((r) => [r.asker_user_id, r.friend_user_id]))]),
    db.sql<{
      id: string;
      display_name: string;
      photo_url: string | null;
      org_raw: string | null;
      org_name: string | null;
    }>`
      select p.id, p.display_name, p.photo_url, p.org_raw, o.name as org_name from orbit.people p
        left join orbit.organizations o on o.id = p.org_id
       where p.id = any(${[...new Set(rows.map((r) => r.target_person_id))]}::uuid[])`,
    // a forward is a draft the friend still has to send: "forwarded" is said only of one that went
    forwards.length
      ? db.sql<{ id: string }>`
          select id from orbit.drafts where id = any(${forwards}::uuid[]) and status = 'sent'`
      : Promise.resolve([]),
  ]);
  const target = new Map(targets.map((t) => [t.id, t]));
  const went = new Set(drafts.map((d) => d.id));
  const name = (id: string) => {
    const u = users.get(id);
    return u ? nameOf(u) : 'Someone';
  };
  return rows.map((r): FriendIntroAsk => {
    const t = target.get(r.target_person_id);
    return {
      id: r.id,
      friendshipId: r.friendship_id ?? '',
      ...(!r.friendship_id && schoolGroup(r.group_slug) ? { group: schoolGroup(r.group_slug)!.short } : {}),
      askerUserId: r.asker_user_id,
      askerName: name(r.asker_user_id),
      friendUserId: r.friend_user_id,
      friendName: name(r.friend_user_id),
      targetPersonId: r.target_person_id,
      targetName: t?.display_name ?? 'Someone',
      targetCompany: t?.org_name ?? t?.org_raw ?? null,
      targetPhotoUrl: t?.photo_url ?? null,
      askerPersonId: r.asker_person_id,
      note: r.note,
      status: r.status,
      createdAt: iso(r.created_at)!,
      answeredAt: iso(r.answered_at),
      forwardedDraftId: r.forwarded_message_id,
      ...(r.sent_channel && r.sent_at ? { sent: { channel: r.sent_channel, at: iso(r.sent_at)! } } : {}),
      ...(r.status === 'forwarded'
        ? { forwardSent: !r.forwarded_message_id || went.has(r.forwarded_message_id) }
        : {}),
    };
  });
}

async function askView(db: Db, r: AskRow): Promise<FriendIntroAsk> {
  return (await askViews(db, [r]))[0]!;
}

export const ASK_COLUMNS =
  'id, friendship_id, group_slug, asker_user_id, friend_user_id, target_person_id, asker_person_id, note, status, created_at, answered_at, forwarded_message_id, sent_channel, sent_at';

/**
 * An ask as it stands now. One that waited past its time reads as expired from that moment, whether or not the
 * nightly sweep has closed its row yet: reading the lists writes nothing.
 */
function askNow(r: AskRow, now: Date): AskRow {
  if (r.status !== 'asked') return r;
  const ends = new Date(r.created_at).getTime() + ASK_DAYS * DAY_MS;
  return ends < now.getTime() ? { ...r, status: 'expired', answered_at: new Date(ends) } : r;
}

async function listAsks(ctx: Ctx): Promise<Response> {
  const db = ctx.db;
  const me = ctx.userId!;
  const now = ctx.now();
  const rows = await db.query<AskRow>(
    `select ${ASK_COLUMNS} from orbit.friend_intro_asks where asker_user_id = $1 or friend_user_id = $1
      order by created_at desc limit 200`,
    [me],
  );
  const views = await askViews(
    db,
    rows.map((r) => askNow(r, now)),
  );
  const out: FriendAsksResponse = {
    asked: views.filter((a) => a.askerUserId === me),
    received: views.filter((a) => a.askerUserId !== me),
  };
  return json(200, out);
}

/** The way an ask goes to the friend on LinkedIn, or why it stays in Orbit alone. */
export type AskReach =
  | { ok: true; personId: string; member: string | null; slug: string | null; accountId: string }
  | { ok: false; why: FriendAskNotSent };

/**
 * Whether the student can write to this friend on LinkedIn: their own LinkedIn is connected to Orbit, and the friend
 * is one of their people and a connection there (found by the friend's own LinkedIn, else by their address). Only a
 * connection is written to: an ask never sends a connection request.
 */
export async function askReach(db: Db, me: string, friendUserId: string): Promise<AskReach> {
  const [r] = await db.sql<{
    account: string | null;
    person_id: string | null;
    linkedin_member_id: string | null;
    linkedin_slug: string | null;
    connected: boolean | null;
    do_not_contact: boolean | null;
  }>`
    select acct.account, p.id as person_id, p.linkedin_member_id, p.linkedin_slug, p.connected, p.do_not_contact
      from orbit.users u
      left join lateral (
        select external_account_id as account from orbit.integration_accounts
         where user_id = ${me}::uuid and provider = 'linkedin' and status = 'active'
           and external_account_id is not null
         limit 1) acct on true
      left join lateral (
        select a.sync_state->'linkedin'->>'selfMemberId' as member from orbit.integration_accounts a
         where a.user_id = u.id and a.provider in ('linkedin', 'linkedin_extension') and a.status = 'active'
         order by a.provider limit 1) their_account on true
      left join lateral (
        select s.linkedin_member_id as member, lower(s.linkedin_slug) as slug from orbit.people s
         where s.user_id = u.id and s.is_self and s.deleted_at is null
         limit 1) their_self on true
      left join lateral (
        select q.id::text as id, q.linkedin_member_id, q.linkedin_slug, q.do_not_contact,
               q.linkedin_connected_on is not null as connected
          from orbit.people q
         where q.user_id = ${me}::uuid and q.deleted_at is null and q.merged_into is null and not q.is_self
           and (q.linkedin_member_id = their_account.member
                or q.linkedin_member_id = their_self.member
                or lower(q.linkedin_slug) = their_self.slug
                or exists (select 1 from orbit.person_identities pi
                            where pi.person_id = q.id and pi.user_id = ${me}::uuid and pi.kind = 'email'
                              and pi.value_norm = lower(u.email)))
         order by (q.linkedin_connected_on is not null) desc, q.updated_at desc
         limit 1) p on true
     where u.id = ${friendUserId}::uuid`;
  if (!r?.account) return { ok: false, why: 'linkedin_not_connected' };
  if (!r.person_id || !r.connected || (!r.linkedin_member_id && !r.linkedin_slug))
    return { ok: false, why: 'not_a_connection' };
  if (r.do_not_contact) return { ok: false, why: 'do_not_contact' };
  return {
    ok: true,
    personId: r.person_id,
    member: r.linkedin_member_id,
    slug: r.linkedin_slug,
    accountId: r.account,
  };
}

/**
 * An ask of the student's own that still waits, sent to the friend as the student's LinkedIn message: on the press
 * that asked, or on Send on LinkedIn beside one that went to Orbit alone. Claimed before it goes, so two presses send
 * one message; a send LinkedIn refused gives the claim back and says so, and is never tried again on Orbit's own.
 */
async function sendAsk(ctx: Ctx, row: AskRow): Promise<{ row: AskRow; notSent?: FriendAskNotSent }> {
  const db = ctx.db;
  const me = ctx.userId!;
  const now = ctx.now();
  if (row.sent_at) return { row };
  // a LinkedIn message goes out through a paid service: without a membership the ask stays in Orbit
  if (ctx.unpaid) return { row, notSent: 'linkedin_not_connected' };
  const reach = await askReach(db, me, row.friend_user_id);
  if (!reach.ok) return { row, notSent: reach.why };
  const [mine] = await db.sql<{ id: string }>`
    update orbit.friend_intro_asks set sent_channel = 'linkedin', sent_at = ${now}::timestamptz
     where id = ${row.id}::uuid and asker_user_id = ${me}::uuid and status = 'asked' and sent_at is null
     returning id`;
  if (!mine) {
    // another press took it, or the friend answered meanwhile: as it stands now
    const [as] = await db.query<AskRow>(
      `select ${ASK_COLUMNS} from orbit.friend_intro_asks where id = $1 and asker_user_id = $2`,
      [row.id, me],
    );
    return { row: as ?? row };
  }
  // the student's own words, exactly as they wrote them: nothing is put before, around or after them
  const text = row.note;
  const out = await linkedinSend(ctx.services(), {
    accountId: reach.accountId,
    attendeeId: reach.member,
    slug: reach.slug,
    connected: true,
    text,
  });
  if (!out.ok) {
    await db.sql`
      update orbit.friend_intro_asks set sent_channel = null, sent_at = null where id = ${row.id}::uuid`;
    return { row, notSent: out.ambiguous ? 'linkedin_unconfirmed' : 'linkedin_failed' };
  }
  await Promise.all([
    logAudit(ctx, 'friends.ask.send', 'friend_intro_asks', row.id, { channel: 'linkedin' }),
    // kept with the friend's own history, so their answer on LinkedIn has a thread to land on. It went out whatever
    // happens here
    out.chatId
      ? db
          .begin(async (tx) =>
            recordLinkedinSend(tx, me, await loadSelf(tx, me), {
              chatExternalId: out.chatId!,
              messageId: out.providerMessageId,
              personId: reach.personId,
              text,
              at: now.toISOString(),
            }),
          )
          .catch((e) => console.warn('[orbit friends] ask record', e instanceof Error ? e.message : e))
      : undefined,
  ]);
  return { row: { ...row, sent_channel: 'linkedin', sent_at: now } };
}

/** POST /friends/asks/send: one of the student's own asks that waits in Orbit alone goes to the friend on LinkedIn. */
async function sendAskRoute(ctx: Ctx, askId: string): Promise<Response> {
  const [r] = await ctx.db.query<AskRow>(
    `select ${ASK_COLUMNS} from orbit.friend_intro_asks where id = $1 and asker_user_id = $2`,
    [askId, ctx.userId!],
  );
  if (!r) throw new HttpError(404, 'not_found', 'no such ask');
  if (r.status !== 'asked') throw new HttpError(409, 'already_answered', 'that ask was answered');
  const went = await sendAsk(ctx, r);
  const out: FriendAskResponse = {
    ask: await askView(ctx.db, went.row),
    ...(went.notSent ? { notSent: went.notSent } : {}),
  };
  return json(200, out);
}

async function sendAskFlat(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  return sendAskRoute(ctx, uuid(b, 'id'));
}

async function ask(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  // GET-shaped use of the POST route: no friend named means the lists
  if (!('friendUserId' in b)) return listAsks(ctx);
  return json(
    200,
    await askFriend(ctx, {
      friendUserId: uuid(b, 'friendUserId'),
      targetPersonId: uuid(b, 'targetPersonId'),
      note: text(b, 'note', 1200),
      linkedin: b.linkedin === true,
    }),
  );
}

/**
 * Ask a friend to introduce the student to someone they share: the one way an ask is made, from the app and from the
 * Chrome extension (routes/extension.ts), with the same limits. `linkedin` also sends it to the friend there, when
 * the student can write to them; `notSent` says why it did not go.
 */
export async function askFriend(
  ctx: Ctx,
  o: { friendUserId: string; targetPersonId: string; note: string; linkedin: boolean },
): Promise<FriendAskResponse> {
  const db = ctx.db;
  const me = ctx.userId!;
  const now = ctx.now();
  const { friendUserId, targetPersonId, note } = o;
  // asks of this one person in the last day, however the two are tied, all of the day's asks to classmates, and one
  // for this same person that still waits: one read, beside who the friend is
  const since = new Date(now.getTime() - DAY_MS);
  // an ask past its time no longer waits, swept or not
  const waitingSince = new Date(now.getTime() - ASK_DAYS * DAY_MS);
  const asked = started(
    db.sql<{ n: number; classmates: number; open: boolean }>`
      select count(*) filter (where friend_user_id = ${friendUserId}::uuid and created_at > ${since}::timestamptz)::int as n,
             count(*) filter (where friendship_id is null and created_at > ${since}::timestamptz)::int as classmates,
             coalesce(bool_or(friend_user_id = ${friendUserId}::uuid and target_person_id = ${targetPersonId}::uuid
                              and status = 'asked' and created_at >= ${waitingSince}::timestamptz), false) as open
        from orbit.friend_intro_asks where asker_user_id = ${me}::uuid`,
  );
  const friend = await friendFor(db, me, friendUserId);
  // that one row, by id, under the friend's own mode: never their whole projection
  const target = (await sharesPage(db, friend, { personIds: [targetPersonId], limit: 1 })).rows[0];
  if (!target) throw new HttpError(404, 'not_found', 'that person is not one they share with you');
  const [today] = await asked;
  if (friend.friendshipId) {
    if ((today?.n ?? 0) >= ASKS_PER_DAY_PER_FRIEND)
      throw new HttpError(429, 'rate_limited', `at most ${ASKS_PER_DAY_PER_FRIEND} asks a day per friend`);
  } else {
    // a classmate from a school group who is not a friend: fewer asks of each, and a ceiling on all of them
    if ((today?.n ?? 0) >= ASKS_PER_DAY_PER_CLASSMATE)
      throw new HttpError(
        429,
        'rate_limited',
        `You asked ${friend.firstName} ${ASKS_PER_DAY_PER_CLASSMATE} times today. Ask again tomorrow, or add them as a friend.`,
      );
    if ((today?.classmates ?? 0) >= ASKS_PER_DAY_TO_CLASSMATES)
      throw new HttpError(
        429,
        'rate_limited',
        `That is ${ASKS_PER_DAY_TO_CLASSMATES} asks to classmates today. Ask again tomorrow.`,
      );
  }
  if (today?.open)
    throw new HttpError(409, 'already_asked', 'you already asked for this intro; it is waiting on them');
  const match = (await matchShares(db, me, [target])).get(target.person_id) ?? null;
  const [row] = await db.query<AskRow>(
    `insert into orbit.friend_intro_asks (friendship_id, group_slug, asker_user_id, friend_user_id, target_person_id,
                                          asker_person_id, note, status, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, 'asked', $8) returning ${ASK_COLUMNS}`,
    [
      friend.friendshipId,
      friend.friendshipId ? null : (friend.group?.slug ?? null),
      me,
      friendUserId,
      targetPersonId,
      match,
      note,
      now,
    ],
  );
  // the press that asks also sends it to the friend on LinkedIn, when the app said it would
  const went = o.linkedin ? await sendAsk(ctx, row!) : { row: row! };
  const [view] = await Promise.all([
    askView(db, went.row),
    logAudit(ctx, 'friends.ask', 'friend_intro_asks', row!.id, { friendUserId }),
    // a card that suggested this ask, if one is still open, is done
    settleCard(db, me, `friend_ask:${friendUserId}:${targetPersonId}`, 'done', now),
    // the two are in a bounty chat: a line there leads to the ask
    noteIntroAsk(db, row!, target.display_name, now).catch(() => undefined),
  ]);
  return { ask: view, ...(went.notSent ? { notSent: went.notSent } : {}) };
}

async function respond(ctx: Ctx, askId: string, b: Record<string, unknown>): Promise<Response> {
  const db = ctx.db;
  const me = ctx.userId!;
  const now = ctx.now();
  const action = b.action;
  if (action !== 'forward' && action !== 'decline') throw badRequest('action is forward or decline');
  const [found] = await db.query<AskRow>(
    `select ${ASK_COLUMNS} from orbit.friend_intro_asks where id = $1 and friend_user_id = $2`,
    [askId, me],
  );
  if (!found) throw new HttpError(404, 'not_found', 'no such ask');
  const r = askNow(found, now);
  if (r.status !== 'asked') throw new HttpError(409, 'already_answered', 'that ask was answered');
  if (action === 'decline') {
    await db.sql`
      update orbit.friend_intro_asks set status = 'declined', answered_at = ${now}::timestamptz where id = ${askId}::uuid`;
    const [view] = await Promise.all([
      askView(db, { ...r, status: 'declined', answered_at: now }),
      logAudit(ctx, 'friends.ask.decline', 'friend_intro_asks', askId, {}),
    ]);
    const out: FriendAskRespondResponse = { ask: view, draft: null };
    return json(200, out);
  }
  // the forward goes to the student's own contact, by email, with the asker in cc: the student must still have them
  const [target] = await db.sql<{
    id: string;
    display_name: string;
    first_name: string | null;
    primary_email: string | null;
    do_not_contact: boolean;
    hidden_at: Date | null;
    private: boolean;
    deleted_at: Date | null;
  }>`
    select id, display_name, first_name, primary_email, do_not_contact, hidden_at, private, deleted_at
      from orbit.people where id = ${r.target_person_id}::uuid and user_id = ${me}::uuid`;
  if (!target || target.deleted_at || target.hidden_at || target.private)
    throw new HttpError(409, 'not_shared', 'that person is no longer one you share');
  if (target.do_not_contact) throw new HttpError(409, 'do_not_contact', 'they asked not to be contacted');
  if (!target.primary_email)
    throw new HttpError(
      409,
      'no_email',
      `you have no email address for ${target.display_name}, so there is nothing to forward with`,
    );
  const [asker, meRow] = await Promise.all([userLite(db, r.asker_user_id), userLite(db, me)]);
  const targetFirst = target.first_name?.trim() || target.display_name.split(/\s+/)[0]!;
  const input = {
    targetFirst,
    askerName: nameOf(asker),
    askerFirst: firstOf(asker),
    askerSchool: asker.school ? schoolShort(asker.school) || asker.school : null,
    askerYear: asker.grad_year,
    meFirst: firstOf(meRow),
  };
  const customBody = typeof b.body === 'string' && b.body.trim() ? b.body.trim() : null;
  const draftId = await db.begin(async (tx) => {
    const [d] = await tx.sql<{ id: string }>`
      insert into orbit.drafts (user_id, person_id, channel, kind, subject, body, status, via, generated_by, validator)
      values (${me}::uuid, ${target.id}::uuid, 'gmail', 'forward_intro', ${forwardSubject(input)},
              ${customBody ?? forwardBody(input)}, 'draft',
              ${{ friendAskId: askId, cc: asker.email, ccName: nameOf(asker), askerUserId: r.asker_user_id }}::jsonb,
              'template', ${{ ok: true, issues: [], words: 0, grade: 5 }}::jsonb)
      returning id`;
    await tx.sql`
      update orbit.friend_intro_asks set status = 'forwarded', answered_at = ${now}::timestamptz,
             forwarded_message_id = ${d!.id}::uuid
       where id = ${askId}::uuid`;
    return d!.id;
  });
  const [view, [draft]] = await Promise.all([
    askView(db, { ...r, status: 'forwarded', answered_at: now, forwarded_message_id: draftId }),
    db.sql<Record<string, unknown>>`select * from orbit.drafts where id = ${draftId}::uuid`,
    logAudit(ctx, 'friends.ask.forward', 'friend_intro_asks', askId, { draftId }),
    // an intro asked for a bounty this friend is helping with: they helped, and one they were chosen for is done
    settleBountyForAsk(db, r, now).catch(() => undefined),
  ]);
  const out: FriendAskRespondResponse = {
    ask: view,
    draft: toServerDraft(draft as never),
  };
  return json(200, out);
}

async function respondFlat(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  return respond(ctx, uuid(b, 'id'), b);
}

/** The routes with a path parameter: matched by api.ts when no fixed route fits. */
export function friendPatternRoute(path: string): Route | undefined {
  const shareM = /^\/friends\/shares\/([0-9a-f-]{36})$/i.exec(path);
  if (shareM)
    return {
      method: 'GET|POST',
      auth: true,
      run: async (ctx) =>
        shares(ctx, shareM[1]!.toLowerCase(), ctx.req.method === 'POST' ? await body(ctx, true) : {}),
    };
  const respondM = /^\/friends\/asks\/([0-9a-f-]{36})\/respond$/i.exec(path);
  if (respondM)
    return {
      method: 'POST',
      auth: true,
      run: async (ctx) => respond(ctx, respondM[1]!.toLowerCase(), await body(ctx)),
    };
  const sendM = /^\/friends\/asks\/([0-9a-f-]{36})\/send$/i.exec(path);
  if (sendM) return { method: 'POST', auth: true, run: (ctx) => sendAskRoute(ctx, sendM[1]!.toLowerCase()) };
  return undefined;
}

export const friendRoutes: Record<string, Route> = {
  '/friends': { method: 'GET|POST', auth: true, run: list },
  '/friends/invite': { method: 'POST', auth: true, run: invite },
  '/friends/accept': { method: 'POST', auth: true, run: accept },
  '/friends/decline': { method: 'POST', auth: true, run: decline },
  '/friends/end': { method: 'POST', auth: true, run: end },
  '/friends/block': { method: 'POST', auth: true, run: block },
  '/friends/unblock': { method: 'POST', auth: true, run: unblock },
  '/friends/settings': { method: 'POST', auth: true, run: settings },
  '/friends/preview': { method: 'GET|POST', auth: true, run: preview },
  '/friends/shares': { method: 'POST', auth: true, run: sharesFlat },
  '/friends/network': { method: 'POST', auth: true, run: network },
  '/friends/find': { method: 'POST', auth: true, run: find },
  '/friends/routes': { method: 'POST', auth: true, run: routes },
  '/friends/asks': {
    method: 'GET|POST',
    auth: true,
    run: (ctx) => (ctx.req.method === 'GET' ? listAsks(ctx) : ask(ctx)),
  },
  '/friends/asks/respond': { method: 'POST', auth: true, run: respondFlat },
  '/friends/asks/send': { method: 'POST', auth: true, run: sendAskFlat },
};
