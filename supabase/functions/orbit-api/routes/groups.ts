/**
 * School groups on the Friends tab: everyone at one school who joined pools who they know, the way two friends do.
 *   GET|POST /friends/groups              → the groups (packages/core text/schoolGroups.ts), each with whether the
 *                                           student is in it, how many members and people it holds, a few faces, and
 *                                           what joining can rest on
 *   POST /friends/groups/join {slug}      → the student joins, once Orbit has seen proof they are at the school: an
 *                                           address at the school on their account, else the school in the education
 *                                           of their own LinkedIn profile (read once, here)
 *   POST /friends/groups/leave {slug}     → they leave: the members stop seeing their people and they the members',
 *                                           in the same statement; asks still waiting through the group end
 *   POST /friends/groups/members {slug}   → who is in it, for a member
 *
 * A member's people are read through the same projection a friend reads (orbit.friend_shares) and the same guard
 * (orbit.friend_visible, sharingFriends): a group adds readers, never a field. What joining shares is said before the
 * student joins, on the tab.
 */
import type {
  SchoolGroup,
  SchoolGroupMember,
  SchoolGroupMembersResponse,
  SchoolGroupResponse,
  SchoolGroupsResponse,
} from '@orbit/core/server/api';
import {
  emailInSchoolGroup,
  SCHOOL_GROUPS,
  type SchoolGroupDef,
  schoolGroup,
  schoolGroupFor,
} from '@orbit/core/text/schoolGroups';
import type { Db } from '../../_shared/db.ts';
import { shareRefreshKey } from '../../_shared/friends/shares.ts';
import { badRequest, HttpError, json } from '../../_shared/http.ts';
import type { Ctx, Route } from '../api.ts';
import { body } from './body.ts';
import { friendLinks, nameOf } from './friends.ts';

/** The faces a card shows. */
export const GROUP_FACES = 5;
/** The most members one read of the list returns. */
export const GROUP_MEMBERS_MAX = 200;
/** How long a "your LinkedIn does not list this school" stands before LinkedIn is asked again. */
export const LINKEDIN_RECHECK_MS = 10 * 60_000;

type MemberRow = {
  group_slug: string;
  status: 'member' | 'left' | 'refused';
  verified_by: 'email' | 'linkedin' | 'open' | null;
  checked_at: Date | string;
};

function defOf(b: Record<string, unknown>): SchoolGroupDef {
  const def = schoolGroup(typeof b.slug === 'string' ? b.slug : undefined);
  if (!def) throw badRequest(`slug is one of ${SCHOOL_GROUPS.map((g) => g.slug).join(', ')}`);
  return def;
}

/** Not someone the student has a block with, either way: those two never see each other in a group. */
const NOT_BLOCKED = `not exists (select 1 from orbit.friendships x
                      where x.status = 'blocked' and ((x.a = u.id and x.b = $1::uuid) or (x.b = u.id and x.a = $1::uuid)))`;

/** Every address Orbit has seen the student sign in to Google with: their own, and each connected Google account. */
async function accountEmails(db: Db, userId: string): Promise<string[]> {
  const rows = await db.sql<{ email: string | null }>`
    select email from orbit.users where id = ${userId}::uuid and deleted_at is null
    union
    select email from orbit.integration_accounts where user_id = ${userId}::uuid and provider = 'google'`;
  return rows.map((r) => r.email ?? '').filter(Boolean);
}

async function linkedinAccount(db: Db, userId: string): Promise<string | undefined> {
  const [a] = await db.sql<{ external_account_id: string | null }>`
    select external_account_id from orbit.integration_accounts
     where user_id = ${userId}::uuid and provider = 'linkedin' and status = 'active'
       and external_account_id is not null
     order by created_at limit 1`;
  return a?.external_account_id ?? undefined;
}

/**
 * Whether the student's own LinkedIn profile lists the school in its education: one read of their own profile through
 * their own account. `unchecked` when LinkedIn could not be asked, which is never taken for a no.
 */
