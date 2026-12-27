/**
 * Intro outcomes for the learning loop (plan 21 §8): when an intro is asked for, the path's hops are frozen on the
 * orbit.intro_requests row (`hop_features`: P and each hop's p, evidence kind and band); the outcome (agreed, declined,
 * intro_made, meeting, no_response) lands on the same row later from reply and calendar detection. `introOutcomes` is
 * the read-only export a fit over hop features will start from once there are enough of them. No fit here.
 */
import { hopBand } from '@orbit/core/graph/route';
import { TIE_KINDS } from '@orbit/core/graph/ties';
import type { IntroHopFeatures } from '@orbit/core/server/api';
import type { Db } from '../db.ts';
import { iso } from '../rows.ts';

const KINDS = new Set<string>([...TIE_KINDS, 'strength']);
const MAX_HOPS = 6;
const clamp01 = (n: unknown) =>
  typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;

/**
 * The hop features of a path the app sends with an ask, cleaned: ids as strings, p in [0, 1], a known kind, and the
 * band recomputed from p for every hop after the student's own (never trusted from the client).
 */
export function introHopFeatures(path: unknown, pathScore: number): IntroHopFeatures {
  const hops = (path as { hops?: unknown } | null)?.hops;
  const out: IntroHopFeatures = { p: clamp01(pathScore), hops: [] };
  if (!Array.isArray(hops)) return out;
  for (const [i, h] of hops.slice(0, MAX_HOPS).entries()) {
    if (!h || typeof h !== 'object') continue;
    const o = h as Record<string, unknown>;
    if (typeof o.fromId !== 'string' || typeof o.toId !== 'string') continue;
    const p = clamp01(o.p);
    const kind = typeof o.kind === 'string' && KINDS.has(o.kind) ? o.kind : 'unknown';
    out.hops.push({
      fromId: o.fromId.slice(0, 64),
      toId: o.toId.slice(0, 64),
      p: Math.round(p * 10_000) / 10_000,
      kind,
      ...(i > 0 && kind !== 'strength' ? { band: hopBand(p) } : {}),
    });
  }
  return out;
}

export interface IntroOutcome {
  id: string;
  status: 'asked' | 'agreed' | 'declined' | 'intro_made' | 'meeting' | 'no_response';
  goalKind: string | null;
  askedAt: string;
  outcomeAt: string | null;
  /** P at ask time */
  p: number;
  /** null for asks made before hop features were logged */
  hops: IntroHopFeatures['hops'] | null;
}

/** Every intro the user asked for, with its frozen hop features and what came of it (oldest first). Read-only. */
export async function introOutcomes(db: Db, userId: string): Promise<IntroOutcome[]> {
  const rows = await db.sql<{
    id: string;
    status: IntroOutcome['status'];
    goal_kind: string | null;
    asked_at: Date;
    outcome_at: Date | null;
    path_score: number;
    hop_features: IntroHopFeatures | null;
  }>`
    select r.id, r.status, g.kind as goal_kind, r.asked_at, r.outcome_at, r.path_score, r.hop_features
      from orbit.intro_requests r left join orbit.goals g on g.id = r.goal_id
     where r.user_id = ${userId}::uuid
     order by r.asked_at, r.id`;
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    goalKind: r.goal_kind,
    askedAt: iso(r.asked_at)!,
    outcomeAt: iso(r.outcome_at) ?? null,
    p: typeof r.hop_features?.p === 'number' ? r.hop_features.p : Number(r.path_score),
    hops: Array.isArray(r.hop_features?.hops) ? r.hop_features.hops : null,
  }));
}

/**
 * Where an ask for an introduction goes: where the student and the one asked already talk; with nothing between them,
 * by email when there is an address.
 */
export async function askChannel(
  db: Db,
  userId: string,
  asked: { id: string; primary_email: string | null; linkedin_member_id: string | null },
): Promise<'gmail' | 'linkedin'> {
  const [last] = await db.sql<{ provider: 'gmail' | 'linkedin' }>`
    select m.provider from orbit.messages m join orbit.threads t on t.id = m.thread_id
     where m.user_id = ${userId}::uuid and m.provider in ('gmail', 'linkedin') and not m.is_automated
       and coalesce(t.participant_count, 2) <= 3
       and (m.from_person_id = ${asked.id}::uuid or m.to_person_ids @> array[${asked.id}]::uuid[])
     order by m.sent_at desc limit 1`;
  if (last?.provider === 'linkedin' && asked.linkedin_member_id) return 'linkedin';
  return asked.primary_email || !asked.linkedin_member_id ? 'gmail' : 'linkedin';
}

export interface IntroVia {
  introducerId: string;
  pathScore: number;
  introRequestId: string;
  /** how well the introducer knows the target, as the route weighed it */
  knows?: 'close' | 'know' | 'connected' | 'unclear';
}

/** An ask for an introduction, kept with the route it came from, and what the message about it is written from. */
export async function openIntroRequest(
  db: Db,
  userId: string,
  a: {
    introducerId: string;
    targetId: string;
    goalId: string | null;
    path: unknown;
    pathScore: number;
    now: Date;
  },
): Promise<IntroVia> {
  const features = introHopFeatures(a.path, a.pathScore);
  const [row] = await db.sql<{ id: string }>`
    insert into orbit.intro_requests (user_id, target_person_id, introducer_person_id, goal_id, path, path_score, rank,
                                      status, asked_at, hop_features)
    values (${userId}::uuid, ${a.targetId}::uuid, ${a.introducerId}::uuid, ${a.goalId}::uuid,
            ${JSON.stringify(a.path)}::jsonb, ${a.pathScore}::real, 1, 'asked', ${a.now}::timestamptz,
            ${features}::jsonb)
    returning id`;
  const knows = introKnows(features, a.targetId);
  return {
    introducerId: a.introducerId,
    pathScore: a.pathScore,
    introRequestId: row!.id,
    ...(knows ? { knows } : {}),
  };
}

/** How well the introducer knows the target (the band is recomputed from the route, never trusted from the caller). */
export function introKnows(features: IntroHopFeatures, targetId: string): IntroVia['knows'] {
  return features.hops.find((h) => h.toId === targetId)?.band as IntroVia['knows'];
}
