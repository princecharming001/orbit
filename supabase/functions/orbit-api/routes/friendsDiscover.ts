/**
 * Finding friends (plan 37 follow-up): who on Orbit the student may know, who in their People is worth inviting, a
 * search for someone they are looking for, a request by id, and one standing invite link for a group chat.
 *
 *   POST /friends/suggest              → FriendsSuggestResponse
 *   POST /friends/search {q}           → FriendsSearchResponse
 *   POST /friends/request {userId}     → FriendsRequestResponse
 *   POST /friends/link {reset?}        → FriendsLinkResponse
 *
 * Privacy: someone on Orbit is suggested, or found by name, only with a real tie to the student (in their contacts,
 * the student in theirs, a mutual friend, the same school or company); an exact email finds anyone, as the invite by
 * email always could. No address ever crosses: an invite to someone in the student's People names them by id.
 */
import type {
  FriendSuggestion,
  FriendsLinkResponse,
  FriendsRequestResponse,
  FriendsSearchResponse,
  FriendsSuggestResponse,
  InviteSuggestion,
} from '@orbit/core/server/api';
import { normalizeEmail } from '@orbit/core/text/normalize';
import { randomToken } from '../../_shared/crypto.ts';
import type { Db } from '../../_shared/db.ts';
import { badRequest, HttpError, json } from '../../_shared/http.ts';
import { iso } from '../../_shared/rows.ts';
import { NO_SOURCES, sourcesFor } from '../../_shared/sources/states.ts';
import type { Ctx, Route } from '../api.ts';
import { body, uuid } from './body.ts';
import { nameOf, requestFriendship, userLite } from './friends.ts';

export const SUGGEST_ON_ORBIT = 30;
/** Friend requests one student may have sent and still waiting, a day (the invites' ceiling, routes/friends.ts). */
export const REQUESTS_PER_DAY = 20;
export const SUGGEST_TO_INVITE = 24;
export const SEARCH_RESULTS = 20;
/** the furthest "Show more" goes: nobody pages past this many, and a made-up number cannot ask for the table */
export const SUGGEST_SHOWN_MAX = 2000;
/** A standing link lasts this long; reset makes a new one at once. */
export const LINK_DAYS = 90;
const DAY_MS = 86_400_000;

type Candidate = {
  id: string;
  full_name: string | null;
  first_name: string | null;
  email: string;
  avatar_url: string | null;
  school: string | null;
  grad_year: number | null;
  current_title: string | null;
  current_org: string | null;
  last_seen_at: Date | string | null;
  in_contacts: number | null;
  /** the student's own record of them, when they are in the student's people, so the name opens it */
  person_id?: string | null;
  /** the student's record of them came from LinkedIn as a connection */
  on_linkedin?: boolean | null;
  /** their LinkedIn, from the student's record of them or their own */
  linkedin_url?: string | null;
  knows_me: boolean;
  mutual: number;
  same_school: boolean;
  near_year: boolean;
  same_org: boolean;
  connections: number;
  rel_status: string | null;
  requested_by: string | null;
  friendship_id: string | null;
};

/**
 * Everyone on Orbit except the student and their friends, with every tie to the student read in one statement. `tied`
 * keeps only those with at least one tie; `q` narrows by name, `email` to one exact address (which skips the tie test).
 *
 * The first `limit * 4` come back, in the order the screen shows (byCloseness): a campus has hundreds of
 * students at one school, and the ones the student knows must not depend on who the database happens to read first.
 * How many people each has is looked up for those alone: counting it reads somebody's whole network.
 */
