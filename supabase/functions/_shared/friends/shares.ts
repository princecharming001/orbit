/**
 * Friends (plan 29 Part A): the projection an owner's side rebuilds for their friends, the identity join that puts a
 * friend's person next to the viewer's own row for the same human (§A2.6), and what a friend may see of a row.
 *
 * The projection holds signal, never content: name, title, company, the public LinkedIn slug, school, whether the
 * person is the owner's alum, and a closeness word cut from tie_scores.share_score (the tie score of the owner's
 * LinkedIn history, shared context, notes and label alone, core shareScore). The join keys (member id, slug, a hash
 * of the address) stay on the server; the address itself is never stored here and never leaves.
 *
 * Reads are narrowed in the database, never in code: a count is counted there, a page is cut there, and a route asks
 * only for the rows that name its target or its company. A friend's whole projection (thousands of rows) leaves the
 * database only for the rare friend who shares "only at these companies", whose rule needs core's company names.
 */
import { shareCloseness, TIE_LABEL_MIDPOINTS } from '@orbit/core/scoring/tieScore';
import type { FriendCloseness, FriendShare, FriendShareMode } from '@orbit/core/server/api';
import { normalizeCompany, normalizeEmail } from '@orbit/core/text/normalize';
import { type SchoolGroupSlug, schoolGroup } from '@orbit/core/text/schoolGroups';
import { sha256Hex } from '../crypto.ts';
import type { Db } from '../db.ts';
import { NO_SOURCES, type SourcesInUse } from '../sources/states.ts';

/** The join key for an address: a hash of the normalized email, never the address. */
export function emailHash(email: string): Promise<string> {
  return sha256Hex(`orbit-friend:${normalizeEmail(email)}`);
}

/** One projection row as the table holds it. */
export type ShareRow = {
  owner_user_id: string;
  person_id: string;
  display_name: string;
  title: string | null;
  company: string | null;
  company_domain: string | null;
  linkedin_member_id: string | null;
  linkedin_slug: string | null;
  email_hash: string | null;
  school: string | null;
  is_alumni: boolean;
  closeness: number;
  /** the public profile photo link, for the intro box's rows */
  photo_url?: string | null;
  updated_at?: Date | string;
  /** the 0 to 100 score, read only for the owner's own view (`SharesPageQuery.scored`) */
  score?: number;
};

/** What a friend may read of a row (plan 29 §A1): never a join key beyond the public slug. */
export function publicShare(r: ShareRow): FriendShare {
  return {
    personId: r.person_id,
    displayName: r.display_name,
    title: r.title,
    company: r.company,
    companyDomain: r.company_domain,
    linkedinSlug: r.linkedin_slug,
    school: r.school,
    isAlumni: r.is_alumni,
    closeness: Math.max(1, Math.min(3, Number(r.closeness))) as FriendCloseness,
    photoUrl: r.photo_url ?? null,
  };
}

/** The rows an owner's mode lets a friend see: all, only those at the chosen companies, or none. */
export function underMode<T extends { company: string | null; company_domain: string | null }>(
  rows: T[],
  mode: FriendShareMode,
  domains: readonly string[],
): T[] {
  if (mode === 'none') return [];
  if (mode === 'all') return rows;
  const want = new Set(domains.map((d) => d.toLowerCase().trim()).filter(Boolean));
  const names = new Set([...want].map((d) => normalizeCompany(d.replace(/\.[a-z]+$/, ''))).filter(Boolean));
  return rows.filter(
    (r) =>
      (r.company_domain && want.has(r.company_domain.toLowerCase())) ||
      (r.company && names.has(normalizeCompany(r.company))),
  );
}

/**
 * The sources that are Google's. A person Orbit knows only from these (a name read off a mail header, a calendar
 * guest) is never projected: nothing derived from Gmail, Calendar or Meet is in what a friend sees (the privacy page,
 * plan 10 §2), and such a person's name, company and very existence are.
 */
export const GOOGLE_SOURCES = ['gmail', 'calendar', 'contacts', 'meet', 'google_meet'] as const;

/**
 * The sources that say Orbit looked someone up or was told about them (a route's target, a search result the owner
 * saved, an enrichment), not that the owner knows them. A person with nothing else is shared only once the owner has
 * rated how close they are: a friend was offered "Ana knows Dan" for someone Ana had only searched for.
 */
export const LOOKUP_SOURCES = [
  'paths',
  'village',
  'sourcing',
  'exa',
  'apollo',
  'web',
  'unipile',
  'yc',
  'discover',
  'facet_search',
  'semantic_scholar',
  'enrichment',
  'linkedin_search',
  'linkedin_profile',
  'recommendation',
  'note',
] as const;

const SHARE_COLUMNS = [
  'display_name',
  'title',
  'company',
  'company_domain',
  'linkedin_member_id',
  'linkedin_slug',
  'email_hash',
  'school',
  'is_alumni',
  'closeness',
  'photo_url',
] as const;

