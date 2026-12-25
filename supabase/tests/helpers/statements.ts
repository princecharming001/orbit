/**
 * A database that keeps the text of every statement sent through it, transactions included, so a test can say what a
 * route asked of the database: how many statements, and whether any of them writes.
 */
import type { Db } from '../../functions/_shared/db.ts';
import type { TestDb } from './pglite.ts';

const WRITES =
  /^\s*(with\b[\s\S]*?\)\s*)?(insert|update|delete|merge|truncate|refresh)\b|\borbit\.(expire|enqueue|purge|sweep)\w*\(/i;

/** True for a statement that changes rows: an insert, update or delete, or a call of a function that does. */
export const writes = (text: string) => WRITES.test(text);

export function recording(t: TestDb): { t: TestDb; texts: string[]; written: () => string[] } {
  const texts: string[] = [];
  const wrap = (db: Db): Db => ({
    sql: ((s: TemplateStringsArray, ...v: unknown[]) => {
      texts.push(s.join('?'));
      return db.sql(s, ...v);
    }) as Db['sql'],
    query: ((q: string, p?: unknown[]) => {
      texts.push(q);
      return db.query(q, p);
    }) as Db['query'],
    begin: (fn) => db.begin((tx) => fn(wrap(tx))),
  });
  return { t: { pg: t.pg, db: wrap(t.db) }, texts, written: () => texts.filter(writes) };
}