async function candidates(
  db: Db,
  me: string,
  opts: {
    tied: boolean;
    q?: string;
    email?: string;
    limit: number;
    hidden?: string[];
    now: Date;
  },
): Promise<Candidate[]> {
  // plan 43 §3.2: people known only from an optional source out of use are not the student's contacts here
  const hidden = opts.hidden ?? NO_SOURCES.hidden;
  const pattern = opts.q ? `%${opts.q.toLowerCase().replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
  return db.sql<Candidate>`
    with me as (
      select id, lower(email) as email, school_domain, lower(coalesce(school, '')) as school, grad_year,
             lower(coalesce(current_org, '')) as org
        from orbit.users where id = ${me}::uuid),
    rel as (
      select id, case when a = ${me}::uuid then b else a end as other, status, requested_by
        from orbit.friendships where a = ${me}::uuid or b = ${me}::uuid),
    my_friends as (select other from rel where status = 'active'),
    mutuals as materialized (
      select o.other as id, count(*)::int as n
        from my_friends mf
        join lateral (
          select b as other from orbit.friendships where a = mf.other and status = 'active'
          union all
          select a as other from orbit.friendships where b = mf.other and status = 'active') o on true
       group by 1),
    -- how each student on Orbit can appear in somebody's people: their address, and once they connected LinkedIn,
    -- their own member id and slug (a LinkedIn connection rarely comes with an address)
    keys as materialized (
      select u.id as other_id, 'email' as kind, lower(u.email) as value from orbit.users u where u.deleted_at is null
      union all
      select s.user_id, 'linkedin_member', s.linkedin_member_id from orbit.people s
       where s.is_self and s.linkedin_member_id is not null
      union all
      select s.user_id, 'linkedin_slug', lower(s.linkedin_slug) from orbit.people s
       where s.is_self and s.linkedin_slug is not null),
    my_keys as materialized (select kind, value from keys where other_id = ${me}::uuid),
    -- the student's contacts who are on Orbit; worked out once, not again for each student below
    mine as materialized (
      select u.id as other_id,
             max(coalesce(ts.score, round(coalesce(p.strength, 0) * 100)))::int as closeness,
             (array_agg(p.id::text order by p.updated_at desc))[1] as person_id,
             bool_or(p.linkedin_connected_on is not null or pi.source = 'linkedin_relation') as on_linkedin,
             (array_agg(p.linkedin_url order by p.updated_at desc) filter (where p.linkedin_url is not null))[1]
               as linkedin_url
        from orbit.users u
        join keys k on k.other_id = u.id
        join orbit.person_identities pi
          on pi.user_id = ${me}::uuid and pi.kind = k.kind and pi.value_norm = k.value
        join orbit.people p on p.id = pi.person_id and p.deleted_at is null and p.merged_into is null
         and not coalesce(p.is_self, false)
         and orbit.person_in_use(p.sources, p.source_account, ${hidden}::text[])
        left join orbit.tie_scores ts on ts.person_id = p.id and ts.user_id = p.user_id
       where u.deleted_at is null
       group by 1),
    c as (
      select u.id, u.full_name, u.first_name, u.last_name, u.email, u.avatar_url, u.school, u.grad_year,
             u.current_title, u.current_org, u.last_seen_at, mine.closeness as in_contacts, mine.person_id,
             mine.on_linkedin,
             mine.linkedin_url as contact_url,
             exists (
               select 1 from my_keys mk
                 join orbit.person_identities pi2
                   on pi2.user_id = u.id and pi2.kind = mk.kind and pi2.value_norm = mk.value
                 join orbit.people p2 on p2.id = pi2.person_id and p2.deleted_at is null
                  and not coalesce(p2.is_self, false)
             ) as knows_me,
             coalesce(mutuals.n, 0) as mutual,
             ((select school_domain from me) is not null and u.school_domain = (select school_domain from me))
               or ((select school from me) <> '' and lower(coalesce(u.school, '')) = (select school from me))
               as same_school,
             (u.grad_year is not null and (select grad_year from me) is not null
               and abs(u.grad_year - (select grad_year from me)) <= 1) as near_year,
             ((select org from me) <> '' and lower(coalesce(u.current_org, '')) = (select org from me)) as same_org,
             r.status as rel_status, r.requested_by, r.id as friendship_id
        from orbit.users u
        left join rel r on r.other = u.id
        left join mine on mine.other_id = u.id
        left join mutuals on mutuals.id = u.id
       where u.id <> ${me}::uuid and u.deleted_at is null
         and coalesce(r.status, '') not in ('active', 'blocked')
         and (${opts.email ?? null}::text is null or lower(u.email) = ${opts.email ?? null}::text)
         and (${pattern}::text is null
              or lower(coalesce(u.full_name, '')) like ${pattern}::text
              or lower(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')) like ${pattern}::text)),
    best as (
      select c.*,
             (case when in_contacts is null then 0 else 5 + least(4, greatest(0, in_contacts) / 25.0) end)
               + (case when knows_me then 3 else 0 end) + 2 * least(3, mutual)
               + (case when same_school and near_year then 3 when same_school then 2 else 0 end)
               + (case when same_org then 1 else 0 end)
               + (case when last_seen_at > ${new Date(opts.now.getTime() - 14 * DAY_MS)}::timestamptz then 0.5 else 0 end)
               as strength
        from c
       where not ${opts.tied}::boolean
             or in_contacts is not null or knows_me or mutual > 0 or same_school or same_org
       order by in_contacts desc nulls last, strength desc, id
       limit ${opts.limit * 4})
    select best.id, full_name, first_name, last_name, email, avatar_url, school, grad_year, current_title, current_org,
           last_seen_at, in_contacts, person_id, on_linkedin, knows_me, mutual, same_school, near_year, same_org, rel_status,
           requested_by, friendship_id,
           coalesce(
             contact_url,
             (select p4.linkedin_url from orbit.people p4
               where p4.user_id = best.id and p4.is_self and p4.deleted_at is null and p4.linkedin_url is not null
               limit 1)) as linkedin_url,
           -- the count kept with their marks (sync.ts statusFor), or counted here for someone who has none yet
           coalesce(
             (select (um.counts->>'people')::int from orbit.user_marks um where um.user_id = best.id),
             (select count(*) from orbit.people p3
               where p3.user_id = best.id and p3.deleted_at is null and p3.merged_into is null
                 and not coalesce(p3.is_self, false))::int) as connections
      from best
     order by in_contacts desc nulls last, strength desc, best.id`;
}

/** How strongly the student is likely to know them, from the ties, plus a little for being active lately. */
export function tieScore(c: Candidate, now: Date): number {
  let s = 0;
  if (c.in_contacts !== null) s += 5 + Math.min(4, Math.max(0, c.in_contacts) / 25);
  if (c.knows_me) s += 3;
  s += 2 * Math.min(3, c.mutual);
  if (c.same_school) s += c.near_year ? 3 : 2;
  if (c.same_org) s += 1;
  const seen = c.last_seen_at ? new Date(c.last_seen_at).getTime() : 0;
  if (seen && now.getTime() - seen < 14 * DAY_MS) s += 0.5;
  return s;
}

/** Closest first: the people the student knows by how close they are, then everyone else by their ties. */
export function byCloseness(now: Date) {
  return (a: Candidate, b: Candidate): number =>
    (b.in_contacts ?? -1) - (a.in_contacts ?? -1) ||
    tieScore(b, now) - tieScore(a, now) ||
    b.connections - a.connections ||
    a.id.localeCompare(b.id);
}

const yy = (y: number | null) => (y ? ` '${String(y).slice(-2)}` : '');

/** The one reason the card shows, the strongest tie first. */
export function reasonFor(c: Candidate): string {
  if (c.in_contacts !== null) {
    if (c.in_contacts >= 60) return 'You know them well';
    return c.on_linkedin ? 'Connected on LinkedIn' : 'In your contacts';
  }
  if (c.mutual > 0) return c.mutual === 1 ? '1 mutual friend' : `${c.mutual} mutual friends`;
  if (c.knows_me) return 'Has you in their network';
  if (c.same_school && c.school) return `${c.school}${yy(c.grad_year)}`;
  if (c.same_org && c.current_org) return `Also at ${c.current_org}`;
  return 'On Orbit';
}

function view(c: Candidate, me: string): FriendSuggestion {
  const headline =
    c.current_title && c.current_org
      ? `${c.current_title} at ${c.current_org}`
      : c.current_org || (c.school ? `${c.school}${yy(c.grad_year)}` : null);
  const pending = c.rel_status === 'pending';
  const reason = reasonFor(c);
  return {
    userId: c.id,
    name: nameOf(c),
    avatarUrl: c.avatar_url,
    // the reason and the headline are never the same words twice ("Cornell '26" under "Cornell '26")
    headline: headline === reason ? null : headline,
    connections: c.connections,
    ...(c.person_id ? { personId: c.person_id } : {}),
    ...(c.linkedin_url ? { linkedinUrl: c.linkedin_url } : {}),
    reason,
    state: !pending ? 'none' : c.requested_by === me ? 'requested' : 'incoming',
    ...(pending && c.requested_by !== me && c.friendship_id ? { friendshipId: c.friendship_id } : {}),
  };
}

type InviteRow = {
  id: string;
  display_name: string;
  photo_url: string | null;
  title: string | null;
  org_raw: string | null;
  is_alumni: boolean | null;
  relationship_type: string | null;
  last_interaction_at: Date | string | null;
  /** whether they have talked (plan 48); null before they are scored */
  contact_state?: string | null;
  last_contact_at?: Date | string | null;
  closeness: number | null;
  has_email: boolean;
  linkedin_member_id: string | null;
};

/** Why someone in the student's People is worth inviting, in a few words. */
export function inviteReason(r: InviteRow, school: string | null, now: Date): string {
  // a message only one of them wrote is not talking
  const last = r.contact_state
    ? r.contact_state === 'talked'
      ? r.last_contact_at
      : null
    : r.last_interaction_at;
  const days = last ? (now.getTime() - new Date(last).getTime()) / DAY_MS : null;
  if ((r.closeness ?? 0) >= 60) return 'You know them well';
  if (r.is_alumni && school) return `${school} alum`;
  if (days !== null && days <= 45) return 'You talked recently';
  return 'In your People';
}

/**
 * People worth inviting: the student's own LinkedIn connections (a real name, a LinkedIn photo where they have one),
 * not on Orbit and not invited yet, closest first. Invite reaches them by their address when Orbit has one, else as a
 * LinkedIn message from the student's account (only when that account is linked). Address-book entries and handles
 * ("jeff", "mbeltowski") are never offered.
 */
async function toInvite(
  db: Db,
  me: string,
  school: string | null,
  now: Date,
  skip = 0,
  hidden: string[] = NO_SOURCES.hidden,
): Promise<{ rows: InviteSuggestion[]; more: boolean }> {
  const [li] = await db.sql<{ n: number }>`
    select count(*)::int as n from orbit.integration_accounts
     where user_id = ${me}::uuid and provider = 'linkedin' and status = 'active' and external_account_id is not null`;
  const canMessage = (li?.n ?? 0) > 0;
  const rows = await db.sql<InviteRow>`
    select p.id, p.display_name, p.photo_url, p.title, p.org_raw, p.is_alumni, p.relationship_type,
           p.last_interaction_at, p.primary_email is not null as has_email, p.linkedin_member_id,
           coalesce(ts.score, round(coalesce(p.strength, 0) * 100))::int as closeness, ts.contact_state,
           ts.last_contact_at
      from orbit.people p
      left join (select person_id, score, contact_state, last_contact_at from orbit.tie_scores
                  where user_id = ${me}::uuid) ts on ts.person_id = p.id
     where p.user_id = ${me}::uuid and p.deleted_at is null and p.merged_into is null and p.hidden_at is null
       and not p.do_not_contact and not coalesce(p.is_self, false) and not coalesce(p.private, false)
       and p.listed and orbit.person_in_use(p.sources, p.source_account, ${hidden}::text[])
       and p.linkedin_member_id is not null
       and (p.primary_email is not null or ${canMessage}::boolean)
       and p.display_name ~ '^[^[:space:]]+[[:space:]]+[^[:space:]]' and p.display_name !~ '@'
       and coalesce(p.relationship_type, '') <> 'recruiter'
       and p.cold_pitch->>'verdict' is distinct from 'pitch'
       and not exists (select 1 from orbit.users u where p.primary_email is not null
                         and lower(u.email) = lower(p.primary_email) and u.deleted_at is null)
       and not exists (select 1 from orbit.friend_invites fi
                        where fi.from_user_id = ${me}::uuid and fi.status = 'pending'
                          and fi.expires_at > ${now}::timestamptz
                          and (fi.to_person_id = p.id or fi.to_email = lower(p.primary_email)))
     order by closeness desc nulls last, (p.photo_url is not null) desc, p.last_interaction_at desc nulls last
     limit ${(skip + SUGGEST_TO_INVITE) * 3 + 1}`;
  const score = (r: InviteRow) => {
    const days = r.last_interaction_at
      ? (now.getTime() - new Date(r.last_interaction_at).getTime()) / DAY_MS
      : Number.POSITIVE_INFINITY;
    return (
      (r.closeness ?? 0) +
      (r.is_alumni ? 15 : 0) +
      (['peer', 'classmate', 'friend', 'family_friend', 'colleague'].includes(r.relationship_type ?? '')
        ? 10
        : 0) +
      (days <= 60 ? 10 : 0) +
      (r.photo_url ? 5 : 0)
    );
  };
  // the next batch after `skip`: the same order every time (closeness, then the person's id), so a later page
  // never repeats or drops anyone the student has already been shown
  const ranked = rows.sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id));
  const page = ranked.slice(skip, skip + SUGGEST_TO_INVITE).map(
    (r): InviteSuggestion => ({
      personId: r.id,
      name: r.display_name,
      photoUrl: r.photo_url,
      headline: r.title && r.org_raw ? `${r.title} at ${r.org_raw}` : (r.org_raw ?? r.title),
      reason: inviteReason(r, school, now),
      via: r.has_email ? 'email' : 'linkedin',
    }),
  );
  return { rows: page, more: ranked.length > skip + SUGGEST_TO_INVITE };
}

/** How many the student has already been shown, from the request: a whole number from 0 up, else 0. */
function shown(b: Record<string, unknown>, key: string): number {
  const v = Number(b[key]);
  return Number.isInteger(v) && v > 0 ? Math.min(v, SUGGEST_SHOWN_MAX) : 0;
}

async function suggest(ctx: Ctx): Promise<Response> {
  const me = ctx.userId!;
  const now = ctx.now();
  const u = await userLite(ctx.db, me);
  // "Show more": the batch after the ones already on screen, for either list
  const b = ctx.req.method === 'POST' ? await body(ctx, true) : {};
  const skipOrbit = shown(b, 'onOrbitShown');
  const skipInvite = shown(b, 'toInviteShown');
  const { hidden } = await sourcesFor(ctx.db, me, ctx.offered);
  const found = await candidates(ctx.db, me, {
    tied: true,
    limit: skipOrbit + SUGGEST_ON_ORBIT + 1,
    hidden,
    now,
  });
  // someone who already asked the student is under Requests, not suggested again beside it
  const ranked = found
    .filter((c) => !(c.rel_status === 'pending' && c.requested_by !== me))
    .sort(byCloseness(now));
  const onOrbit = ranked.slice(skipOrbit, skipOrbit + SUGGEST_ON_ORBIT).map((c) => view(c, me));
  const invite = await toInvite(ctx.db, me, u.school, now, skipInvite, hidden);
  const out: FriendsSuggestResponse = {
    onOrbit,
    toInvite: invite.rows,
    moreOnOrbit: ranked.length > skipOrbit + SUGGEST_ON_ORBIT,
    moreToInvite: invite.more,
  };
  return json(200, out);
}

async function search(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const me = ctx.userId!;
  const now = ctx.now();
  const q = typeof b.q === 'string' ? b.q.trim().replace(/\s+/g, ' ') : '';
  if (q.length < 2) throw badRequest('type at least two letters');
  if (q.length > 120) throw badRequest('that is too long to search for');
  const email = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(q) ? normalizeEmail(q) : undefined;
  const found = email
    ? await candidates(ctx.db, me, {
        tied: false,
        email,
        limit: 1,
        hidden: (await sourcesFor(ctx.db, me, ctx.offered)).hidden,
        now,
      })
    : await candidates(ctx.db, me, {
        tied: true,
        q,
        limit: SEARCH_RESULTS,
        hidden: (await sourcesFor(ctx.db, me, ctx.offered)).hidden,
        now,
      });
  const results = found
    .sort(byCloseness(now))
    .slice(0, SEARCH_RESULTS)
    .map((c) => view(c, me));
  const out: FriendsSearchResponse = { results };
  return json(200, out);
}

async function request(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const me = ctx.userId!;
  const otherId = uuid(b, 'userId');
  const db = ctx.db;
  const [other] = await db.sql<{
    id: string;
    email: string;
    full_name: string | null;
    first_name: string | null;
  }>`
    select id, email, full_name, first_name from orbit.users where id = ${otherId}::uuid and deleted_at is null`;
  if (!other) throw new HttpError(404, 'not_found', 'no such person on Orbit');
  // an id reaches the browser only in suggestions and search results, which hold only people with a tie or an exact
  // address the student typed
  const u = await userLite(db, me);
  // the same ceiling as invites: nobody sends requests to everyone a search can find
  const now = ctx.now();
  const [today] = await db.sql<{ n: number }>`
    select count(*)::int as n from orbit.friendships
     where requested_by = ${me}::uuid and status = 'pending'
       and created_at > ${new Date(now.getTime() - DAY_MS)}::timestamptz
       and not (a = ${other.id}::uuid or b = ${other.id}::uuid)`;
  if ((today?.n ?? 0) >= REQUESTS_PER_DAY)
    throw new HttpError(429, 'rate_limited', `at most ${REQUESTS_PER_DAY} requests a day`);
  const friendshipId = await requestFriendship(db, u, other.id, now);
  await db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${me}::uuid, 'user', 'friends.request', 'friendships', ${friendshipId}, ${{}}::jsonb)`;
  const out: FriendsRequestResponse = { friendshipId, name: nameOf(other) };
  return json(200, out);
}

async function link(ctx: Ctx): Promise<Response> {
  const b = await body(ctx, true);
  const me = ctx.userId!;
  const now = ctx.now();
  const db = ctx.db;
  if (b.reset === true)
    await db.sql`
      update orbit.friend_invites set status = 'revoked', answered_at = ${now}::timestamptz
       where from_user_id = ${me}::uuid and to_email is null and status = 'pending'`;
  // the link already out, while it has more than a day left
  const [open] = await db.sql<{ code: string; expires_at: Date | string }>`
    select code, expires_at from orbit.friend_invites
     where from_user_id = ${me}::uuid and to_email is null and status = 'pending'
       and expires_at > ${new Date(now.getTime() + DAY_MS)}::timestamptz
     order by created_at desc limit 1`;
  let code = open?.code;
  let expires = open ? new Date(open.expires_at) : undefined;
  if (!code) {
    code = '';
    while (code.length < 22) code += randomToken(24).replace(/[^A-Za-z0-9]/g, '');
    code = code.slice(0, 22);
    expires = new Date(now.getTime() + LINK_DAYS * DAY_MS);
    await db.sql`
      insert into orbit.friend_invites (from_user_id, to_email, code, status, created_at, expires_at)
      values (${me}::uuid, null, ${code}, 'pending', ${now}::timestamptz, ${expires}::timestamptz)`;
  }
  const out: FriendsLinkResponse = {
    code,
    link: `${ctx.env.appUrl}/friends/join/${code}`,
    expiresAt: iso(expires!)!,
  };
  return json(200, out);
}

export const friendDiscoverRoutes: Record<string, Route> = {
  '/friends/suggest': { method: 'GET|POST', auth: true, run: suggest },
  '/friends/search': { method: 'POST', auth: true, run: search },
  '/friends/request': { method: 'POST', auth: true, run: request },
  '/friends/link': { method: 'POST', auth: true, run: link },
};
