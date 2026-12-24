/** An outreach batch as its card shows it: read live, so what is written, moved or sent shows at once. */
import type { OutboundMessage, Person } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { type BatchGroup, type BatchOutreach, type BatchRow, db } from '../../../../db/schema';
import { messageableAmong } from '../../../../engine/linkedinReach';
import { draftsOf, groupIdOf } from '../../../../engine/outreachGroups';
import { type SendKind, type Standing, standings } from '../../../../engine/outreachSend';
import type { Face } from './FaceStage';

export type OutreachBatch = BatchRow & { outreach: BatchOutreach };

export interface OutreachView {
  batch: OutreachBatch;
  groups: BatchGroup[];
  people: ReadonlyMap<string, Person>;
  faces: ReadonlyMap<string, Face>;
  /** person id → group id */
  where: Readonly<Record<string, string>>;
  drafts: ReadonlyMap<string, OutboundMessage>;
  standing: ReadonlyMap<string, Standing>;
  /** what a press on each person sends */
  kind: ReadonlyMap<string, SendKind>;
}

async function readView(b: BatchRow | undefined): Promise<OutreachView | null> {
  if (!b?.outreach) return null;
  const [rows, drafts, standing] = await Promise.all([
    db.people.bulkGet(b.personIds),
    draftsOf(b),
    standings(b),
  ]);
  const people = new Map(rows.flatMap((p) => (p ? [[p.id, p] as const] : [])));
  const reachable =
    b.outreach.channel === 'linkedin' ? await messageableAmong([...people.values()]) : undefined;
  return {
    batch: b as OutreachBatch,
    groups: b.groups ?? [],
    people,
    faces: new Map(
      [...people.values()].map((p) => [p.id, { id: p.id, name: p.displayName, src: p.photoUrl }]),
    ),
    where: Object.fromEntries(
      b.personIds.flatMap((id) => (people.has(id) ? [[id, groupIdOf(b, id) ?? '']] : [])),
    ),
    drafts,
    standing,
    kind: new Map(
      b.personIds.map((id) => [
        id,
        !reachable ? 'email' : standing.get(id) === 'accepted' || reachable.has(id) ? 'message' : 'request',
      ]),
    ),
  };
}

/** `undefined` while it is read, `null` when this card has no batch yet (or it is gone). */
export function useOutreach(userId: string, sourceActionId: string): OutreachView | null | undefined {
  return useLiveQuery(
    async () =>
      readView(
        (await db.batches.where('userId').equals(userId).toArray()).find(
          (b) => b.outreach?.sourceActionId === sourceActionId,
        ),
      ),
    [userId, sourceActionId],
  );
}

/** The people of one group, in the batch's order, leaving out anyone whose row is gone. */
export const membersOf = (v: OutreachView, groupId: string): Person[] =>
  v.batch.personIds.flatMap((id) => (v.where[id] === groupId ? (v.people.get(id) ?? []) : []));
