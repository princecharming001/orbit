/**
 * Taking a merge back. Every merge in this browser (`mergePeople` in engine/people.ts) keeps a record: an audit row
 * (`people.merge`, marked as the student's or as Orbit's own) and beside it, under `kv`, exactly what the merge
 * changed: the rows it deleted (the folded person among them), the rows it made, and for every row it pointed at the
 * person kept, which fields changed and what they held before. Undo plays that back.
 *
 * The rule for what happened since: anything that came to the merged person AFTER the merge (new mail, a new draft, a
 * later edit) stays with the record that was kept. A field is put back only when it still holds what the merge wrote;
 * a list loses only the entries the merge added; a count gives back only what the merge added to it. The pair is then
 * marked "different people", so Orbit never joins the two again.
 */
import { type Actor, type AuditEntry, newId } from '@orbit/core';
import Dexie, { type Table, type Transaction } from 'dexie';
import { recomputePersonStrength } from '../db/repo';
import { db } from '../db/schema';

/** One row a merge touched, kept so the merge can be taken back. */
export interface MergeJournalRow {
  /** the Dexie table */
  t: string;
  /** the row's key */
  k: string;
  /** changed: per field, what it held before (`b`) and what the merge left (`a`); a missing side means "not set" */
  f?: Record<string, { b?: unknown; a?: unknown }>;
  /** deleted by the merge: the row as it was before */
  gone?: Record<string, unknown>;
  /** made by the merge: the row as the merge left it */
  made?: Record<string, unknown>;
}

const journalKey = (auditId: string) => `merge.undo:${auditId}`;

/** How long a merge stays on the "Merged for you" list, and how many it shows. */
export const MERGED_LIST_DAYS = 30;
export const MERGED_LIST_MAX = 20;

function plain(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
}

/** The same value, looked at all the way down (rows hold strings, numbers, lists and plain objects). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  if (plain(a) && plain(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) if (!sameValue(a[k], b[k])) return false;
    return true;
  }
  return false;
}

const simple = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const simpleList = (v: unknown): v is unknown[] => Array.isArray(v) && v.every(simple);

/**
 * What a field should hold once the merge is taken back, given what it holds now (`cur`), what it held before the
 * merge (`before`) and what the merge left (`after`). Untouched since: the old value. Changed since: only the merge's
 * own part is taken out (the entries it added to a list, the amount it added to a count), and anything else stays.
 */
export function takeBack(cur: unknown, before: unknown, after: unknown, depth = 0): unknown {
  if (sameValue(cur, after)) return before;
  if (typeof cur === 'number' && typeof before === 'number' && typeof after === 'number')
    return Math.max(0, cur + (before - after));
  if (simpleList(cur) && simpleList(after) && (before === undefined || simpleList(before))) {
    const was = (before as unknown[] | undefined) ?? [];
    const added = after.filter((x) => !was.includes(x));
    const dropped = was.filter((x) => !after.includes(x));
    return [...new Set([...cur.filter((x) => !added.includes(x)), ...dropped])];
  }
  if (plain(cur) && plain(after) && plain(before) && depth < 4) {
    const out: Record<string, unknown> = { ...cur };
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (sameValue(before[k], after[k])) continue;
      const v = takeBack(cur[k], before[k], after[k], depth + 1);
      if (v === undefined) delete out[k];
      else out[k] = v;
    }
    return out;
  }
  return cur;
}

/**
 * Runs `work` inside the transaction it is called from and returns what it changed in `tables`, row by row. The rows
 * are watched through Dexie's own hooks for the length of the call, and only writes made by this transaction count.
 */
