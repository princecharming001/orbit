/** The test database closes only once the reads a refused request left running are over (helpers/pglite.ts). */
import { expect, it } from 'vitest';
import { freshDb } from '../helpers/pglite.ts';

it('waits for the reads still running, and the ones they start', async () => {
  const t = await freshDb([], { members: false });
  await t.pg.exec('create table n as select generate_series(1, 300) as a');
  const read = () => t.db.sql<{ n: number }>`select count(*)::int as n from n x, n y where x.a > y.a`;
  const left = Array.from({ length: 6 }, () => read().then(read));
  await t.pg.close();
  const rows = await Promise.all(left);
  expect(rows.map((r) => r[0]!.n)).toEqual(Array(6).fill((300 * 299) / 2));
});
