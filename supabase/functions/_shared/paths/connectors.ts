/**
 * The warm-connector pool on the server (the owner's rule, core graph/connectors.ts): who may be asked for an
 * introduction. Stored on orbit.people (connector_reason, connector_strength, connector_at) and read by every warm
 * path (/paths/find, sourcing's reach, the browser after its pull); never worked out at query time.
 *
 * Kept current:
 *   - by every score run (ingest/score.ts scorePeople writes the entry beside the score): score.person after new mail,
 *     LinkedIn messages or a label, score.page for the nightly delta (people whose messages, meetings, affiliations,
 *     labels or identities changed) and the weekly full rescore;
 *   - by connectors.build (connectorJob.ts), which builds the entry alone (no score): for some people (a label from
 *     /scores/label), or for everyone a page at a time, when the student's own jobs changed, the rule changed, or the
 *     pool was never built.
 */
import {
  connectorEvidence,
  coworkerOverlap,
  qualifyConnector,
  type WorkStint,
} from '@orbit/core/graph/connectors';
import type { TieHistory } from '@orbit/core/scoring/tieScore';
import type { Person } from '@orbit/core/types';
import type { Db } from '../db.ts';
import { chunks } from '../ingest/util.ts';

/** One person's stored entry: null reason when they are not in the pool. */
export interface ConnectorRow {
  id: string;
  reason: string | null;
  strength: number | null;
  at: string | null;
}

/**
 * The cold-pitch hook: people the marketer sweep set aside (people.hidden_reason = 'marketer'). The cold-pitch filter's
 * own flag joins here when it lands, so the rule (core flaggedAsPitcher) sees one answer whichever set it.
 */
export async function pitcherIds(db: Db, userId: string, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await db.sql<{ id: string }>`
    select id from orbit.people
     where user_id = ${userId}::uuid and id = any(${ids}::uuid[])
       and (cold_pitch->>'verdict' = 'pitch'
         or (hidden_reason = 'marketer' and coalesce(cold_pitch->>'verdict', '') <> 'not'))`;
  return new Set(rows.map((r) => r.id));
}

/** Each person's entry from their history and jobs, by core's rule. */
export function connectorRows(
  people: Pick<Person, 'id'>[],
  histories: Map<string, TieHistory>,
  stints: Map<string, WorkStint[]>,
  studentJobs: WorkStint[],
  pitchers: ReadonlySet<string>,
  now: Date,
): ConnectorRow[] {
  return people.map((p) => {
    const h = histories.get(p.id);
    const c = h
      ? qualifyConnector(
          connectorEvidence(h, {
            coworker: coworkerOverlap(studentJobs, stints.get(p.id) ?? [], now),
            pitcher: pitchers.has(p.id),
            now,
          }),
          now,
        )
      : undefined;
    return { id: p.id, reason: c?.reason ?? null, strength: c?.strength ?? null, at: c?.evidenceAt ?? null };
  });
}

/** Write the entries that changed (an unchanged row is left alone, so the browser is not sent it again). */
export async function writeConnectors(db: Db, userId: string, rows: ConnectorRow[]): Promise<number> {
  let changed = 0;
  for (const part of chunks(rows, 500)) {
    const out = await db.sql<{ id: string }>`
      update orbit.people p set connector_reason = r ->> 'reason', connector_strength = (r ->> 'strength')::real,
             connector_at = (r ->> 'at')::timestamptz
        from jsonb_array_elements(${JSON.stringify(part)}::jsonb) r
       where p.id = (r ->> 'id')::uuid and p.user_id = ${userId}::uuid
         and (p.connector_reason, p.connector_strength, p.connector_at)
             is distinct from (r ->> 'reason', (r ->> 'strength')::real, (r ->> 'at')::timestamptz)
      returning p.id`;
    changed += out.length;
  }
  return changed;
}
