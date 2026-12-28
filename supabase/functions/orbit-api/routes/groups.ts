/**
 * School groups on the Friends tab: everyone at one school who joined pools who they know, the way two friends do.
 *   GET|POST /friends/groups              → the groups (packages/core text/schoolGroups.ts), each with whether the
 *                                           student is in it, how many members and people it holds, a few faces, and
 *                                           what joining can rest on
 *   POST /friends/groups/join {slug}      → the student joins, once Orbit has seen proof they are at the school: an
 *                                           address at the school on their account (a group open to anyone asks for
 *                                           none). LinkedIn's education section is not proof: anyone can type a school
 *                                           there, and a member reads the other members' people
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
import { releaseBounties, standingOf } from './community.ts';
import { friendLinks, nameOf } from './friends.ts';

/** The faces a card shows. */
export const GROUP_FACES = 5;
/** The most members one read of the list returns. */
export const GROUP_MEMBERS_MAX = 200;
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

/** The groups as one student sees them, in a fixed handful of statements whatever the number of members. */
async function groupViews(db: Db, me: string): Promise<SchoolGroup[]> {
  const [mine, sizes, people, emails, [user]] = await Promise.all([
    db.sql<MemberRow>`
      select group_slug, status, verified_by, checked_at from orbit.group_members where user_id = ${me}::uuid`,
    db.sql<{ group_slug: string; n: number }>`
      select g.group_slug, count(*)::int as n from orbit.group_members g
        join orbit.users u on u.id = g.user_id and u.deleted_at is null
       where g.status = 'member' group by g.group_slug`,
    // what joining lets the student search: the other members' shared people. And how many different people everyone
    // in it knows: someone two members both know counts once
    db.sql<{ group_slug: string; n: number; connections: number }>`
      select g.group_slug, (count(*) filter (where g.user_id <> ${me}::uuid))::int as n,
             count(distinct coalesce(s.linkedin_member_id, lower(s.linkedin_slug), s.email_hash))::int as connections
        from orbit.group_members g
        join orbit.friend_shares s on s.owner_user_id = g.user_id
       where g.status = 'member' group by g.group_slug`,
    accountEmails(db, me),
    db.sql<{
      school: string | null;
    }>`select school from orbit.users where id = ${me}::uuid`,
  ]);
  const profileGroup = schoolGroupFor(user?.school)?.slug;
  const groups = SCHOOL_GROUPS.map((def) => {
    const row = mine.find((r) => r.group_slug === def.slug);
    const joined = row?.status === 'member';
    const byEmail = emails.some((e) => emailInSchoolGroup(e, def));
    // an open group is everyone's: it shows its faces and leads with Join
    const yours = joined || byEmail || profileGroup === def.slug || !!def.open;
    return { def, row, joined, byEmail, yours };
  });
  // faces only for the student's own school: who is at another school on Orbit is not theirs to browse. One read for
  // every group's faces
  const allFaces = await db.query<{
    group_slug: string;
    id: string;
    email: string;
    full_name: string | null;
    first_name: string | null;
    avatar_url: string | null;
  }>(
    `select x.* from unnest($2::text[]) as wanted(slug)
      cross join lateral (
        select g.group_slug, u.id, u.email, u.full_name, u.first_name, u.avatar_url from orbit.group_members g
          join orbit.users u on u.id = g.user_id and u.deleted_at is null
         where g.group_slug = wanted.slug and g.status = 'member' and g.user_id <> $1::uuid and ${NOT_BLOCKED}
         order by (u.avatar_url is null), g.joined_at limit ${GROUP_FACES}) x`,
    [me, groups.filter((g) => g.yours).map((g) => g.def.slug)],
  );
  const views: SchoolGroup[] = [];
  for (const { def, row, joined, byEmail, yours } of groups) {
    const faces = allFaces.filter((f) => f.group_slug === def.slug);
    views.push({
      slug: def.slug,
      name: def.name,
      short: def.short,
      joined,
      ...(joined && row?.verified_by ? { verifiedBy: row.verified_by } : {}),
      members: sizes.find((s) => s.group_slug === def.slug)?.n ?? 0,
      people: people.find((s) => s.group_slug === def.slug)?.n ?? 0,
      connections: people.find((s) => s.group_slug === def.slug)?.connections ?? 0,
      faces: faces.map((f) => ({ userId: f.id, name: nameOf(f), avatarUrl: f.avatar_url })),
      proof: def.open ? 'open' : byEmail ? 'email' : 'none',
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
  const [groups, standing] = await Promise.all([
    groupViews(ctx.db, ctx.userId!),
    standingOf(ctx.db, ctx.userId!),
  ]);
  const out: SchoolGroupsResponse = { groups, standing };
  return json(200, out);
}

const refusal = (code: string, message: string, status = 403) => new HttpError(status, code, message);

async function join(ctx: Ctx): Promise<Response> {
  const def = defOf(await body(ctx));
  const db = ctx.db;
  const me = ctx.userId!;
  const [row] = await db.sql<MemberRow>`
    select group_slug, status, verified_by, checked_at from orbit.group_members
     where group_slug = ${def.slug} and user_id = ${me}::uuid`;
  if (row?.status === 'member') {
    const same: SchoolGroupResponse = { group: await groupView(db, me, def) };
    return json(200, same);
  }
  const domain = def.emailDomains[0] ?? '';
  let by: 'email' | 'open';
  // open to anyone: Join is the whole of it
  if (def.open) by = 'open';
  else if ((await accountEmails(db, me)).some((e) => emailInSchoolGroup(e, def))) by = 'email';
  else
    throw refusal(
      'needs_proof',
      `This group is for ${def.name} students and alumni. Connect your ${domain} Google account, then join.`,
    );
  await admit(ctx, def, by);
  const out: SchoolGroupResponse = { group: await groupView(db, me, def) };
  return json(200, out);
}

/** The student is in, on the proof given. Called only once that proof has been seen (here, or routes/googleConnect.ts). */
export async function admit(ctx: Ctx, def: SchoolGroupDef, by: 'email' | 'open'): Promise<void> {
  const db = ctx.db;
  const me = ctx.userId!;
  const now = ctx.now();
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
    // what they asked for in the group is cancelled, and they step back from what they were helping with
    if (r.length) await releaseBounties(tx, def.slug, me, now);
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
    network: number;
    is_friend: boolean;
    total: number;
  }>(
    `select u.id, u.email, u.full_name, u.first_name, u.avatar_url, u.grad_year,
            (select count(*) from orbit.friend_shares s where s.owner_user_id = u.id)::int as shares,
            -- the count kept with their marks (sync.ts statusFor), or counted here for someone who has none yet
            coalesce(
              (select (um.counts->>'people')::int from orbit.user_marks um where um.user_id = u.id),
              (select count(*) from orbit.people p
                where p.user_id = u.id and p.deleted_at is null and p.merged_into is null
                  and not coalesce(p.is_self, false))::int) as network,
            exists (select 1 from orbit.friendships f
                     where f.status = 'active' and ((f.a = u.id and f.b = $1::uuid)
                                                 or (f.b = u.id and f.a = $1::uuid))) as is_friend,
            (count(*) over ())::int - 1 as total
       from orbit.group_members g
       join orbit.users u on u.id = g.user_id and u.deleted_at is null
      where g.group_slug = $2 and g.status = 'member' and (g.user_id = $1::uuid or ${NOT_BLOCKED})
      order by (g.user_id = $1::uuid) desc, shares desc, u.full_name nulls last, u.id
      limit ${GROUP_MEMBERS_MAX + 1}`,
    [me, def.slug],
  );
  const links = await friendLinks(
    db,
    me,
    rows.map((r) => r.id),
  );
  // each row carries the ways to reach them: their LinkedIn and the address they signed in with, and how many people
  // their network holds; the student's own row comes first, apart, so a group of one is never an empty page
  const view = (r: (typeof rows)[number]): SchoolGroupMember => ({
    userId: r.id,
    name: nameOf(r),
    avatarUrl: r.avatar_url,
    gradYear: r.grad_year,
    shares: r.shares,
    isFriend: r.is_friend,
    network: r.network,
    // the address shows only inside a school's group, where every member proved an address at the school; a group
    // open to anyone on Orbit keeps it to themselves
    ...(r.email && (!def.open || r.id === me) ? { email: r.email } : {}),
    ...(links.get(r.id) ?? {}),
  });
  const self = rows.find((r) => r.id === me);
  const out: SchoolGroupMembersResponse = {
    slug: def.slug,
    members: rows.filter((r) => r.id !== me).map(view),
    ...(self ? { self: view(self) } : {}),
    total: Math.max(0, rows[0]?.total ?? 0),
  };
  return json(200, out);
}

export const groupRoutes: Record<string, Route> = {
  '/friends/groups': { method: 'GET|POST', auth: true, run: list },
  '/friends/groups/join': { method: 'POST', auth: true, run: join },
  '/friends/groups/leave': { method: 'POST', auth: true, run: leave },
  '/friends/groups/members': { method: 'POST', auth: true, run: members },
};
