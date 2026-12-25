/**
 * "Close to {target}" on the server (the Map, under the routes): the people the target knows best, whether or not
 * the student knows them, from every tie stored between the target and someone else in the student's Orbit (worked
 * together and when, the same school and year, email and meetings, LinkedIn connections and activity, Instagram and
 * X follows, Village). Ranked and worded by core's `closestTo`, the same pairs the routes rank on. People the routes
 * already show are left out (`exclude`), so no one is listed twice; a pair the student blocked, someone hidden, do
 * not contact, a cold pitch, or known only from an optional source out of use is never listed.
 */
import { CLOSE_TO_LIMIT, type CloseToPerson, closestTo } from '@orbit/core/graph/closeTo';
import { pairKeyOf } from '@orbit/core/graph/route';
import {
  combineTies,
  HOP_WEIGHTS,
  TIE_CONFIDENCE,
  TIE_KINDS,
  type Tie,
  type TieKind,
} from '@orbit/core/graph/ties';
import type { CloseToResponse, CloseToView } from '@orbit/core/server/api';
import type { Db } from '../db.ts';
import { HttpError } from '../http.ts';
import { iso, num } from '../rows.ts';
import { hiddenPeople, NO_SOURCES, type SourcesInUse } from '../sources/states.ts';

const KINDS = new Set<string>(TIE_KINDS);

type TieRow = {
  a_person_id: string;
  b_person_id: string;
  kind: string;
  weight: number;
  confidence: number;
  evidence: Record<string, unknown> | null;
  first_seen_at: Date | null;
  last_seen_at: Date | null;
};

type PersonRow = {
  id: string;
  display_name: string;
  first_name: string | null;
  title: string | null;
  org_name: string | null;
  photo_url: string | null;
  linkedin_url: string | null;
  score: number | null;
  linkedin_connected_on: string | null;
  hidden: boolean;
};

export async function closeToTarget(
  db: Db,
  userId: string,
  targetId: string,
  opts: {
    exclude?: readonly string[];
    now?: Date;
    sources?: SourcesInUse;
    limit?: number;
    /** the viewer's people LinkedIn just said are connected to the target, before the stored ties say so */
    mutualIds?: readonly string[];
  } = {},
): Promise<CloseToResponse> {
  const now = opts.now ?? new Date();
  const src = opts.sources ?? NO_SOURCES;
  const [target] = await db.sql<{ id: string; display_name: string; first_name: string | null }>`
    select id, display_name, first_name from orbit.people
     where user_id = ${userId}::uuid and id = ${targetId}::uuid and deleted_at is null and merged_into is null
       and not is_self`;
  if (!target) throw new HttpError(404, 'not_found', 'no such person');
  const off = new Set<string>(src.excluded.tieKinds);
  const [rows, blockedRows, hidden] = await Promise.all([
    db.sql<TieRow>`
      select a_person_id, b_person_id, kind, weight, confidence, evidence, first_seen_at, last_seen_at
        from orbit.ties
       where user_id = ${userId}::uuid and (a_person_id = ${targetId}::uuid or b_person_id = ${targetId}::uuid)`,
    db.sql<{ a_person_id: string; b_person_id: string }>`
      select a_person_id, b_person_id from orbit.blocked_pairs
       where user_id = ${userId}::uuid and (a_person_id = ${targetId}::uuid or b_person_id = ${targetId}::uuid)`,
    hiddenPeople(db, userId, src),
  ]);
  const ties: Tie[] = rows
    .filter((t) => KINDS.has(t.kind) && !off.has(t.kind))
    .filter((t) => !hidden.has(t.a_person_id) && !hidden.has(t.b_person_id))
    .map((t) => ({
      id: `${t.a_person_id}|${t.b_person_id}|${t.kind}`,
      userId,
      aId: t.a_person_id,
      bId: t.b_person_id,
      kind: t.kind as TieKind,
      weight: num(t.weight),
      confidence: num(t.confidence),
      evidence: t.evidence ?? {},
      firstSeenAt: iso(t.first_seen_at) ?? undefined,
      lastSeenAt: iso(t.last_seen_at) ?? undefined,
    }));
  const mutual = new Set(ties.filter((t) => t.kind === 'linkedin_mutual').flatMap((t) => [t.aId, t.bId]));
  if (!off.has('linkedin_mutual'))
    for (const id of new Set(opts.mutualIds ?? [])) {
      if (id === targetId || mutual.has(id) || hidden.has(id) || hidden.has(targetId)) continue;
      const [aId, bId] = id < targetId ? [id, targetId] : [targetId, id];
      const at = now.toISOString();
      ties.push({
        id: `${aId}|${bId}|linkedin_mutual`,
        userId,
        aId,
        bId,
        kind: 'linkedin_mutual',
        weight: HOP_WEIGHTS.mutual,
        confidence: TIE_CONFIDENCE.linkedin_mutual,
        evidence: {},
        firstSeenAt: at,
        lastSeenAt: at,
      });
    }
  const others = [...new Set(ties.map((t) => (t.aId === targetId ? t.bId : t.aId)))].filter(
    (id) => id !== targetId,
  );
  if (!others.length) return { people: [] };
  const people = await db.sql<PersonRow>`
    select p.id, p.display_name, p.first_name, p.title, coalesce(o.name, p.org_raw) as org_name, p.photo_url,
           p.linkedin_url, ts.score::int as score, p.linkedin_connected_on::text as linkedin_connected_on,
           (p.is_self or p.hidden_at is not null or p.do_not_contact
             or coalesce(p.cold_pitch->>'verdict' = 'pitch', false)) as hidden
      from orbit.people p
      left join orbit.organizations o on o.id = p.org_id
      left join orbit.tie_scores ts on ts.user_id = p.user_id and ts.person_id = p.id
     where p.user_id = ${userId}::uuid and p.id = any(${others}::uuid[]) and p.deleted_at is null
       and p.merged_into is null`;
  const byId = new Map(people.map((p) => [p.id, p]));
  const standing = new Map<string, CloseToPerson>(
    people.map((p) => [
      p.id,
      {
        // a LinkedIn connection is at least that close to the student, as the routes count it
        score: Math.max(p.score ?? 0, p.linkedin_connected_on ? 12 : 0),
        hidden: p.hidden,
      },
    ]),
  );
  const entries = closestTo({
    pairs: combineTies(ties, now),
    targetId,
    targetName: target.first_name || target.display_name.split(/\s+/)[0]!,
    people: standing,
    exclude: new Set(opts.exclude ?? []),
    blocked: new Set(blockedRows.map((b) => pairKeyOf(b.a_person_id, b.b_person_id))),
    now,
    limit: opts.limit ?? CLOSE_TO_LIMIT,
  });
  return {
    people: entries.map((e): CloseToView => {
      const p = byId.get(e.personId)!;
      return {
        ...e,
        displayName: p.display_name,
        firstName: p.first_name ?? p.display_name.split(/\s+/)[0]!,
        ...(p.title ? { title: p.title } : {}),
        ...(p.org_name ? { org: p.org_name } : {}),
        ...(p.photo_url ? { photoUrl: p.photo_url } : {}),
        ...(p.linkedin_url ? { linkedinUrl: p.linkedin_url } : {}),
      };
    }),
  };
}
