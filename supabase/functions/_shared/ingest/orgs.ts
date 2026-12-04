/**
 * One company, one organization row (core text/normalize.ts companyIdentity). A student's organizations were made one
 * per spelling, so "Clean", "Clean • YC F26" and "tryclean.ai (YC F26)" were three rows and the people at Clean were
 * three companies to the Map, the company search and the routes. settleSameCompanies groups one student's rows by the
 * company they name (companyKeyResolver over the student's own rows, so "tryclean.ai" joins Clean only when the
 * student has a Clean) and points people, affiliations and pipeline cards at one row of each group:
 *
 *   - the row kept is the one already holding the company's key in name_norm, else the plainest name (not a site, no
 *     programme or batch), then the most people, then the oldest;
 *   - it takes the company's key as its name_norm when no other row of the student holds it (so the next ingest of any
 *     spelling finds it), the group's sites, and the LinkedIn page, industry and size it lacks;
 *   - the other rows stay, emptied, so nothing that names them breaks;
 *   - every row folded in writes one audit_log row (action organizations.merge, target the kept row) with both ids,
 *     the people, affiliations and cards it moved and the kept row as it was, and undoOrgMerge reverses it. A row whose
 *     key alone changed writes organizations.rekey;
 *   - a second run finds nothing to move and writes nothing.
 *
 * Placeholders ("Stealth", "Self-employed") are never grouped. No schema change: name_norm stays unique per student.
 * Run nightly by score.user and on demand by the orgs.settle job, both before the ties are inferred again.
 */

import {
  companyDisplayName,
  companyIdentity,
  companyKeyResolver,
  isPlaceholderCompany,
} from '@orbit/core/text/normalize';
import type { Db } from '../db.ts';
import { peopleLockKey } from './people.ts';

type OrgRow = {
  id: string;
  name: string;
  name_norm: string;
  domains: string[];
  linkedin_slug: string | null;
  industry: string | null;
  size_bucket: string | null;
  created_at: string;
  people: number;
};

export interface SettleCompaniesResult {
  /** companies whose rows were folded together */
  groups: number;
  /** rows folded into another */
  merged: number;
  /** rows whose name_norm moved to the company's key */
  rekeyed: number;
  /** people whose organization changed: their ties are inferred again */
  people: string[];
}

/** What the audit row of one fold holds, enough to put it back. */
export interface OrgMergeDetails {
  key: string;
  from: string;
  fromName: string;
  fromNameNorm: string;
  to: string;
  toName: string;
  people: string[];
  affiliations: string[];
  chats: string[];
  /** the kept row before this run changed it, when it did */
  toBefore?: { name_norm: string; domains: string[] };
}