export async function journalWrites(tables: Table[], work: () => Promise<void>): Promise<MergeJournalRow[]> {
  const tx = Dexie.currentTransaction;
  if (!tx) throw new Error('journalWrites runs inside a transaction');
  const mine = (t: Transaction | null | undefined) => {
    for (let x = t; x; x = x.parent) if (x === tx) return true;
    return false;
  };
  /** the first sight of each row this transaction wrote: what it held before, or nothing when it was not there */
  const first = new Map<string, { t: Table; k: unknown; before?: Record<string, unknown> }>();
  const see = (t: Table, k: unknown, before: Record<string, unknown> | undefined) => {
    if (k === undefined || k === null) return;
    const id = `${t.name}|${String(k)}`;
    if (!first.has(id)) first.set(id, { t, k, before: before ? { ...before } : undefined });
  };
  const off: (() => void)[] = [];
  for (const t of tables) {
    const keyPath = t.schema.primKey.keyPath;
    const creating = (k: unknown, obj: Record<string, unknown>, trans: Transaction) => {
      if (mine(trans)) see(t, k ?? (typeof keyPath === 'string' ? obj[keyPath] : undefined), undefined);
    };
    const updating = (_m: unknown, k: unknown, obj: Record<string, unknown>, trans: Transaction) => {
      if (mine(trans)) see(t, k, obj);
    };
    const deleting = (k: unknown, obj: Record<string, unknown>, trans: Transaction) => {
      if (mine(trans) && obj) see(t, k, obj);
    };
    t.hook('creating', creating);
    t.hook('updating', updating);
    t.hook('deleting', deleting);
    off.push(() => {
      t.hook('creating').unsubscribe(creating);
      t.hook('updating').unsubscribe(updating);
      t.hook('deleting').unsubscribe(deleting);
    });
  }
  try {
    await work();
    const out: MergeJournalRow[] = [];
    for (const { t, k, before } of first.values()) {
      const cur = (await t.get(k as string)) as Record<string, unknown> | undefined;
      const row: MergeJournalRow = { t: t.name, k: k as string };
      if (before && cur) {
        const f: NonNullable<MergeJournalRow['f']> = {};
        for (const key of new Set([...Object.keys(before), ...Object.keys(cur)])) {
          if (sameValue(before[key], cur[key])) continue;
          f[key] = {
            ...(before[key] !== undefined ? { b: before[key] } : {}),
            ...(cur[key] !== undefined ? { a: cur[key] } : {}),
          };
        }
        if (!Object.keys(f).length) continue;
        row.f = f;
      } else if (before) row.gone = before;
      else if (cur) row.made = cur;
      else continue;
      out.push(row);
    }
    return out;
  } finally {
    for (const stop of off) stop();
  }
}

/** Keep a merge's record: the audit row and, beside it, what to play back. Runs inside the merge's transaction. */
export async function recordMerge(
  userId: string,
  survivorId: string,
  mergedId: string,
  journal: MergeJournalRow[],
  o: { by: Actor; at: string; mergeId?: string; rule?: string },
): Promise<string> {
  const id = newId('aud');
  await db.audit.add({
    id,
    userId,
    actor: o.by,
    action: 'people.merge',
    objectTable: 'people',
    objectId: survivorId,
    metadata: {
      merged: mergedId,
      ...(o.mergeId ? { mergeId: o.mergeId } : {}),
      ...(o.rule ? { rule: o.rule } : {}),
    },
    createdAt: o.at,
  });
  await db.kv.put({ key: journalKey(id), value: journal });
  return id;
}

/** A merge on the "Merged for you" list. */
export interface MergedEntry {
  /** the record's id, for `undoMerge` */
  id: string;
  /** the person who was kept */
  personId: string;
  /** the person folded into them */
  mergedId: string;
  name: string;
  at: string;
  /** Orbit merged them itself, or the student did */
  by: 'orbit' | 'student';
}

/**
 * The merges of the last 30 days that can still be taken back, newest first, at most 20: the person kept is still
 * there, and the merge has not been undone.
 */
export async function listMerged(userId: string, now = new Date()): Promise<MergedEntry[]> {
  const since = new Date(now.getTime() - MERGED_LIST_DAYS * 86_400_000).toISOString();
  const rows = (
    await db.audit
      .where('createdAt')
      .above(since)
      .filter((a) => a.userId === userId && a.action === 'people.merge' && !a.metadata?.undoneAt)
      .toArray()
  ).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (!rows.length) return [];
  const kept = new Set(
    await db.kv
      .where('key')
      .anyOf(rows.map((r) => journalKey(r.id)))
      .primaryKeys(),
  );
  const out: MergedEntry[] = [];
  for (const r of rows) {
    if (out.length >= MERGED_LIST_MAX) break;
    if (!r.objectId || !kept.has(journalKey(r.id))) continue;
    const p = await db.people.get(r.objectId);
    if (!p) continue;
    out.push({
      id: r.id,
      personId: p.id,
      mergedId: String(r.metadata?.merged ?? ''),
      name: p.displayName,
      at: r.createdAt,
      by: r.actor === 'user' ? 'student' : 'orbit',
    });
  }
  return out;
}

export type UndoMergeResult = 'undone' | 'missing' | 'gone';