/**
 * Rebuild one owner's projection in a single transaction (plan 29 §A4): every person they have who may be shared, with
 * the closeness word from share_score (the label's midpoint stands in until the scorer has run). Private, hidden and
 * do-not-contact people, merged or deleted rows and anyone with nothing to join on are left out; the database's own
 * guard refuses them too. Plan 43: so are people not listed (made from an account, no real exchange yet), and people
 * known only from an optional source the owner has out of use. Left out as well: people known only from Gmail or
 * Calendar (GOOGLE_SOURCES), people Orbit only looked up (LOOKUP_SOURCES) until the owner rates them, and anyone
 * flagged as a cold pitch, who is not someone the owner knows.
 *
 * Only what changed is written: a row that reads the same is left alone, one that is gone is deleted. A nightly
 * rebuild of a few thousand people used to delete and insert every one of them.
 */
export async function refreshFriendShares(
  db: Db,
  ownerId: string,
  now: Date,
  src: SourcesInUse = NO_SOURCES,
): Promise<number> {
  const rows = await db.sql<{
    id: string;
    display_name: string;
    title: string | null;
    headline: string | null;
    org_raw: string | null;
    org_name: string | null;
    domains: string[] | null;
    school: string | null;
    is_alumni: boolean;
    linkedin_member_id: string | null;
    linkedin_slug: string | null;
    primary_email: string | null;
    share_score: number | null;
    label: number | null;
    photo_url: string | null;
  }>`
    select p.id, p.display_name, p.title, p.headline, p.org_raw, o.name as org_name, o.domains, p.school, p.is_alumni,
           p.photo_url,
           p.linkedin_member_id, p.linkedin_slug, p.primary_email, ts.share_score::int as share_score,
           tl.closeness::int as label
      from orbit.people p
      left join orbit.organizations o on o.id = p.org_id
      left join orbit.tie_scores ts on ts.user_id = p.user_id and ts.person_id = p.id
      left join orbit.tie_labels tl on tl.user_id = p.user_id and tl.person_id = p.id
     where p.user_id = ${ownerId}::uuid and not p.is_self and p.deleted_at is null and p.merged_into is null
       and p.hidden_at is null and not p.do_not_contact and not p.private and p.listed
       and orbit.person_in_use(p.sources, p.source_account, ${src.hidden}::text[])
       and not (coalesce(p.sources, '{}') <> '{}' and p.sources <@ ${[...GOOGLE_SOURCES]}::text[])
       and (tl.person_id is not null
            or not (coalesce(p.sources, '{}') <> '{}'
                    and p.sources <@ ${[...GOOGLE_SOURCES, ...LOOKUP_SOURCES]}::text[]))
       and p.cold_pitch ->> 'verdict' is distinct from 'pitch'`;
  const identities = await db.sql<{ person_id: string; kind: string; value_norm: string }>`
    select person_id, kind, value_norm from orbit.person_identities
     where user_id = ${ownerId}::uuid and kind in ('email', 'linkedin_member', 'linkedin_slug')`;
  const byPerson = new Map<string, { email?: string; member?: string; slug?: string }>();
  for (const i of identities) {
    const cur = byPerson.get(i.person_id) ?? {};
    if (i.kind === 'email' && !cur.email) cur.email = i.value_norm;
    if (i.kind === 'linkedin_member' && !cur.member) cur.member = i.value_norm;
    if (i.kind === 'linkedin_slug' && !cur.slug) cur.slug = i.value_norm;
    byPerson.set(i.person_id, cur);
  }
  const out: ShareRow[] = [];
  for (const r of rows) {
    const ids = byPerson.get(r.id) ?? {};
    const member = r.linkedin_member_id ?? ids.member ?? null;
    const slug = (r.linkedin_slug ?? ids.slug)?.toLowerCase() ?? null;
    const email = r.primary_email ?? ids.email;
    const hash = email?.includes('@') ? await emailHash(email) : null;
    if (!member && !slug && !hash) continue;
    const closeness: FriendCloseness =
      r.share_score !== null
        ? shareCloseness(r.share_score)
        : r.label && TIE_LABEL_MIDPOINTS[r.label] !== undefined
          ? shareCloseness(TIE_LABEL_MIDPOINTS[r.label]!)
          : 1;
    out.push({
      owner_user_id: ownerId,
      person_id: r.id,
      display_name: r.display_name,
      title: r.title ?? r.headline ?? null,
      company: r.org_name ?? r.org_raw ?? null,
      company_domain: r.domains?.[0]?.toLowerCase() ?? null,
      linkedin_member_id: member,
      linkedin_slug: slug,
      email_hash: hash,
      school: r.school ?? null,
      is_alumni: !!r.is_alumni,
      closeness,
      photo_url: r.photo_url ?? null,
    });
  }
  const changed = SHARE_COLUMNS.map((c) => `orbit.friend_shares.${c}`).join(', ');
  const incoming = SHARE_COLUMNS.map((c) => `excluded.${c}`).join(', ');
  await db.begin(async (tx) => {
    await tx.sql`
      delete from orbit.friend_shares
       where owner_user_id = ${ownerId}::uuid and person_id <> all(${out.map((r) => r.person_id)}::uuid[])`;
    for (let i = 0; i < out.length; i += 1000) {
      const json = JSON.stringify(out.slice(i, i + 1000));
      await tx.query(
        `insert into orbit.friend_shares (owner_user_id, person_id, display_name, title, company, company_domain,
                                          linkedin_member_id, linkedin_slug, email_hash, school, is_alumni, closeness,
                                          photo_url, updated_at)
         select $1::uuid, (r ->> 'person_id')::uuid, r ->> 'display_name', r ->> 'title', r ->> 'company',
                r ->> 'company_domain', r ->> 'linkedin_member_id', r ->> 'linkedin_slug', r ->> 'email_hash',
                r ->> 'school', (r ->> 'is_alumni')::boolean, (r ->> 'closeness')::smallint, r ->> 'photo_url',
                $3::timestamptz
           from jsonb_array_elements($2::jsonb) r
         on conflict (owner_user_id, person_id) do update set
           ${SHARE_COLUMNS.map((c) => `${c} = excluded.${c}`).join(', ')}, updated_at = excluded.updated_at
         where (${changed}) is distinct from (${incoming})`,
        [ownerId, json, now],
      );
    }
  });
  return out.length;
}