async function linkedinLists(
  ctx: Ctx,
  accountId: string,
  def: SchoolGroupDef,
): Promise<'yes' | 'no' | 'unchecked'> {
  const unipile = ctx.services().unipile;
  if (!unipile.configured) return 'unchecked';
  const [self] = await ctx.db.sql<{ linkedin_member_id: string | null; linkedin_slug: string | null }>`
    select linkedin_member_id, linkedin_slug from orbit.people
     where user_id = ${ctx.userId!}::uuid and is_self and deleted_at is null
     order by updated_at desc limit 1`;
  let id = self?.linkedin_member_id ?? self?.linkedin_slug ?? undefined;
  if (!id) {
    const me = await unipile.me(accountId);
    const v = me.ok ? me.value : {};
    id =
      (typeof v.provider_id === 'string' && v.provider_id) ||
      (typeof v.public_identifier === 'string' && v.public_identifier) ||
      undefined;
  }
  if (!id) return 'unchecked';
  const r = await unipile.profile(accountId, id, { sections: ['education'], own: true });
  if (!r.ok) return 'unchecked';
  const schools = (r.value.education ?? []).map((e) => e.school ?? '');
  if (schools.some((s) => schoolGroupFor(s)?.slug === def.slug)) return 'yes';
  // LinkedIn held the section back this time: an empty list then says nothing about the student
  if (r.value.throttled_sections?.some((s) => /education/i.test(s))) return 'unchecked';
  return 'no';
}

/** The groups as one student sees them, in a fixed handful of statements whatever the number of members. */
async function groupViews(db: Db, me: string): Promise<SchoolGroup[]> {
  const [mine, sizes, people, emails, li, [user]] = await Promise.all([
    db.sql<MemberRow>`
      select group_slug, status, verified_by, checked_at from orbit.group_members where user_id = ${me}::uuid`,
    db.sql<{ group_slug: string; n: number }>`
      select g.group_slug, count(*)::int as n from orbit.group_members g
        join orbit.users u on u.id = g.user_id and u.deleted_at is null
       where g.status = 'member' group by g.group_slug`,
    // what joining lets the student search: the other members' shared people, counted on the projection's own key
    db.sql<{ group_slug: string; n: number }>`
      select g.group_slug, count(*)::int as n from orbit.group_members g
        join orbit.friend_shares s on s.owner_user_id = g.user_id
       where g.status = 'member' and g.user_id <> ${me}::uuid group by g.group_slug`,
    accountEmails(db, me),
    linkedinAccount(db, me),
    db.sql<{ school: string | null }>`select school from orbit.users where id = ${me}::uuid`,
  ]);
  const profileGroup = schoolGroupFor(user?.school)?.slug;
  const views: SchoolGroup[] = [];
  for (const def of SCHOOL_GROUPS) {
    const row = mine.find((r) => r.group_slug === def.slug);
    const joined = row?.status === 'member';
    const byEmail = emails.some((e) => emailInSchoolGroup(e, def));
    // an open group is everyone's: it shows its faces and leads with Join
    const yours = joined || byEmail || profileGroup === def.slug || !!def.open;
    // faces only for the student's own school: who is at another school on Orbit is not theirs to browse
    const faces = yours
      ? await db.query<{
          id: string;
          email: string;
          full_name: string | null;
          first_name: string | null;
          avatar_url: string | null;
        }>(
          `select u.id, u.email, u.full_name, u.first_name, u.avatar_url from orbit.group_members g
             join orbit.users u on u.id = g.user_id and u.deleted_at is null
            where g.group_slug = $2 and g.status = 'member' and g.user_id <> $1::uuid and ${NOT_BLOCKED}
            order by (u.avatar_url is null), g.joined_at limit ${GROUP_FACES}`,
          [me, def.slug],
        )
      : [];
    views.push({
      slug: def.slug,
      name: def.name,
      short: def.short,
      joined,
      ...(joined && row?.verified_by ? { verifiedBy: row.verified_by } : {}),
      members: sizes.find((s) => s.group_slug === def.slug)?.n ?? 0,
      people: people.find((s) => s.group_slug === def.slug)?.n ?? 0,
      faces: faces.map((f) => ({ userId: f.id, name: nameOf(f), avatarUrl: f.avatar_url })),
      proof: def.open ? 'open' : byEmail ? 'email' : li ? 'linkedin' : 'none',
      yours,
      ...(def.open ? { open: true } : {}),
    });
  }
  // the student's own school first, the one they are in before the one they could join
  // the student's own school before a group open to anyone, and that before another school
  const rank = (g: SchoolGroup) => (g.joined ? 0 : g.yours && !g.open ? 1 : g.open ? 2 : 3);
  return views.sort((a, b) => rank(a) - rank(b));
}

