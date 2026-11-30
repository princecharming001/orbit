/**
 * Plan 47: what the estimate needs from each role, kept beside it so a list of thousands is estimated with no posting
 * read again and no model call.
 *
 *   fillFeatures   a few hundred roles a tick whose features are missing or stale (a new role, a text read since, new
 *                  places): the skills and words of the listing (core `jobFeaturesOf`) and its places as metro,
 *                  region and country keys (core `placeKeysOfAll`). Pure CPU: about half a millisecond a role with
 *                  its text (measured 2026-11-30), so 300 a tick is well inside a worker run's allowance.
 *   refreshIdf     once a day: how many open roles name each of the commonest words (`orbit_private.role_stats`,
 *                  key 'idf'), one SQL statement over the kept features.
 *   loadIdf        that table for a request, held in memory for half an hour.
 *
 * `rolePlacesReady` hands the place index to core's Roles functions (`setRolePlaces`): every Roles route and the tick
 * call it before they match a place.
 */
import {
  type IdfTable,
  type JobFeatures,
  jobFeaturesOf,
} from '../../../../packages/core/src/roles/estimate.ts';
import { placeKeysOfAll, rolePlaces, setRolePlaces } from '../../../../packages/core/src/roles/place.ts';
import { PLACES_DATA } from '../../../../packages/core/src/search/places.data.ts';
import { buildPlaceIndex, type PlaceIndex } from '../../../../packages/core/src/search/places.ts';
import type { Db } from '../db.ts';
import { counted, setMark } from './usage.ts';

/** A change to what `jobFeaturesOf` or the place keys give is a new version: every open role is read again. */
export const FEATURES_VERSION = '1';
/** Roles whose features one tick fills at most. */
export const FEATURES_PER_TICK = 300;
const PART = 100;
/** Words kept in the IDF table: the commonest. A word not in it is rare, which is all the estimate needs to know. */
export const IDF_WORDS = 4000;

let index: PlaceIndex | undefined;

/** The place index, built once for the isolate and shared with core's Roles functions. */
export function rolePlacesReady(): PlaceIndex {
  index ??= buildPlaceIndex(PLACES_DATA);
  if (rolePlaces() !== index) setRolePlaces(index);
  return index;
}

/**
 * Fill the features and place keys of open roles that have none, or whose text or places changed since. Returns how
 * many it filled. Stops at its share of the tick.
 */
export async function fillFeatures(
  db: Db,
  run: { clock: () => number; deadline: number; max?: number },
): Promise<number> {
  const places = rolePlacesReady();
  let filled = 0;
  const max = run.max ?? FEATURES_PER_TICK;
  while (filled < max && run.clock() < run.deadline) {
    const rows = await db.sql<{
      id: string;
      title: string;
      team: string | null;
      company_name: string;
      text: string | null;
      places: string[] | null;
    }>`
      select id::text as id, title, team, company_name, text, places from orbit_private.jobs
       where closed_at is null
         and features_hash is distinct from
             md5(${FEATURES_VERSION} || '|' || coalesce(text_hash, '') || '|' || array_to_string(places, ';'))
       order by (dupe_of is null) desc, first_seen_at desc
       limit ${Math.min(PART, max - filled)}::int`;
    if (!rows.length) break;
    const out = rows.map((r) => {
      const features: JobFeatures = jobFeaturesOf(
        { title: r.title, ...(r.team ? { team: r.team } : {}), companyName: r.company_name },
        r.text,
      );
      return { id: r.id, features, place_keys: placeKeysOfAll(r.places ?? [], places) };
    });
    await db.query(
      `update orbit_private.jobs j
          set features = x.features, place_keys = coalesce(x.place_keys, '{}'),
              features_hash = md5($2 || '|' || coalesce(j.text_hash, '') || '|' || array_to_string(j.places, ';'))
         from jsonb_to_recordset($1::jsonb) as x(id uuid, features jsonb, place_keys text[])
        where j.id = x.id`,
      [JSON.stringify(out), FEATURES_VERSION],
    );
    filled += rows.length;
  }
  return filled;
}

/** Once a day: the IDF table of the open roles, from their kept features. Returns the words kept, or null. */
export async function refreshIdf(db: Db, now: Date): Promise<number | null> {
  if (await counted(db, now, 'idf_done')) return null;
  const [r] = await db.sql<{ words: number }>`
    with open as (
      select features from orbit_private.jobs
       where closed_at is null and dupe_of is null and features is not null),
    df as (
      select t->>0 as word, count(*)::int as n
        from open, jsonb_array_elements(open.features->'tokens') t
       group by 1
      having count(*) >= 2
       order by 2 desc
       limit ${IDF_WORDS}::int),
    kept as (
      insert into orbit_private.role_stats (key, value, updated_at)
      select 'idf',
             jsonb_build_object('n', (select count(*) from open),
                                'df', coalesce((select jsonb_object_agg(word, n) from df), '{}'::jsonb)),
             ${now}::timestamptz
      on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at
      returning value)
    select (select count(*)::int from df) as words from kept`;
  await setMark(db, now, 'idf_done', 1);
  idfMem = undefined;
  return r?.words ?? 0;
}

let idfMem: { at: number; table: IdfTable | undefined } | undefined;
const IDF_HOLD_MS = 30 * 60_000;

/** The IDF table of the open roles, when the worker has made one with enough roles behind it. */
export async function loadIdf(db: Db, clock: () => number = Date.now): Promise<IdfTable | undefined> {
  if (idfMem && clock() - idfMem.at < IDF_HOLD_MS) return idfMem.table;
  const [r] = await db.sql<{ value: IdfTable | null }>`
    select value from orbit_private.role_stats where key = 'idf'`.catch(() => []);
  const v = r?.value;
  const table =
    v && typeof v.n === 'number' && v.n >= 500 && v.df && typeof v.df === 'object' ? v : undefined;
  idfMem = { at: clock(), table };
  return table;
}

/** Test hook: forget the table held in memory. */
export function resetIdfForTests(): void {
  idfMem = undefined;
}
