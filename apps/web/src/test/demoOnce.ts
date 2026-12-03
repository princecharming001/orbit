/**
 * The demo, for a test file whose tests each start from a fresh one.
 *
 * `loadDemo({ reset: true })` replays a season of mail through the engine: about ten seconds in the unit tests. A
 * file that calls it before each test pays that for every test (engine/send.test.ts: 44 tests, over seven minutes of
 * the suite on CI). Here the first call builds the demo the real way and keeps a copy of every table; each later call
 * in the same file wipes the database and puts the copy back, which takes a fraction of a second. demoOnce.test.ts
 * holds it to the letter: what comes back is row for row what loadDemo built.
 *
 * The demo is laid out around "now", so a copy only stands in for a build at the same moment: when the clock has
 * moved more than a minute from when the copy was made (a test that pins another time), the demo is built again and
 * that copy is kept instead. A file that pins one time for all its tests builds once.
 *
 * Use it only where a test wants the demo as loadDemo leaves it. A test of the build itself calls loadDemo.
 */
import type { User } from '@orbit/core';
import { db, wipeDatabase } from '../db/schema';
import { loadDemo } from '../engine/demo';

interface Saved {
  at: number;
  user: User;
  tables: { name: string; rows: unknown[]; keys?: unknown[] }[];
}

let saved: Saved | undefined;

/** How far the clock may be from the moment a copy was built for the copy to stand in for a new build. */
const SAME_MOMENT_MS = 60_000;

export async function loadDemoOnce(): Promise<User> {
  const at = Date.now();
  if (!saved || Math.abs(at - saved.at) > SAME_MOMENT_MS) {
    const user = await loadDemo({ reset: true });
    const tables = await Promise.all(
      db.tables.map(async (t) => ({
        name: t.name,
        rows: await t.toArray(),
        // a table whose rows do not carry their own key needs the keys beside them
        keys: t.schema.primKey.keyPath == null ? await t.toCollection().primaryKeys() : undefined,
      })),
    );
    saved = { at, user: structuredClone(user), tables };
    return user;
  }
  const copy = saved;
  await wipeDatabase();
  await db.transaction('rw', db.tables, async () => {
    for (const t of copy.tables)
      if (t.rows.length) await db.table(t.name).bulkAdd(t.rows, t.keys as never[] | undefined);
  });
  return structuredClone(copy.user);
}
