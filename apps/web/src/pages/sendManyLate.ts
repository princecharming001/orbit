/**
 * Send to many opens at once from Find people's pick menu, before the slow part is done: someone new is still being
 * saved (they join the batch once they are), and someone with no address is still being looked up. This keeps the
 * page up to date as they arrive: a person who joined the batch gets a row, and someone set aside for having no
 * address is read again once they have one. Nothing is written or sent here; the page writes each new row's message
 * as it does any other.
 */
import type { Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { type Dispatch, type SetStateAction, useEffect, useRef } from 'react';
import { db } from '../db/schema';
import { type BatchVia, linkedInBatchReady, type RecipientState, recipientState } from '../engine/batch';
import { mailAddress } from '../engine/mailAddress';

export interface LateRow {
  person: Person;
  state: RecipientState;
  channel: 'gmail' | 'linkedin';
  draftId?: string;
}

/** The row a person who arrived late gets: where they stand now, and the way their message goes. */
export async function lateRow(
  user: Pick<User, 'id' | 'timezone'>,
  person: Person,
  via: BatchVia,
  /** an outreach batch goes one way only: they are never moved to the other */
  only?: BatchVia,
): Promise<LateRow> {
  const linkedIn = await linkedInBatchReady(user).catch(() => false);
  const state = await recipientState(user, person, new Date(), { linkedIn, via, ...(only ? { only } : {}) });
  return {
    person,
    state,
    channel: state.state === 'ready' && state.channel === 'linkedin' ? 'linkedin' : 'gmail',
  };
}

/**
 * What to change in the rows: people in the batch (and in this browser) who never had a row (`seen` holds everyone who
 * did: someone the student left out stays out), and rows set aside for no address whose person has one now. Pure, for
 * the tests.
 */
export function lateChanges(
  rows: readonly LateRow[],
  batchPeople: readonly (Person | undefined)[],
  seen: ReadonlySet<string> = new Set(),
): { join: Person[]; again: Person[] } {
  const have = new Map(rows.map((r) => [r.person.id, r]));
  const join: Person[] = [];
  const again: Person[] = [];
  for (const p of batchPeople) {
    if (!p) continue;
    const row = have.get(p.id);
    if (!row) {
      if (!seen.has(p.id)) join.push(p);
    } else if (row.state.state === 'no_email' && !row.draftId && mailAddress(p)) again.push(p);
  }
  return { join, again };
}

export function useLateRecipients<R extends LateRow>(
  user: Pick<User, 'id' | 'timezone'> | undefined,
  batchId: string | undefined,
  rows: R[] | undefined,
  via: BatchVia,
  setRows: Dispatch<SetStateAction<R[] | undefined>>,
  /** the send went: the list is what it was */
  frozen?: boolean,
): void {
  const people = useLiveQuery(async () => {
    if (!batchId) return [];
    const b = await db.batches.get(batchId);
    return b ? db.people.bulkGet(b.personIds) : [];
  }, [batchId]);
  // the people being read now: a later render does not start them again, and does not drop what they bring
  const pending = useRef(new Set<string>());
  // everyone who has had a row: someone left out is not brought back
  const seen = useRef(new Set<string>());
  useEffect(() => {
    if (!user || !rows || !people || frozen) return;
    for (const r of rows) seen.current.add(r.person.id);
    const { join, again } = lateChanges(rows, people, seen.current);
    const todo = [...join, ...again].filter((p) => !pending.current.has(p.id));
    if (!todo.length) return;
    for (const p of todo) pending.current.add(p.id);
    void Promise.resolve(batchId ? db.batches.get(batchId) : undefined)
      .catch(() => undefined)
      .then((b) =>
        Promise.all(todo.map((p) => lateRow(user, p, via, b?.outreach?.channel).catch(() => undefined))),
      )
      .then((got) => {
        const fresh = got.filter((r): r is LateRow => !!r);
        if (!fresh.length) return;
        setRows((rs) => {
          if (!rs) return rs;
          const byId = new Map(fresh.map((r) => [r.person.id, r]));
          const next = rs.map((r) => {
            const f = byId.get(r.person.id);
            if (!f) return r;
            byId.delete(r.person.id);
            // read again for an address: only a row still set aside for having none changes
            return r.state.state === 'no_email' && !r.draftId ? { ...r, ...f } : r;
          });
          // whoever is still in the map joined the batch just now
          return [...next, ...([...byId.values()] as R[])];
        });
      })
      .finally(() => {
        for (const p of todo) pending.current.delete(p.id);
      });
  }, [user?.id, rows, people, via, frozen]);
}
