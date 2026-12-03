/**
 * A synthetic pool for the Friends benches: one student and a handful of friends, each with a few thousand LinkedIn
 * connections drawn from one set of humans, so friends overlap with the student and with each other the way
 * classmates do. Written straight to PGlite, deterministic. Every human keeps the same LinkedIn slug, member id and
 * company under every student who has them, which is what the identity join matches on.
 */
import type { Db, Row } from '../../functions/_shared/db.ts';
import { signedInUser } from './agents.ts';
import type { TestDb } from './pglite.ts';

export interface PoolShape {
  friends: number;
  /** people per student, about */
  people: number;
  /** distinct humans the students draw from */
  humans: number;
  companies: number;
}

export const POOL_5X5000: PoolShape = { friends: 5, people: 5000, humans: 12_000, companies: 300 };

export interface Pool {
  viewer: { userId: string; token: string; email: string };
  friends: { userId: string; token: string; email: string; friendshipId: string }[];
  shape: PoolShape;
}

/** Whether student `u` (0 is the viewer) has human `h`: about `people` of `humans` each, a different set per student. */
const HAS = (people: number, humans: number) =>
  `(((h::bigint * 7919 + $2::bigint * 104729 + (h::bigint * h::bigint) % 97) % ${humans}) < ${people})`;

/**
 * One student's people: LinkedIn connections with a slug, a member id, a company and a tie score of their own (each
 * student knows the same human differently); a tenth with an address.
 */
export async function seedPoolPeople(db: Db, userId: string, u: number, shape: PoolShape): Promise<number> {
  const has = HAS(shape.people, shape.humans);
  await db.query(
    `insert into orbit.people (user_id, display_name, first_name, last_name, name_norm, title, org_raw, linkedin_url,
                               linkedin_slug, linkedin_member_id, primary_email, sources, connector_reason,
                               connector_strength)
     select $1::uuid, 'Human ' || h, 'Human', h::text, 'human ' || h,
            case h % 4 when 0 then 'Software Engineer' when 1 then 'Product Manager' when 2 then 'Analyst' else 'Recruiter' end,
            'Company ' || (h % ${shape.companies}), 'https://www.linkedin.com/in/human-' || h, 'human-' || h, 'M' || h,
            case when h % 10 = 0 then 'human' || h || '@mail.test' end, array['linkedin']::text[],
            case when h % 5 = 0 then 'dm' end, case when h % 5 = 0 then 0.7 end
       from generate_series(1, ${shape.humans}) h
      where ${has}`,
    [userId, u],
  );
  await db.query(
    `insert into orbit.person_identities (user_id, person_id, kind, value_norm, value_raw, source)
     select p.user_id, p.id, 'email', p.primary_email, p.primary_email, 'linkedin'
       from orbit.people p where p.user_id = $1::uuid and p.primary_email is not null
     on conflict do nothing`,
    [userId],
  );
  await db.query(
    `insert into orbit.tie_scores (user_id, person_id, score, share_score, band, features, contributions, explanation,
                                   model_version)
     select p.user_id, p.id, ((p.last_name::int * 13 + $2::int * 37) % 100)::smallint,
            ((p.last_name::int * 13 + $2::int * 37) % 100)::smallint, 'light',
            '{"reciprocity":0.5}'::jsonb, '{}'::jsonb, array[]::text[], 'tie-v1'
       from orbit.people p where p.user_id = $1::uuid and not p.is_self`,
    [userId, u],
  );
  const [n] = await db.query<{ n: number }>(
    `select count(*)::int as n from orbit.people where user_id = $1::uuid and not is_self`,
    [userId],
  );
  return n!.n;
}

/** The viewer and their friends, all active and sharing everyone both ways. Projections are not built here. */
export async function seedPool(t: TestDb, shape: PoolShape = POOL_5X5000): Promise<Pool> {
  const viewer = await signedInUser(t, { firstName: 'Maya' });
  await seedPoolPeople(t.db, viewer.userId, 0, shape);
  const friends: Pool['friends'] = [];
  for (let i = 1; i <= shape.friends; i++) {
    const f = await signedInUser(t, { firstName: `Friend${i}` });
    await seedPoolPeople(t.db, f.userId, i, shape);
    const [lo, hi] = viewer.userId < f.userId ? [viewer.userId, f.userId] : [f.userId, viewer.userId];
    const [row] = await t.db.sql<{ id: string }>`
      insert into orbit.friendships (a, b, status, requested_by, accepted_at)
      values (${lo}::uuid, ${hi}::uuid, 'active', ${viewer.userId}::uuid, now()) returning id`;
    for (const owner of [viewer.userId, f.userId])
      await t.db.sql`
        insert into orbit.friend_share_settings (friendship_id, owner_user_id, mode)
        values (${row!.id}::uuid, ${owner}::uuid, 'all')`;
    friends.push({ ...f, friendshipId: row!.id });
  }
  return { viewer, friends, shape };
}

export interface DbStats {
  queries: number;
  rows: number;
}

/** A `Db` that counts the statements run through it and the rows they returned (transactions included). */
export function countingDb(db: Db): { db: Db; stats: DbStats; reset: () => void } {
  const stats: DbStats = { queries: 0, rows: 0 };
  const wrap = (d: Db): Db => ({
    sql: async <T extends Row = Row>(strings: TemplateStringsArray, ...values: unknown[]) => {
      const r = await d.sql<T>(strings, ...values);
      stats.queries++;
      stats.rows += r.length;
      return r;
    },
    query: async <T extends Row = Row>(text: string, params?: unknown[]) => {
      const r = await d.query<T>(text, params);
      stats.queries++;
      stats.rows += r.length;
      return r;
    },
    begin: (fn) => d.begin((tx) => fn(wrap(tx))),
  });
  return {
    db: wrap(db),
    stats,
    reset: () => {
      stats.queries = 0;
      stats.rows = 0;
    },
  };
}