/**
 * The dedupe key for one owner's refresh after one event. orbit.enqueue drops a key that ran in the last 24 hours, so
 * a fixed key let one refresh a day through and a later accept or a new backfill waited for the nightly run. The
 * events are rare (an accept, a settings change, a full re-score), so each gets its own key.
 */
export function shareRefreshKey(ownerId: string, now: Date, why = 'change'): string {
  return `friends:refresh:${ownerId}:${why}:${now.getTime()}`;
}

/**
 * Whether anyone may read the owner's projection: an active friend, or a school group they are in (its other members
 * read it too). The only cases where the projection is worth rebuilding.
 */
export async function hasActiveFriend(db: Db, ownerId: string): Promise<boolean> {
  const [r] = await db.sql<{ ok: boolean }>`
    select exists (select 1 from orbit.friendships f
                    where f.status = 'active' and (f.a = ${ownerId}::uuid or f.b = ${ownerId}::uuid))
        or exists (select 1 from orbit.group_members g
                    where g.user_id = ${ownerId}::uuid and g.status = 'member') as ok`;
  return !!r?.ok;
}

/** Someone whose people the viewer may read: a friend who shares, or a classmate in a school group they both joined. */
export interface SharingFriend {
  /** the friendship between the two; null for a classmate who is not a friend */
  friendshipId: string | null;
  userId: string;
  name: string;
  firstName: string;
  mode: FriendShareMode;
  domains: string[];
  /**
   * The school group the viewer and they are both in, when there is one. A member shares everyone they share with
   * the group, so a friend who is also a classmate reads as `mode: 'all'` whatever their friendship says.
   */
  group?: { slug: SchoolGroupSlug; short: string };
}

/** What stands in a sentence after the name: "Ana (friend)", "Dev (Berkeley)". A friend is a friend first. */
export function sharingLabel(f: Pick<SharingFriend, 'friendshipId' | 'group'>): string {
  return f.friendshipId || !f.group ? 'friend' : f.group.short;
}

/**
 * Everyone whose projection the viewer may read: their active friends whose side shares something, and the other
 * members of the school groups the viewer is in. The one place this is decided for every read of a route, a page or
 * a count; orbit.friend_visible says the same for one pair.
 */
export async function sharingFriends(db: Db, viewerId: string): Promise<SharingFriend[]> {
  const rows = await db.sql<{
    friendship_id: string | null;
    user_id: string;
    full_name: string | null;
    first_name: string | null;
    email: string;
    mode: FriendShareMode | null;
    company_domains: string[] | null;
    group_slug: string | null;
  }>`
    with f as (
      select f.id as friendship_id, case when f.a = ${viewerId}::uuid then f.b else f.a end as other
        from orbit.friendships f
       where f.status = 'active' and (f.a = ${viewerId}::uuid or f.b = ${viewerId}::uuid)),
    g as (
      select b.user_id as other, min(b.group_slug) as group_slug
        from orbit.group_members a
        join orbit.group_members b on b.group_slug = a.group_slug and b.user_id <> a.user_id and b.status = 'member'
       where a.user_id = ${viewerId}::uuid and a.status = 'member'
         -- two students with a block between them never read each other, group or no group
         and not exists (select 1 from orbit.friendships x
                          where x.status = 'blocked' and ((x.a = a.user_id and x.b = b.user_id)
                                                       or (x.a = b.user_id and x.b = a.user_id)))
       group by b.user_id)
    select f.friendship_id, u.id as user_id, u.full_name, u.first_name, u.email, s.mode, s.company_domains,
           g.group_slug
      from (select other from f union select other from g) o
      join orbit.users u on u.id = o.other and u.deleted_at is null
      left join f on f.other = u.id
      left join orbit.friend_share_settings s on s.friendship_id = f.friendship_id and s.owner_user_id = u.id
      left join g on g.other = u.id
     where g.other is not null or coalesce(s.mode, 'none') <> 'none'`;
  return rows.map((r) => {
    const name = r.full_name?.trim() || r.first_name?.trim() || r.email.split('@')[0]!;
    const group = schoolGroup(r.group_slug);
    return {
      friendshipId: r.friendship_id,
      userId: r.user_id,
      name,
      firstName: r.first_name?.trim() || name.split(/\s+/)[0]!,
      mode: group ? 'all' : (r.mode ?? 'none'),
      domains: group ? [] : (r.company_domains ?? []),
      ...(group ? { group: { slug: group.slug, short: group.short } } : {}),
    };
  });
}