/** "Clean", not "Clean • YC F26" or "tryclean.ai": a name that is all company. */
function plainName(name: string): boolean {
  return !companyIdentity(name).domain && companyDisplayName(name) === name.trim();
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** Fold each company's rows into one for this student (see the top of this file). Safe to run again. */
export async function settleSameCompanies(db: Db, userId: string): Promise<SettleCompaniesResult> {
  return db.begin(async (tx) => {
    // the lock ingest takes (resolvePeople): no person is filed onto a row while it is being emptied
    await tx.sql`select pg_advisory_xact_lock(hashtextextended(${peopleLockKey(userId)}, 0))`;
    const rows = await tx.sql<OrgRow>`
      select o.id, o.name, o.name_norm, o.domains, o.linkedin_slug, o.industry, o.size_bucket, o.created_at::text,
             (select count(*)::int from orbit.people p
               where p.org_id = o.id and p.deleted_at is null and p.merged_into is null)
           + (select count(*)::int from orbit.affiliations a where a.org_id = o.id) as people
        from orbit.organizations o
       where o.user_id = ${userId}::uuid
       order by o.created_at, o.id`;
    const keyOf = companyKeyResolver(rows.map((r) => ({ name: r.name, domains: r.domains })));
    const groups = new Map<string, OrgRow[]>();
    for (const r of rows) {
      const key = keyOf(r.name);
      if (!key || isPlaceholderCompany(key) || isPlaceholderCompany(r.name)) continue;
      const g = groups.get(key);
      if (g) g.push(r);
      else groups.set(key, [r]);
    }
    const held = new Set(rows.map((r) => r.name_norm));
    const result: SettleCompaniesResult = { groups: 0, merged: 0, rekeyed: 0, people: [] };
    const moved = new Set<string>();

    for (const [key, group] of groups) {
      const rank = (r: OrgRow) => [r.name_norm === key ? 0 : 1, plainName(r.name) ? 0 : 1, -r.people];
      const sorted = [...group].sort((a, b) => {
        const [x, y] = [rank(a), rank(b)];
        for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
        return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1;
      });
      const keep = sorted[0]!;
      const others = sorted.slice(1);
      // the kept row takes the key when it is free, the group's sites, and what it lacks
      const rekey = keep.name_norm !== key && !held.has(key);
      const domains = [...new Set(group.flatMap((r) => r.domains.map((d) => d.toLowerCase())))].sort();
      const fill = (col: 'linkedin_slug' | 'industry' | 'size_bucket') =>
        keep[col] ?? others.find((r) => r[col])?.[col] ?? null;
      const changed =
        rekey ||
        !sameSet(domains, keep.domains) ||
        fill('linkedin_slug') !== keep.linkedin_slug ||
        fill('industry') !== keep.industry ||
        fill('size_bucket') !== keep.size_bucket;
      const before = changed ? { name_norm: keep.name_norm, domains: keep.domains } : undefined;
      if (changed) {
        await tx.sql`
          update orbit.organizations
             set name_norm = ${rekey ? key : keep.name_norm}, domains = ${domains}::text[],
                 linkedin_slug = ${fill('linkedin_slug')}, industry = ${fill('industry')},
                 size_bucket = ${fill('size_bucket')}, updated_at = now()
           where id = ${keep.id}::uuid and user_id = ${userId}::uuid`;
        if (rekey) {
          held.delete(keep.name_norm);
          held.add(key);
        }
      }

      let folded = 0;
      for (const o of others) {
        const people = (
          await tx.sql<{ id: string }>`
            update orbit.people set org_id = ${keep.id}::uuid, updated_at = now()
             where user_id = ${userId}::uuid and org_id = ${o.id}::uuid returning id`
        ).map((r) => r.id);
        const affiliations = await tx.sql<{ id: string; person_id: string }>`
          update orbit.affiliations set org_id = ${keep.id}::uuid, updated_at = now()
           where user_id = ${userId}::uuid and org_id = ${o.id}::uuid returning id, person_id`;
        const chats = (
          await tx.sql<{ id: string }>`
            update orbit.chats set org_id = ${keep.id}::uuid, updated_at = now()
             where user_id = ${userId}::uuid and org_id = ${o.id}::uuid returning id`
        ).map((r) => r.id);
        if (!people.length && !affiliations.length && !chats.length) continue;
        folded++;
        for (const id of people) moved.add(id);
        for (const a of affiliations) moved.add(a.person_id);
        const details: OrgMergeDetails = {
          key,
          from: o.id,
          fromName: o.name,
          fromNameNorm: o.name_norm,
          to: keep.id,
          toName: keep.name,
          people,
          affiliations: affiliations.map((a) => a.id),
          chats,
          ...(before ? { toBefore: before } : {}),
        };
        await tx.sql`
          insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
          values (${userId}::uuid, 'system', 'organizations.merge', 'organizations', ${keep.id}, ${details}::jsonb)`;
      }
      if (folded) {
        result.groups++;
        result.merged += folded;
      }
      if (rekey) {
        result.rekeyed++;
        if (!folded)
          await tx.sql`
            insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
            values (${userId}::uuid, 'system', 'organizations.rekey', 'organizations', ${keep.id},
                    ${{ key, name: keep.name, before }}::jsonb)`;
      }
    }
    result.people = [...moved];
    return result;
  });
}

/**
 * Put one fold back (an organizations.merge audit row of this student): the people, affiliations and cards it moved
 * return to the row they came from, where they are still on the kept row. The kept row keeps its key and sites.
 * Returns how many rows moved back, or null when the audit row is not one.
 */
export async function undoOrgMerge(db: Db, userId: string, auditId: number | string): Promise<number | null> {
  return db.begin(async (tx) => {
    const [a] = await tx.sql<{ details: OrgMergeDetails }>`
      select details from orbit.audit_log
       where id = ${auditId}::bigint and user_id = ${userId}::uuid and action = 'organizations.merge'`;
    if (!a) return null;
    const d = a.details;
    let n = 0;
    for (const [table, ids] of [
      ['people', d.people],
      ['affiliations', d.affiliations],
      ['chats', d.chats],
    ] as const) {
      if (!ids?.length) continue;
      const back = await tx.query<{ id: string }>(
        `update orbit.${table} set org_id = $3::uuid, updated_at = now()
          where user_id = $1::uuid and org_id = $2::uuid and id = any($4::uuid[]) returning id`,
        [userId, d.to, d.from, ids],
      );
      n += back.length;
    }
    await tx.sql`
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      values (${userId}::uuid, 'system', 'organizations.merge.undo', 'organizations', ${d.from},
              ${{ audit: String(auditId), moved: n }}::jsonb)`;
    return n;
  });
}
