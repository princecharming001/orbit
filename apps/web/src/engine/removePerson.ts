/**
 * Remove a person from Orbit, with Undo. The student chose to take someone out for good (a record added by mistake, a
 * stranger the import brought in), so the person and everything that hangs on them goes: their messages, chats, notes
 * about them, facts, touches, ties and the cards about them. Everything taken is kept in a snapshot for as long as the
 * toast's Undo is on screen, and `restoreRemoved` puts it all back as it was. A note that mentioned them stays (it is
 * the student's own writing); it only stops pointing at a person who is gone, and points at them again on Undo.
 */
import type { MeetingNote, Person } from '@orbit/core';
import { db } from '../db/schema';

export interface RemovedPerson {
  person: Person;
  /** the rows taken with them, by table name */
  rows: Record<string, unknown[]>;
  /** the notes that named them, with who they named before */
  notes: { id: string; personIds: string[] }[];
}

/** Tables that hold rows about one person, found by their `personId` key or index (the same sweep Undo of an add uses). */
function personTables() {
  return db.tables.filter(
    (t) =>
      t.name !== 'people' &&
      (t.schema.primKey.name === 'personId' || t.schema.indexes.some((i) => i.name === 'personId')),
  );
}

/** How many things Orbit holds about them, for the words that ask before removing. */
export async function aboutPerson(
  userId: string,
  personId: string,
): Promise<{ messages: number; notes: number }> {
  const [messages, notes] = await Promise.all([
    db.outbound.where('personId').equals(personId).count(),
    db.notes
      .where('userId')
      .equals(userId)
      .filter((n) => n.personIds.includes(personId))
      .count(),
  ]);
  return { messages, notes };
}

export async function removePerson(userId: string, personId: string): Promise<RemovedPerson | undefined> {
  const person = await db.people.get(personId);
  if (!person || person.userId !== userId) return undefined;
  const rows: Record<string, unknown[]> = {};
  const tables = personTables();
  const touched = [db.people, db.edges, db.merges, db.notes, ...tables];
  const notes: RemovedPerson['notes'] = [];
  await db.transaction('rw', touched, async () => {
    for (const t of tables) {
      const found = await t.where('personId').equals(personId).toArray();
      if (found.length) {
        rows[t.name] = found;
        await t.where('personId').equals(personId).delete();
      }
    }
    const edges = [
      ...(await db.edges.where('personAId').equals(personId).toArray()),
      ...(await db.edges.where('personBId').equals(personId).toArray()),
    ];
    if (edges.length) {
      rows.edges = [...new Map(edges.map((e) => [e.id, e])).values()];
      await db.edges.bulkDelete(edges.map((e) => e.id));
    }
    const merges = await db.merges
      .filter((m) => m.personAId === personId || m.personBId === personId)
      .toArray();
    if (merges.length) {
      rows.merges = merges;
      await db.merges.bulkDelete(merges.map((m) => m.id));
    }
    const named = await db.notes
      .where('userId')
      .equals(userId)
      .filter((n: MeetingNote) => n.personIds.includes(personId))
      .toArray();
    for (const n of named) {
      notes.push({ id: n.id, personIds: n.personIds });
      await db.notes.update(n.id, { personIds: n.personIds.filter((id) => id !== personId) });
    }
    await db.people.delete(personId);
  });
  return { person, rows, notes };
}

/** Everything `removePerson` took, back as it was. */
export async function restoreRemoved(removed: RemovedPerson): Promise<void> {
  const byName = new Map(db.tables.map((t) => [t.name, t]));
  await db.transaction('rw', [db.people, db.notes, ...db.tables], async () => {
    await db.people.put(removed.person);
    for (const [name, list] of Object.entries(removed.rows)) {
      const t = byName.get(name);
      if (t && list.length) await t.bulkPut(list);
    }
    for (const n of removed.notes) await db.notes.update(n.id, { personIds: n.personIds });
  });
}