export const SHARE_SELECT = `s.owner_user_id, s.person_id, s.display_name, s.title, s.company, s.company_domain,
       s.linkedin_member_id, s.linkedin_slug, s.email_hash, s.school, s.is_alumni, s.closeness::int as closeness,
       s.photo_url, s.updated_at`;

/**
 * The rows one friend lets the viewer see (the friend's own mode applied), every one of them. Checks nothing: call
 * after friend_visible. Only for a caller that needs them all; a count, a page or a route asks the database for less
 * (`shareCounts`, `sharesPage`, `sharesByKeys`, `sharesAtCompany`).
 */
export async function visibleShares(db: Db, friend: SharingFriend): Promise<ShareRow[]> {
  const rows = await db.query<ShareRow>(
    `select ${SHARE_SELECT} from orbit.friend_shares s where s.owner_user_id = $1::uuid order by s.display_name`,
    [friend.userId],
  );
  return underMode(rows, friend.mode, friend.domains);
}

/**
 * The person ids a friend's mode lets the viewer see: null when it is everyone (the usual case, nothing is read), an
 * empty list for nothing, and for "only at these companies" the ids the rule keeps (it needs core's company names, so
 * the friend's companies are read once, three short columns).
 */
export async function modeIds(db: Db, friend: SharingFriend): Promise<string[] | null> {
  if (friend.mode === 'all') return null;
  if (friend.mode === 'none') return [];
  const rows = await db.sql<{ person_id: string; company: string | null; company_domain: string | null }>`
    select person_id, company, company_domain from orbit.friend_shares
     where owner_user_id = ${friend.userId}::uuid and company is not null`;
  return underMode(rows, friend.mode, friend.domains).map((r) => r.person_id);
}

/** What the Friends tab says of one friend's network: how many people, how many they are close to, how many at each target. */
export interface ShareCount {
  visible: number;
  /** people the friend is close to (the strongest of the three words) */
  close: number;
  /** per target company (lowercased): how many of the friend's people are there */
  at: Map<string, number>;
}

/**
 * The counts for every friend at once, counted in the database: two statements however many friends there are and
 * however large their networks (it was every row of every friend, read to be counted).
 */
export async function shareCounts(
  db: Db,
  friends: readonly SharingFriend[],
  targets: readonly string[],
): Promise<Map<string, ShareCount>> {
  const out = new Map<string, ShareCount>();
  for (const f of friends) out.set(f.userId, { visible: 0, close: 0, at: new Map() });
  const sharing = friends.filter((f) => f.mode !== 'none');
  if (!sharing.length) return out;
  const names = [...new Set(targets.map((t) => t.trim().toLowerCase()))];
  const whole = sharing.filter((f) => f.mode === 'all').map((f) => f.userId);
  if (whole.length) {
    const totals = await db.sql<{ owner_user_id: string; n: number; close: number }>`
      select owner_user_id, count(*)::int as n, (count(*) filter (where closeness = 3))::int as close
        from orbit.friend_shares where owner_user_id = any(${whole}::uuid[]) group by owner_user_id`;
    for (const r of totals) {
      const c = out.get(r.owner_user_id)!;
      c.visible = r.n;
      c.close = r.close;
    }
    if (names.length) {
      const at = await db.sql<{ owner_user_id: string; company: string; n: number }>`
        select owner_user_id, lower(btrim(company)) as company, count(*)::int as n
          from orbit.friend_shares
         where owner_user_id = any(${whole}::uuid[]) and company is not null
           and lower(btrim(company)) = any(${names}::text[])
         group by owner_user_id, lower(btrim(company))`;
      for (const r of at) out.get(r.owner_user_id)!.at.set(r.company, r.n);
    }
  }
  // "only at these companies": the rule is core's, so those few friends' companies are read and counted here
  for (const f of sharing.filter((x) => x.mode === 'companies')) {
    const rows = await db.sql<{ company: string | null; company_domain: string | null; closeness: number }>`
      select company, company_domain, closeness::int as closeness from orbit.friend_shares
       where owner_user_id = ${f.userId}::uuid and company is not null`;
    const c = out.get(f.userId)!;
    for (const r of underMode(rows, f.mode, f.domains)) {
      c.visible++;
      if (r.closeness === 3) c.close++;
      const key = r.company?.trim().toLowerCase();
      if (key && names.includes(key)) c.at.set(key, (c.at.get(key) ?? 0) + 1);
    }
  }
  return out;
}

