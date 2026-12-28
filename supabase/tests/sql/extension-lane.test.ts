/**
 * The extension's queue and lane (20270226) on a database that never had the always-on worker (20270125), and with that
 * migration applied afterwards: production's order, which a run of every file by name never tries.
 */
import { expect, it } from 'vitest';
import { freshDb, migrationFiles, migrationSql } from '../helpers/pglite.ts';

const BOX = '20270125_orbit_worker_box.sql';

it('adds its lane without the always-on worker, and keeps it when that comes later', async () => {
  const { pg } = await freshDb(migrationFiles().filter((f) => f !== BOX));
  const lane = async () =>
    (await pg.query("select * from orbit_private.worker_lanes where lane = 'extension'")).rows[0];
  expect(await lane()).toMatchObject({
    queues: ['orbit_extension'],
    slots: 1,
    cpu: true,
    fn: 'orbit-worker',
  });
  await pg.exec(migrationSql(BOX));
  expect(await lane()).toMatchObject({ slots: 1, box_slots: 1 });
  await pg.close();
}, 60_000);

it('has one slot in the always-on worker when that was there first', async () => {
  const { pg } = await freshDb();
  const r = await pg.query("select box_slots from orbit_private.worker_lanes where lane = 'extension'");
  expect(r.rows[0]).toEqual({ box_slots: 1 });
  await pg.close();
}, 60_000);
