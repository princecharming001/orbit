/**
 * Several people's networks searched as one (Friends, the magnifier): the friends the viewer picked, and any of the
 * viewer's own people, on Orbit or not.
 *
 * A friend's people are the friend's own projection, under the friend's own mode, exactly as their single network reads
 * (`sharesPage`). Someone who shares nothing with the viewer has only what the viewer's own Orbit says of them: the
 * ties `closestTo` ranks (introductions, meetings, threads, LinkedIn connections in common, the same team or class).
 * Nothing of theirs is read, even when they are on Orbit themselves: they never agreed to it.
 *
 * One person known by several of the picked is one row, joined on the LinkedIn member id, else the public slug, else
 * the hashed address, with who knows them and how well. The closest come first; the score that orders them is only
 * sorted by, never sent.
 */
import type { HopBand } from '@orbit/core/graph/route';
import type { FriendCloseness, NetworkPerson, NetworkVia } from '@orbit/core/server/api';
import type { Db } from '../db.ts';
import { closeToTarget } from '../paths/closeTo.ts';
import type { SourcesInUse } from '../sources/states.ts';
import { emailHash, modeIds, type PersonKeys, ROW_SCORE, type SharingFriend } from './shares.ts';

/** How many people may be searched together. */
export const GROUP_MAX = 8;
/** The most people one person without a shared network can bring (their ties are few; this is a ceiling). */
const TIES_MAX = 1000;

const WORD: Record<HopBand, FriendCloseness> = { close: 3, know: 2, connected: 1, unclear: 1 };

export interface GroupQuery {
  friends: readonly SharingFriend[];
  /** the viewer's own people, with the LinkedIn connections in common the browser just read for each */
  people: readonly { personId: string; mutualIds?: readonly string[] }[];
  q?: string;
  minCloseness?: number;
  /** never listed: the viewer, and the picked themselves */
  without: Pick<PersonKeys, 'members' | 'slugs' | 'emailHashes'>;
  /** the viewer's target companies, first among people known equally well */
  first?: readonly string[];
  offset?: number;
  limit: number;
  now: Date;
  sources: SourcesInUse;
}

type TieEntry = {
  via: string;
  person_id: string;
  closeness: number;
  score: number;
  reason: string;
  known: boolean;
};

type Row = {
  display_name: string;
  title: string | null;
  company: string | null;
  company_domain: string | null;
  linkedin_slug: string | null;
  school: string | null;
  is_alumni: boolean;
  photo_url: string | null;
  closeness: number;
  via: NetworkVia[];
  total: number;
};