export interface SharesPageQuery {
  /** only people at this company (its name or its domain, exactly) */
  company?: string;
  /** a name, a company or a title, any part of it */
  q?: string;
  /** only these people */
  personIds?: readonly string[];
  /** only people known at least this well: 2 is "knows well" and closer, 3 is "close" */
  minCloseness?: number;
  /** leave out whoever these keys name (the viewer, who is among their friend's people too) */
  without?: Pick<PersonKeys, 'members' | 'slugs' | 'emailHashes'>;
  /** company names that come first among people known equally well (the viewer's target companies) */
  first?: readonly string[];
  offset?: number;
  limit: number;
  /** the owner's own view: each row with its 0 to 100 score, the highest first. Never set for a friend's read. */
  scored?: boolean;
  /** with `scored`: only rows whose score is in this range, both ends included */
  minScore?: number;
  maxScore?: number;
}

/**
 * The score behind a row's closeness word (tie_scores.share_score). A row the scorer has not reached stands at the
 * middle of its word's band, so it is never missing from a range that holds its word.
 */
export const ROW_SCORE = `coalesce((select ts.share_score::int from orbit.tie_scores ts
        where ts.user_id = s.owner_user_id and ts.person_id = s.person_id),
      case s.closeness when 3 then 70 when 2 then 50 else 10 end)`;

/**
 * One page of what a friend lets the viewer see, cut in the database: the people the friend is closest to first (who
 * they can really introduce). The word goes first and the score behind it orders the people under one word, so a
 * friend who is close to three hundred people does not list them by the alphabet; the score itself is only sorted by
 * here, never selected. Among equals, those at the viewer's target companies, then by name. `total` is every match. Checks nothing: call after friend_visible.
 */
export async function sharesPage(
  db: Db,
  friend: SharingFriend,
  o: SharesPageQuery,
): Promise<{ rows: ShareRow[]; total: number }> {
  return ownerPage(db, friend.userId, await modeIds(db, friend), o);
}