/**
 * Take a merge back: the folded person is a record again with what was theirs, the person kept gives back what the
 * merge added, and the two are marked "different people" so they are never joined again. What came in after the merge
 * stays with the person kept (see the top of this file). 'gone' when the person kept is no longer there (deleted, or
 * folded into someone else since).
 */
export async function undoMerge(userId: string, auditId: string, now = new Date()): Promise<UndoMergeResult> {
  const rec = await db.audit.get(auditId);
  const journal = (await db.kv.get(journalKey(auditId)))?.value as MergeJournalRow[] | undefined;
  if (!rec || rec.userId !== userId || rec.action !== 'people.merge' || rec.metadata?.undoneAt || !journal)
    return 'missing';
  const survivorId = rec.objectId;
  const mergedId = rec.metadata.merged as string | undefined;
  if (!survivorId || !mergedId) return 'missing';
  if (!(await db.people.get(survivorId))) return 'gone';
  const at = now.toISOString();
  const names = [...new Set(journal.map((j) => j.t))];
  const tables = [...new Set([...names.map((n) => db.table(n)), db.merges, db.audit, db.kv, db.people])];
  await db.transaction('rw', tables, async () => {
    // 1. rows the merge pointed at the person kept go back, field by field, where nothing has changed them since
    for (const j of journal) {
      if (!j.f) continue;
      const t = db.table(j.t);
      const cur = (await t.get(j.k)) as Record<string, unknown> | undefined;
      if (!cur) continue;
      const changes: Record<string, unknown> = {};
      for (const [field, { b, a }] of Object.entries(j.f)) {
        // "do not contact" is never switched off by an undo: it may be the student's own word since
        if (j.t === 'people' && field === 'doNotContact' && cur[field]) continue;
        const next = takeBack(cur[field], b, a);
        if (!sameValue(next, cur[field])) changes[field] = next;
      }
      if (Object.keys(changes).length) await t.update(j.k, changes);
    }
    // 2. rows the merge deleted are back as they were (the folded person, a chat folded into another, a second
    //    copy of a touch or a job)
    for (const j of journal) {
      if (!j.gone) continue;
      const t = db.table(j.t);
      if (!(await t.get(j.k))) await t.add(j.gone);
    }
    // 3. rows the merge made for the person kept go, unless something was added to them since
    for (const j of journal) {
      if (!j.made) continue;
      const t = db.table(j.t);
      const cur = await t.get(j.k);
      if (cur && sameValue(cur, j.made)) await t.delete(j.k);
    }
    // 4. different people from now on: Orbit never merges or asks about these two again
    const pair = (await db.merges.where('userId').equals(userId).toArray()).filter(
      (m) =>
        (m.personAId === survivorId && m.personBId === mergedId) ||
        (m.personAId === mergedId && m.personBId === survivorId),
    );
    if (pair.length) for (const m of pair) await db.merges.update(m.id, { status: 'rejected' });
    else
      await db.merges.add({
        id: newId('mrg'),
        userId,
        personAId: survivorId,
        personBId: mergedId,
        score: 0,
        features: {},
        status: 'rejected',
        createdAt: at,
      });
    await db.audit.update(auditId, { metadata: { ...rec.metadata, undoneAt: at } } as Partial<AuditEntry>);
    await db.audit.add({
      id: newId('aud'),
      userId,
      actor: 'user',
      action: 'people.unmerge',
      objectTable: 'people',
      objectId: survivorId,
      metadata: { restored: mergedId, merge: auditId },
      createdAt: at,
    });
    await db.kv.delete(journalKey(auditId));
  });
  // each one's closeness, from the touches that are theirs again
  await recomputePersonStrength(survivorId, now).catch(() => undefined);
  await recomputePersonStrength(mergedId, now).catch(() => undefined);
  return 'undone';
}

/**
 * A merge can be taken back for 30 days. After that what was kept to undo it is dropped (the audit row stays), so the
 * store does not grow for ever. Returns how many were dropped.
 */
export async function dropOldMergeRecords(now = new Date()): Promise<number> {
  const since = new Date(now.getTime() - MERGED_LIST_DAYS * 86_400_000).toISOString();
  const prefix = journalKey('');
  const keys = (await db.kv.where('key').startsWith(prefix).primaryKeys()) as string[];
  const old: string[] = [];
  for (const key of keys) {
    const rec = await db.audit.get(key.slice(prefix.length));
    if (!rec || rec.createdAt <= since) old.push(key);
  }
  if (old.length) await db.kv.bulkDelete(old);
  return old.length;
}