async function groupView(db: Db, me: string, def: SchoolGroupDef): Promise<SchoolGroup> {
  return (await groupViews(db, me)).find((g) => g.slug === def.slug)!;
}

async function list(ctx: Ctx): Promise<Response> {
  const out: SchoolGroupsResponse = { groups: await groupViews(ctx.db, ctx.userId!) };
  return json(200, out);
}

const refusal = (code: string, message: string, status = 403) => new HttpError(status, code, message);

async function join(ctx: Ctx): Promise<Response> {
  const def = defOf(await body(ctx));
  const db = ctx.db;
  const me = ctx.userId!;
  const now = ctx.now();
  const [row] = await db.sql<MemberRow>`
    select group_slug, status, verified_by, checked_at from orbit.group_members
     where group_slug = ${def.slug} and user_id = ${me}::uuid`;
  if (row?.status === 'member') {
    const same: SchoolGroupResponse = { group: await groupView(db, me, def) };
    return json(200, same);
  }
  const domain = def.emailDomains[0] ?? '';
  const notListed = () =>
    refusal(
      'not_listed',
      `Your LinkedIn does not list ${def.name} under Education. Add it there, or connect your ${domain} Google account in Settings, then join.`,
    );
  let by: 'email' | 'linkedin' | 'open' | undefined;
  // open to anyone: Join is the whole of it
  if (def.open) by = 'open';
  else if ((await accountEmails(db, me)).some((e) => emailInSchoolGroup(e, def))) by = 'email';
  else {
    const account = await linkedinAccount(db, me);
    if (!account)
      throw refusal(
        'needs_proof',
        `This group is for ${def.name} students and alumni. Connect LinkedIn, or your ${domain} Google account, in Settings, then join.`,
      );
    // a no from a few minutes ago stands: a second press does not ask LinkedIn again
    if (row?.status === 'refused' && now.getTime() - new Date(row.checked_at).getTime() < LINKEDIN_RECHECK_MS)
      throw notListed();
    const listed = await linkedinLists(ctx, account, def);
    if (listed === 'unchecked')
      throw refusal(
        'unchecked',
        `Orbit could not read your LinkedIn just now. Try again in a minute, or connect your ${domain} Google account in Settings.`,
        503,
      );
    if (listed === 'no') {
      await db.sql`
        insert into orbit.group_members (group_slug, user_id, status, checked_at)
        values (${def.slug}, ${me}::uuid, 'refused', ${now}::timestamptz)
        on conflict (group_slug, user_id) do update set status = 'refused', verified_by = null,
          checked_at = excluded.checked_at`;
      throw notListed();
    }
    by = 'linkedin';
  }
  await db.sql`
    insert into orbit.group_members (group_slug, user_id, status, verified_by, joined_at, checked_at)
    values (${def.slug}, ${me}::uuid, 'member', ${by}, ${now}::timestamptz, ${now}::timestamptz)
    on conflict (group_slug, user_id) do update set status = 'member', verified_by = excluded.verified_by,
      joined_at = excluded.joined_at, left_at = null, checked_at = excluded.checked_at`;
  // the members read the student's projection from now on: built, or brought up to date
  await ctx
    .services()
    .queue.enqueue({
      kind: 'friend_shares_refresh',
      userId: me,
      payload: {},
      dedupeKey: shareRefreshKey(me, now, `group:${def.slug}`),
    })
    .catch(() => undefined);
  await db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${me}::uuid, 'user', 'groups.join', 'group_members', ${def.slug}, ${{ by }}::jsonb)`;
  const out: SchoolGroupResponse = { group: await groupView(db, me, def) };
  return json(200, out);
}

async function leave(ctx: Ctx): Promise<Response> {
  const def = defOf(await body(ctx));
  const db = ctx.db;
  const me = ctx.userId!;
  const now = ctx.now();
  const left = await db.begin(async (tx) => {
    const r = await tx.sql<{ user_id: string }>`
      update orbit.group_members set status = 'left', left_at = ${now}::timestamptz
       where group_slug = ${def.slug} and user_id = ${me}::uuid and status = 'member' returning user_id`;
    // an ask that ran through the group alone has nothing to run through now
    if (r.length)
      await tx.sql`
        update orbit.friend_intro_asks set status = 'expired', answered_at = ${now}::timestamptz
         where group_slug = ${def.slug} and friendship_id is null and status = 'asked'
           and (asker_user_id = ${me}::uuid or friend_user_id = ${me}::uuid)`;
    return r.length > 0;
  });
  if (left)
    await db.sql`
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      values (${me}::uuid, 'user', 'groups.leave', 'group_members', ${def.slug}, '{}'::jsonb)`;
  const out: SchoolGroupResponse = { group: await groupView(db, me, def) };
  return json(200, out);
}

async function members(ctx: Ctx): Promise<Response> {
  const def = defOf(await body(ctx));
  const db = ctx.db;
  const me = ctx.userId!;
  const [mine] = await db.sql<{ ok: boolean }>`
    select true as ok from orbit.group_members
     where group_slug = ${def.slug} and user_id = ${me}::uuid and status = 'member'`;
  if (!mine) throw refusal('not_a_member', `Join ${def.name} to see who is in it.`);
  const rows = await db.query<{
    id: string;
    email: string;
    full_name: string | null;
    first_name: string | null;
    avatar_url: string | null;
    grad_year: number | null;
    shares: number;
    is_friend: boolean;
    total: number;
  }>(
    `select u.id, u.email, u.full_name, u.first_name, u.avatar_url, u.grad_year,
            (select count(*) from orbit.friend_shares s where s.owner_user_id = u.id)::int as shares,
            exists (select 1 from orbit.friendships f
                     where f.status = 'active' and ((f.a = u.id and f.b = $1::uuid)
                                                 or (f.b = u.id and f.a = $1::uuid))) as is_friend,
            (count(*) over ())::int as total
       from orbit.group_members g
       join orbit.users u on u.id = g.user_id and u.deleted_at is null
      where g.group_slug = $2 and g.status = 'member' and g.user_id <> $1::uuid and ${NOT_BLOCKED}
      order by shares desc, u.full_name nulls last, u.id
      limit ${GROUP_MEMBERS_MAX}`,
    [me, def.slug],
  );
  const links = await friendLinks(
    db,
    me,
    rows.map((r) => r.id),
  );
  const out: SchoolGroupMembersResponse = {
    slug: def.slug,
    members: rows.map(
      (r): SchoolGroupMember => ({
        userId: r.id,
        name: nameOf(r),
        avatarUrl: r.avatar_url,
        gradYear: r.grad_year,
        shares: r.shares,
        isFriend: r.is_friend,
        ...(links.get(r.id) ?? {}),
      }),
    ),
    total: rows[0]?.total ?? 0,
  };
  return json(200, out);
}

export const groupRoutes: Record<string, Route> = {
  '/friends/groups': { method: 'GET|POST', auth: true, run: list },
  '/friends/groups/join': { method: 'POST', auth: true, run: join },
  '/friends/groups/leave': { method: 'POST', auth: true, run: leave },
  '/friends/groups/members': { method: 'POST', auth: true, run: members },
};
