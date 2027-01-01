/**
 * Taking the extension's import out deletes people, so every column that names a person is either something that keeps
 * them (extensionRemove.ts) or listed here as Orbit's own doing. A new table with a person in it fails this test until
 * somebody says which it is.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { HOLDS, HOLDS_MANY } from '../../functions/_shared/extensionRemove.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

/** read by a line of its own in extensionRemove.ts */
const OWN_LINE = [
  'facet_assertions.person_id',
  'friend_intro_asks.asker_person_id',
  'friend_intro_asks.target_person_id',
  'friend_invites.to_person_id',
  'ties.a_person_id',
  'ties.b_person_id',
];
/** what Orbit worked out, read or suggested by itself */
const ORBITS_OWN = [
  'affiliations.person_id',
  'claude_batch_requests.person_id',
  'dossiers.person_id',
  'extension_people.person_id',
  'facts.person_id',
  'friend_shares.person_id',
  'merge_suggestions.person_a',
  'merge_suggestions.person_b',
  'person_identities.person_id',
  'profile_reads.person_id',
  'profile_requests.person_id',
  'recommendations.person_id',
  'social_match_asks.person_id',
  'suggestions.person_id',
  'tie_scores.person_id',
  // the retired warm-up's history: nothing reads it, and it goes with the person
  'warmup_actions.person_id',
  'warmups.person_id',
];

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

it('every column that names a person is known to the remove', async () => {
  const rows = await t.db.sql<{ c: string }>`
    select c.table_name || '.' || c.column_name as c from information_schema.columns c
      join information_schema.tables b using (table_schema, table_name)
     where c.table_schema = 'orbit' and b.table_type = 'BASE TABLE' and c.column_name ~ 'person'
       and c.udt_name in ('uuid', '_uuid')`;
  const known = [...[...HOLDS, ...HOLDS_MANY].map((x) => x.join('.')), ...OWN_LINE, ...ORBITS_OWN];
  expect(rows.map((r) => r.c).sort()).toEqual([...new Set(known)].sort());
});