export async function groupNetwork(
  db: Db,
  viewerId: string,
  o: GroupQuery,
): Promise<{ people: NetworkPerson[]; total: number }> {
  const [allowed, ties] = await Promise.all([
    Promise.all(o.friends.map((f) => modeIds(db, f))),
    Promise.all(
      o.people.map(async (p): Promise<TieEntry[]> => {
        const near = await closeToTarget(db, viewerId, p.personId, {
          now: o.now,
          sources: o.sources,
          limit: TIES_MAX,
          mutualIds: p.mutualIds,
        });
        return near.people.map((e) => ({
          via: p.personId,
          person_id: e.personId,
          closeness: WORD[e.band],
          score: Math.round(e.know * 100),
          reason: e.reason,
          known: e.youKnow,
        }));
      }),
    ),
  ]);
  const whole = o.friends.filter((_, i) => allowed[i] === null).map((f) => f.userId);
  const some = o.friends.filter((_, i) => allowed[i]?.length).map((f) => f.userId);
  const someIds = allowed.flatMap((ids) => ids ?? []);
  // a picked person's ties are the viewer's own people: the hash that joins them to a friend's row is made here
  const entries = ties.flat();
  const hashes = entries.length ? await ownHashes(db, viewerId, entries) : [];
  const q = o.q?.trim().toLowerCase();
  const like = q ? `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
  const first = [...new Set((o.first ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean))];
  const rows = await db.query<Row>(
    `with pool as (
       select s.owner_user_id::text as via, true as friend, s.person_id, s.display_name, s.title, s.company,
              s.company_domain, s.linkedin_member_id as member, lower(s.linkedin_slug) as slug, s.email_hash as hash,
              s.school, s.is_alumni, s.photo_url, s.closeness::int as closeness, ${ROW_SCORE} as score,
              null::text as reason, null::boolean as known
         from orbit.friend_shares s
        where s.owner_user_id = any($1::uuid[])
           or (s.owner_user_id = any($2::uuid[]) and s.person_id = any($3::uuid[]))
       union all
       select r.via, false, p.id, p.display_name, coalesce(p.title, p.headline), coalesce(g.name, p.org_raw),
              lower(g.domains[1]), p.linkedin_member_id, lower(p.linkedin_slug), h.hash,
              p.school, p.is_alumni, p.photo_url, r.closeness, r.score, r.reason, r.known
         from jsonb_to_recordset($4::jsonb)
                as r(via text, person_id uuid, closeness int, score int, reason text, known boolean)
         join orbit.people p on p.id = r.person_id and p.user_id = $5::uuid
         left join orbit.organizations g on g.id = p.org_id
         left join jsonb_to_recordset($6::jsonb) as h(person_id uuid, hash text) on h.person_id = p.id),
     kept as (
       select pool.*,
              -- a row with only the public name takes the member id another row gives that name
              coalesce(member, case when slug is not null then max(member) over (partition by slug) end, slug, hash,
                       person_id::text) as k
         from pool
        where coalesce(member = any($7::text[]), false) is false
          and coalesce(slug = any($8::text[]), false) is false
          and coalesce(hash = any($9::text[]), false) is false),
     one as (
       select k, max(closeness) as closeness, max(score) as score, count(distinct via)::int as n,
              bool_or(coalesce(lower(btrim(company)) = any($12::text[]), false)) as target
         from kept group by k
       having ($10::text is null or bool_or(lower(display_name) like $10 or coalesce(lower(company) like $10, false)
                                            or coalesce(lower(title) like $10, false)))
          and ($11::int is null or max(closeness) >= $11)),
     page as (
       select one.*, count(*) over ()::int as total,
              row_number() over (order by closeness desc, n desc, score desc, target desc, k) as at
         from one
        order by at
        limit $13 offset $14),
     -- the page's own rows, read once: looking each person up in the whole pool again took most of the time
     hits as materialized (select kept.* from kept join page using (k))
     select face.display_name, face.title, face.company, face.company_domain, face.linkedin_slug, face.school,
            face.is_alumni, face.photo_url, page.closeness, page.total, v.via
       from page
       cross join lateral (
         select x.display_name, x.title, x.company, x.company_domain, x.slug as linkedin_slug, x.school, x.is_alumni,
                x.photo_url
           from hits x where x.k = page.k
          order by (x.company is null), (x.photo_url is null), x.closeness desc, x.score desc, x.person_id limit 1) face
       cross join lateral (
         select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                  'friendUserId', case when y.friend then y.via end, 'personId', case when not y.friend then y.via end,
                  'targetId', y.person_id, 'closeness', y.closeness, 'reason', y.reason, 'youKnow', y.known))
                  order by y.closeness desc, y.friend desc, y.score desc, y.via) as via
           from (select distinct on (z.via) z.* from hits z where z.k = page.k
                  order by z.via, z.closeness desc, z.score desc) y) v
      order by page.at`,
    [
      whole,
      some,
      someIds,
      JSON.stringify(entries),
      viewerId,
      JSON.stringify(hashes),
      o.without.members,
      o.without.slugs,
      o.without.emailHashes,
      like,
      o.minCloseness ?? null,
      first,
      o.limit,
      Math.max(0, o.offset ?? 0),
    ],
  );
  return {
    total: rows[0]?.total ?? 0,
    people: rows.map((r) => ({
      displayName: r.display_name,
      title: r.title,
      company: r.company,
      companyDomain: r.company_domain,
      linkedinSlug: r.linkedin_slug,
      school: r.school,
      isAlumni: r.is_alumni,
      photoUrl: r.photo_url,
      closeness: Math.max(1, Math.min(3, r.closeness)) as FriendCloseness,
      via: r.via,
    })),
  };
}

/** The address hash of each of the viewer's people who has no LinkedIn to be joined on. */
async function ownHashes(
  db: Db,
  viewerId: string,
  entries: readonly TieEntry[],
): Promise<{ person_id: string; hash: string }[]> {
  const rows = await db.sql<{ id: string; email: string }>`
    select id, primary_email as email from orbit.people
     where user_id = ${viewerId}::uuid and id = any(${[...new Set(entries.map((e) => e.person_id))]}::uuid[])
       and linkedin_member_id is null and linkedin_slug is null and primary_email like '%@%'`;
  return Promise.all(rows.map(async (r) => ({ person_id: r.id, hash: await emailHash(r.email) })));
}