/** One page of an owner's projection, under the ids a mode allows (null: all of it). */
export async function ownerPage(
  db: Db,
  ownerId: string,
  allowed: string[] | null,
  o: SharesPageQuery,
): Promise<{ rows: ShareRow[]; total: number }> {
  if (allowed && !allowed.length) return { rows: [], total: 0 };
  const company = o.company?.trim().toLowerCase() || null;
  const q = o.q?.trim().toLowerCase();
  const like = q ? `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
  const params: unknown[] = [
    ownerId,
    allowed,
    company,
    like,
    o.personIds?.length ? [...o.personIds] : null,
    o.minCloseness ?? null,
    o.without?.members ?? [],
    o.without?.slugs ?? [],
    o.without?.emailHashes ?? [],
  ];
  const ranged = !!o.scored && (o.minScore !== undefined || o.maxScore !== undefined);
  // whole numbers from the caller's own clamp, written in as numbers
  const range = ranged
    ? ` and ${ROW_SCORE} between ${Math.floor(Number(o.minScore ?? 0))} and ${Math.floor(Number(o.maxScore ?? 100))}`
    : '';
  const where = `s.owner_user_id = $1::uuid
        and ($2::uuid[] is null or s.person_id = any($2::uuid[]))
        and ($3::text is null or lower(btrim(s.company)) = $3 or lower(s.company_domain) = $3)
        and ($4::text is null or lower(s.display_name) like $4 or lower(s.company) like $4 or lower(s.title) like $4)
        and ($5::uuid[] is null or s.person_id = any($5::uuid[]))
        and ($6::int is null or s.closeness >= $6)
        and coalesce(s.linkedin_member_id = any($7::text[]), false) is false
        and coalesce(lower(s.linkedin_slug) = any($8::text[]), false) is false
        and coalesce(s.email_hash = any($9::text[]), false) is false${range}`;
  const counted = db.query<{ n: number }>(
    `select count(*)::int as n from orbit.friend_shares s where ${where}`,
    params,
  );
  if (o.limit <= 0) return { rows: [], total: (await counted)[0]?.n ?? 0 };
  const offset = Math.max(0, o.offset ?? 0);
  const first = [...new Set((o.first ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean))];
  // the count and the page at the same time: a page past the end is simply empty
  const [count, rows] = await Promise.all([
    counted,
    db.query<ShareRow>(
      `select ${SHARE_SELECT}${o.scored ? `, ${ROW_SCORE} as score` : ''} from orbit.friend_shares s
        where ${where}
        order by s.closeness desc, ${o.scored ? 'score' : ROW_SCORE} desc,
                 ${first.length ? 'case when lower(btrim(s.company)) = any($12::text[]) then 0 else 1 end,' : ''}
                 s.display_name, s.person_id
        limit $10 offset $11`,
      [...params, o.limit, offset, ...(first.length ? [first] : [])],
    ),
  ]);
  const total = count[0]?.n ?? 0;
  return { rows, total };
}

/** A friend's row with whose it is. */
export interface FriendShareRow {
  friend: SharingFriend;
  share: ShareRow;
}

/** The identity keys a person can be joined on: member ids, slugs (lowercased), address hashes, and their name. */
export interface PersonKeys {
  members: string[];
  slugs: string[];
  emailHashes: string[];
  /** lower(trim(display name)), for the name-and-company match */
  names: string[];
}

/** Apply each friend's own mode to rows read for several friends at once. */
export function underModes(friends: readonly SharingFriend[], rows: ShareRow[]): FriendShareRow[] {
  const byOwner = new Map<string, ShareRow[]>();
  for (const r of rows) {
    const mine = byOwner.get(r.owner_user_id);
    if (mine) mine.push(r);
    else byOwner.set(r.owner_user_id, [r]);
  }
  const out: FriendShareRow[] = [];
  for (const friend of friends) {
    const mine = byOwner.get(friend.userId);
    if (!mine?.length) continue;
    for (const share of underMode(mine, friend.mode, friend.domains)) out.push({ friend, share });
  }
  return out;
}

/**
 * The rows, among these friends' projections, that could be one person: they carry one of the person's member ids,
 * slugs or address hashes, or the same name. Each arm reads its own index; nothing else leaves the database. The
 * caller still decides which really are that person (`matchShares`).
 */
export async function sharesByKeys(
  db: Db,
  friends: readonly SharingFriend[],
  keys: PersonKeys,
): Promise<FriendShareRow[]> {
  const owners = friends.filter((f) => f.mode !== 'none').map((f) => f.userId);
  if (!owners.length) return [];
  if (!keys.members.length && !keys.slugs.length && !keys.emailHashes.length && !keys.names.length) return [];
  const rows = await db.query<ShareRow>(
    `select ${SHARE_SELECT} from orbit.friend_shares s
      where s.owner_user_id = any($1::uuid[]) and s.linkedin_member_id = any($2::text[])
     union
     select ${SHARE_SELECT} from orbit.friend_shares s
      where s.owner_user_id = any($1::uuid[]) and lower(s.linkedin_slug) = any($3::text[])
     union
     select ${SHARE_SELECT} from orbit.friend_shares s
      where s.owner_user_id = any($1::uuid[]) and s.email_hash = any($4::text[])
     union
     select ${SHARE_SELECT} from orbit.friend_shares s
      where s.owner_user_id = any($1::uuid[]) and s.company is not null
        and lower(btrim(s.display_name)) = any($5::text[])`,
    [owners, keys.members, keys.slugs, keys.emailHashes, keys.names],
  );
  return underModes(friends, rows);
}

/** The rows, among these friends' projections, at one company: by its domain, or by its name exactly. */
export async function sharesAtCompany(
  db: Db,
  friends: readonly SharingFriend[],
  company: string,
  domain?: string,
): Promise<FriendShareRow[]> {
  const owners = friends.filter((f) => f.mode !== 'none').map((f) => f.userId);
  const name = company.trim().toLowerCase();
  const dom = domain?.trim().toLowerCase() || null;
  if (!owners.length || (!name && !dom)) return [];
  const rows = await db.query<ShareRow>(
    `select ${SHARE_SELECT} from orbit.friend_shares s
      where s.owner_user_id = any($1::uuid[])
        and (($2::text <> '' and lower(btrim(s.company)) = $2)
             or ($3::text is not null and lower(s.company_domain) = $3))
      order by s.owner_user_id, s.display_name, s.person_id`,
    [owners, name, dom],
  );
  return underModes(friends, rows);
}

/**
 * What names the viewer themselves in someone else's network: their own LinkedIn member id and slug, and the hash of
 * each of their own addresses. A friend who has the viewer among their people shares that row like any other; it is
 * never a route ("Ana knows you") nor a person at a company.
 */
export async function selfKeys(db: Db, viewerId: string): Promise<PersonKeys> {
  return accountKeys(db, [viewerId]);
}

/** The same for several Orbit accounts at once, all their keys together, in one statement however many there are. */
export async function accountKeys(db: Db, userIds: readonly string[]): Promise<PersonKeys> {
  const ids = [...userIds];
  const rows = await db.sql<{ kind: string; value: string | null }>`
    select 'email' as kind, email as value from orbit.users where id = any(${ids}::uuid[])
    union all
    select 'email', p.primary_email from orbit.people p
     where p.user_id = any(${ids}::uuid[]) and p.is_self and p.primary_email is not null
    union all
    select 'linkedin_member', p.linkedin_member_id from orbit.people p
     where p.user_id = any(${ids}::uuid[]) and p.is_self and p.linkedin_member_id is not null
    union all
    select 'linkedin_slug', p.linkedin_slug from orbit.people p
     where p.user_id = any(${ids}::uuid[]) and p.is_self and p.linkedin_slug is not null
    union all
    select i.kind, i.value_norm from orbit.person_identities i
      join orbit.people p on p.id = i.person_id and p.is_self
     where i.user_id = any(${ids}::uuid[]) and i.kind in ('email', 'linkedin_member', 'linkedin_slug')`;
  const keys: PersonKeys = { members: [], slugs: [], emailHashes: [], names: [] };
  for (const r of rows) {
    if (!r.value) continue;
    if (r.kind === 'linkedin_member') keys.members.push(r.value);
    else if (r.kind === 'linkedin_slug') keys.slugs.push(r.value.toLowerCase());
    else if (r.value.includes('@')) keys.emailHashes.push(await emailHash(r.value));
  }
  return keys;
}

/** Whether a shared row is the person these keys name (by an exact identity, never by name). */
export function hasKey(
  s: Pick<ShareRow, 'linkedin_member_id' | 'linkedin_slug' | 'email_hash'>,
  keys: PersonKeys,
): boolean {
  return (
    (!!s.linkedin_member_id && keys.members.includes(s.linkedin_member_id)) ||
    (!!s.linkedin_slug && keys.slugs.includes(s.linkedin_slug.toLowerCase())) ||
    (!!s.email_hash && keys.emailHashes.includes(s.email_hash))
  );
}

/** The keys of one of the viewer's own people, for asking friends' projections about them. */
export async function personKeys(db: Db, viewerId: string, personId: string): Promise<PersonKeys> {
  const [p] = await db.sql<{
    display_name: string;
    linkedin_member_id: string | null;
    linkedin_slug: string | null;
    primary_email: string | null;
  }>`
    select display_name, linkedin_member_id, linkedin_slug, primary_email from orbit.people
     where id = ${personId}::uuid and user_id = ${viewerId}::uuid`;
  const keys: PersonKeys = { members: [], slugs: [], emailHashes: [], names: [] };
  if (!p) return keys;
  const identities = await db.sql<{ kind: string; value_norm: string }>`
    select kind, value_norm from orbit.person_identities
     where user_id = ${viewerId}::uuid and person_id = ${personId}::uuid
       and kind in ('email', 'linkedin_member', 'linkedin_slug')`;
  const emails = new Set<string>();
  if (p.linkedin_member_id) keys.members.push(p.linkedin_member_id);
  if (p.linkedin_slug) keys.slugs.push(p.linkedin_slug.toLowerCase());
  if (p.primary_email?.includes('@')) emails.add(normalizeEmail(p.primary_email));
  for (const i of identities) {
    if (i.kind === 'linkedin_member' && !keys.members.includes(i.value_norm)) keys.members.push(i.value_norm);
    if (i.kind === 'linkedin_slug' && !keys.slugs.includes(i.value_norm.toLowerCase()))
      keys.slugs.push(i.value_norm.toLowerCase());
    if (i.kind === 'email') emails.add(i.value_norm);
  }
  for (const e of emails) keys.emailHashes.push(await emailHash(e));
  const name = p.display_name.trim().toLowerCase();
  if (name) keys.names.push(name);
  return keys;
}

type Joinable = Pick<
  ShareRow,
  'person_id' | 'display_name' | 'company' | 'linkedin_member_id' | 'linkedin_slug' | 'email_hash'
>;

/**
 * The identity join (plan 29 §A2.6): a friend's shared person matched to the viewer's own row for the same human by
 * LinkedIn member id, then slug, then the hashed address, then an exact name at the same company. Returns the
 * viewer's person id per shared person id, for the shares that match.
 *
 * Only the viewer's people who could match are read: those carrying one of the shares' member ids, slugs or names.
 * Addresses are read (two short columns, hashed here) only when a share with an address hash is still unmatched.
 * It used to read every person and every identity the viewer has, for one share.
 */
export async function matchShares(
  db: Db,
  viewerId: string,
  shares: readonly Joinable[],
  hidden: readonly string[] = NO_SOURCES.hidden,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!shares.length) return out;
  const uniq = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))];
  const members = uniq(shares.map((s) => s.linkedin_member_id));
  const slugs = uniq(shares.map((s) => s.linkedin_slug?.toLowerCase()));
  const names = uniq(shares.map((s) => (s.company ? s.display_name.trim().toLowerCase() : null)));
  const off = [...hidden];
  const people = await db.sql<{
    id: string;
    display_name: string;
    org_raw: string | null;
    org_name: string | null;
    linkedin_member_id: string | null;
    linkedin_slug: string | null;
  }>`
    select p.id, p.display_name, p.org_raw, o.name as org_name, p.linkedin_member_id, p.linkedin_slug
      from orbit.people p left join orbit.organizations o on o.id = p.org_id
     where p.user_id = ${viewerId}::uuid and not p.is_self and p.deleted_at is null and p.merged_into is null
       and orbit.person_in_use(p.sources, p.source_account, ${off}::text[])
       and (p.linkedin_member_id = any(${members}::text[]) or lower(p.linkedin_slug) = any(${slugs}::text[])
            or lower(btrim(p.display_name)) = any(${names}::text[]))`;
  const identities =
    members.length || slugs.length
      ? await db.sql<{ person_id: string; kind: string; value_norm: string }>`
          select i.person_id, i.kind, i.value_norm from orbit.person_identities i
           where i.user_id = ${viewerId}::uuid
             and ((i.kind = 'linkedin_member' and i.value_norm = any(${members}::text[]))
               or (i.kind = 'linkedin_slug' and lower(i.value_norm) = any(${slugs}::text[])))
             and not exists (select 1 from orbit.people q where q.id = i.person_id
                              and (q.is_self or not orbit.person_in_use(q.sources, q.source_account, ${off}::text[])))`
      : [];
  const byMember = new Map<string, string>();
  const bySlug = new Map<string, string>();
  const byName = new Map<string, string[]>();
  for (const p of people) {
    if (p.linkedin_member_id) byMember.set(p.linkedin_member_id, p.id);
    if (p.linkedin_slug) bySlug.set(p.linkedin_slug.toLowerCase(), p.id);
    const key = `${p.display_name.trim().toLowerCase()}|${normalizeCompany(p.org_name ?? p.org_raw)}`;
    byName.set(key, [...(byName.get(key) ?? []), p.id]);
  }
  for (const i of identities) {
    if (i.kind === 'linkedin_member' && !byMember.has(i.value_norm)) byMember.set(i.value_norm, i.person_id);
    if (i.kind === 'linkedin_slug' && !bySlug.has(i.value_norm.toLowerCase()))
      bySlug.set(i.value_norm.toLowerCase(), i.person_id);
  }
  const strong = (s: Joinable) =>
    (s.linkedin_member_id && byMember.get(s.linkedin_member_id)) ||
    (s.linkedin_slug && bySlug.get(s.linkedin_slug.toLowerCase())) ||
    undefined;
  // hashes only for the addresses the still unmatched shares carry: one pass over the viewer's addresses
  const wanted = new Set(shares.filter((s) => !strong(s) && s.email_hash).map((s) => s.email_hash as string));
  const byHash = new Map<string, string>();
  if (wanted.size) {
    const emails = await db.sql<{ person_id: string; email: string; main: boolean }>`
      select p.id as person_id, p.primary_email as email, true as main from orbit.people p
       where p.user_id = ${viewerId}::uuid and not p.is_self and p.deleted_at is null and p.merged_into is null
         and p.primary_email is not null
         and orbit.person_in_use(p.sources, p.source_account, ${off}::text[])
      union all
      select i.person_id, i.value_norm, false from orbit.person_identities i
       where i.user_id = ${viewerId}::uuid and i.kind = 'email'
         and not exists (select 1 from orbit.people q where q.id = i.person_id
                          and (q.is_self or not orbit.person_in_use(q.sources, q.source_account, ${off}::text[])))`;
    const byEmail = new Map<string, string>();
    for (const e of emails)
      if (e.main && e.email.includes('@')) byEmail.set(normalizeEmail(e.email), e.person_id);
    for (const e of emails) if (!e.main && !byEmail.has(e.email)) byEmail.set(e.email, e.person_id);
    for (const [email, id] of byEmail) {
      const h = await emailHash(email);
      if (wanted.has(h) && !byHash.has(h)) byHash.set(h, id);
    }
  }
  for (const s of shares) {
    const hit =
      strong(s) ||
      (s.email_hash && byHash.get(s.email_hash)) ||
      (() => {
        if (!s.company) return undefined;
        const ids = byName.get(`${s.display_name.trim().toLowerCase()}|${normalizeCompany(s.company)}`);
        return ids?.length === 1 ? ids[0] : undefined;
      })();
    if (hit) out.set(s.person_id, hit);
  }
  return out;
}

/**
 * The same human shared by more than one friend, and not one of the viewer's own people: one person, not one per
 * friend. Rows are joined by member id, slug or address hash; a row with none of those, by the same name at the same
 * company. Returns, per shared person id, the id that stands for the group (the smallest, so it is the same on every
 * read).
 */
export function samePeople(shares: readonly Joinable[]): Map<string, string> {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const join = (a: string, b: string) => {
    const [x, y] = [find(a), find(b)];
    if (x === y) return;
    if (x < y) parent.set(y, x);
    else parent.set(x, y);
  };
  const seen = new Map<string, string>();
  for (const s of shares) {
    if (!parent.has(s.person_id)) parent.set(s.person_id, s.person_id);
    const keys = [
      s.linkedin_member_id ? `m:${s.linkedin_member_id}` : null,
      s.linkedin_slug ? `s:${s.linkedin_slug.toLowerCase()}` : null,
      s.email_hash ? `e:${s.email_hash}` : null,
    ].filter((k): k is string => !!k);
    for (const k of keys) {
      const first = seen.get(k);
      if (first) join(first, s.person_id);
      else seen.set(k, s.person_id);
    }
  }
  const out = new Map<string, string>();
  for (const s of shares) out.set(s.person_id, find(s.person_id));
  return out;
}

/** The hop chance a closeness word stands for (plan 29 §A4): the HOP_WEIGHTS scale of ties.ts. */
export const CLOSENESS_P: Record<FriendCloseness, number> = { 1: 0.35, 2: 0.6, 3: 0.85 };
/** How a friend's closeness reads in a route: "knows Dan", "knows Dan well", "is close to Dan". */
export function closenessPhrase(closeness: FriendCloseness, firstName: string): string {
  return closeness === 3
    ? `is close to ${firstName}`
    : closeness === 2
      ? `knows ${firstName} well`
      : `knows ${firstName}`;
}

/** A friend's user id as a route node, and back. */
export const friendNode = (userId: string) => `friend:${userId}`;
export const friendPersonNode = (personId: string) => `friend_person:${personId}`;
export const isFriendNode = (id: string) => id.startsWith('friend:');
