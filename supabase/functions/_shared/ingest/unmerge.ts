/**
 * Taking a merge back on the server. `mergePeople` (ingest/people.ts) keeps what it takes in the audit row of the
 * merge (`people.merge`, details.undo): the two people's fields as they were, the ids of every row it pointed at the
 * person kept, and the rows it deleted. `unmergePeople` plays that back and writes `people.unmerge`.
 *
 * The rule for what happened since: anything that came to the merged person AFTER the merge (new mail, a new draft,
 * a later edit) stays with the record that was kept. A row goes back only if it still points at the person kept; a
 * field the person kept took from the other is given back only while it still holds that value. The pair is then
 * written to do_not_merge, so no ingest and no settle job joins the two again.
 *
 * Not put back: the folded person's ties (the next score run builds them again, as after any merge), and a merge the
 * student made by picking who stays after attaching an Instagram or X account (that one says it cannot be undone).
 */
import type { Db } from '../db.ts';

type Row = Record<string, unknown>;

/** Columns that hold one person: `update … set column = survivor where column = loser`. */
export const MOVED_COLUMNS: readonly (readonly [table: string, column: string])[] = [
  ['person_identities', 'person_id'],
  ['messages', 'from_person_id'],
  ['affiliations', 'person_id'],
  ['chats', 'person_id'],
  ['drafts', 'person_id'],
  ['draft_edits', 'person_id'],
  ['facts', 'person_id'],
  ['recommendations', 'person_id'],
  ['memories', 'person_id'],
  ['action_dismissals', 'person_id'],
  ['action_items', 'person_id'],
  ['suggestions', 'person_id'],
  ['dossiers', 'person_id'],
  ['intro_requests', 'target_person_id'],
  ['intro_requests', 'introducer_person_id'],
];

/** Columns that hold a list of people. */
export const MOVED_LISTS: readonly (readonly [table: string, column: string])[] = [
  ['messages', 'to_person_ids'],
  ['messages', 'cc_person_ids'],
  ['threads', 'participant_person_ids'],
  ['calendar_events', 'attendee_person_ids'],
  ['notes', 'person_ids'],
  ['send_batches', 'person_ids'],
];

/** What the person kept takes from the other when it has none of its own. */
export const TAKEN_FIELDS = [
  'primary_email',
  'headline',
  'title',
  'org_id',
  'org_raw',
  'location',
  'school',
  'photo_url',
  'linkedin_url',
  'linkedin_slug',
  'linkedin_member_id',
  // the student's "I've talked to them" (plan 48)
  'contact_mark',
] as const;

/** The fields of a person a merge can change, kept as they were. */
export const KEPT_FIELDS = [...TAKEN_FIELDS, 'sources', 'first_seen_at', 'last_interaction_at'] as const;

/** What a merge keeps so it can be taken back (audit_log.details.undo of `people.merge`). */
export interface MergeUndo {
  v: 1;
  /** the two people's fields before the merge */
  survivor: Row;
  loser: Row;
  /**
   * Ids of the rows pointed at the person kept, under `table.column`. For a list column, `table.column` holds the
   * rows where only the folded person was listed, and `table.column+` those where both were (one entry was dropped).
   */
  moved: Record<string, string[]>;
  /** rows the merge deleted, whole: dossiers, tie_labels, tie_scores, and open merge_suggestions as they were */
  deleted: Record<string, Row[]>;
  /** the person kept had a closeness rating of their own */
  survivorHadLabel: boolean;
}

export const pick = (row: Row, keys: readonly string[]): Row =>
  Object.fromEntries(keys.map((k) => [k, row[k] ?? null]));

export type UnmergeResult =
  | { status: 'undone'; kept: string; restored: string }
  /** no such merge of this user's */
  | { status: 'not_found' }
  /** a merge with nothing kept to undo it by (made before this, or the student's own pick) */
  | { status: 'not_undoable' }
  | { status: 'already_undone' }
  /** the person kept is gone (deleted, or folded into someone else since): there is nothing to split */
  | { status: 'gone' };

/** Take one merge back. `mergeId` is the id of its audit row. */
export async function unmergePeople(db: Db, userId: string, mergeId: string): Promise<UnmergeResult> {
  if (!/^\d{1,18}$/.test(mergeId)) return { status: 'not_found' };
  return db.begin(async (tx): Promise<UnmergeResult> => {
    const [m] = await tx.sql<{ id: string; target_id: string; details: Row }>`
      select id::text as id, target_id, details from orbit.audit_log
       where id = ${mergeId}::bigint and user_id = ${userId}::uuid and action = 'people.merge'
       for update`;
    if (!m) return { status: 'not_found' };
    const undo = m.details.undo as MergeUndo | undefined;
    const survivor = m.target_id;
    const loser = m.details.merged as string | undefined;
    if (!undo || undo.v !== 1 || !loser) return { status: 'not_undoable' };
    const done = await tx.sql`
      select 1 from orbit.audit_log
       where user_id = ${userId}::uuid and action = 'people.unmerge' and details->>'merge' = ${m.id}`;
    if (done.length) return { status: 'already_undone' };
    const [ok] = await tx.sql`
      select 1 from orbit.people s, orbit.people l
       where s.id = ${survivor}::uuid and s.user_id = ${userId}::uuid and s.deleted_at is null and s.merged_into is null
         and l.id = ${loser}::uuid and l.user_id = ${userId}::uuid and l.merged_into = s.id`;
    if (!ok) return { status: 'gone' };
    const p = [userId, loser, survivor];

    // 1. the person kept gives back what it took, where it still holds it; "do not contact" is never switched off
    const gaveBack = TAKEN_FIELDS.map(
      (c) =>
        `${c} = case when ($3::jsonb->>'${c}') is null and s.${c}::text is not distinct from ($4::jsonb->>'${c}')
                     then null else s.${c} end`,
    ).join(',\n         ');
    await tx.query(
      `update orbit.people s set
         ${gaveBack},
         sources = array(select x from unnest(s.sources) with ordinality u(x, n)
                          where x = any(array(select jsonb_array_elements_text($3::jsonb->'sources')))
                             or x <> all(array(select jsonb_array_elements_text($4::jsonb->'sources')))
                          order by n),
         first_seen_at = case when s.first_seen_at is not distinct from
                                   least(($3::jsonb->>'first_seen_at')::timestamptz, ($4::jsonb->>'first_seen_at')::timestamptz)
                              then ($3::jsonb->>'first_seen_at')::timestamptz else s.first_seen_at end,
         last_interaction_at = case when s.last_interaction_at is not distinct from
                                   greatest(($3::jsonb->>'last_interaction_at')::timestamptz, ($4::jsonb->>'last_interaction_at')::timestamptz)
                              then ($3::jsonb->>'last_interaction_at')::timestamptz else s.last_interaction_at end
       where s.id = $2::uuid and s.user_id = $1::uuid`,
      [userId, survivor, undo.survivor, undo.loser],
    );
    // 2. the folded person is a person again, with the address and profile that were theirs
    await tx.query(
      `update orbit.people set merged_into = null,
         primary_email = $4::jsonb->>'primary_email',
         linkedin_member_id = $4::jsonb->>'linkedin_member_id',
         linkedin_slug = $4::jsonb->>'linkedin_slug'
       where id = $2::uuid and user_id = $1::uuid and merged_into = $3::uuid`,
      [...p, undo.loser],
    );
    // 3. rows that were theirs go back, where they still point at the person kept
    for (const [table, column] of MOVED_COLUMNS) {
      const ids = undo.moved[`${table}.${column}`];
      if (!ids?.length) continue;
      await tx.query(
        `update orbit.${table} set ${column} = $2::uuid
          where user_id = $1::uuid and id = any($4::uuid[]) and ${column} = $3::uuid`,
        [...p, ids],
      );
    }
    for (const [table, column] of MOVED_LISTS) {
      const only = undo.moved[`${table}.${column}`];
      if (only?.length)
        await tx.query(
          `update orbit.${table} set ${column} = array_replace(${column}, $3::uuid, $2::uuid)
            where user_id = $1::uuid and id = any($4::uuid[]) and $3::uuid = any(${column})
              and not $2::uuid = any(${column})`,
          [...p, only],
        );
      const both = undo.moved[`${table}.${column}+`];
      if (both?.length)
        await tx.query(
          `update orbit.${table} set ${column} = array_append(${column}, $2::uuid)
            where user_id = $1::uuid and id = any($3::uuid[]) and not $2::uuid = any(${column})`,
          [userId, loser, both],
        );
    }
    // 4. rows the merge deleted are back as they were (a research brief, the closeness rating and score)
    for (const table of ['dossiers', 'tie_labels', 'tie_scores'])
      for (const row of undo.deleted[table] ?? [])
        await tx.query(
          `insert into orbit.${table} select * from jsonb_populate_record(null::orbit.${table}, $1::jsonb)
           on conflict do nothing`,
          [row],
        );
    // the rating the person kept took over goes back with its owner, unless the student changed it since
    const [label] = undo.deleted.tie_labels ?? [];
    if (label && !undo.survivorHadLabel)
      await tx.query(
        `delete from orbit.tie_labels where user_id = $1::uuid and person_id = $2::uuid
            and closeness = ($3::jsonb->>'closeness')::int`,
        [userId, survivor, label],
      );
    // 5. questions that were open about the folded person are about them again (one dropped as a double is back)
    for (const row of undo.deleted.merge_suggestions ?? [])
      await tx.query(
        `insert into orbit.merge_suggestions
         select * from jsonb_populate_record(null::orbit.merge_suggestions, $1::jsonb)
         on conflict (id) do update set person_a = excluded.person_a, person_b = excluded.person_b
           where orbit.merge_suggestions.status = 'open'`,
        [row],
      );
    // 6. different people from now on: never merged again, and the question about the two is answered
    const [a, b] = survivor < loser ? [survivor, loser] : [loser, survivor];
    await tx.sql`
      insert into orbit.do_not_merge (user_id, person_a, person_b)
      values (${userId}::uuid, ${a}::uuid, ${b}::uuid) on conflict do nothing`;
    const answered = await tx.query(
      `update orbit.merge_suggestions set status = 'rejected', decided_at = now()
        where user_id = $1::uuid and status in ('open', 'merged')
          and ((person_a = $2::uuid and person_b = $3::uuid) or (person_a = $3::uuid and person_b = $2::uuid))
        returning id`,
      p,
    );
    if (!answered.length)
      await tx.query(
        `insert into orbit.merge_suggestions (user_id, person_a, person_b, score, features, status, decided_at)
         values ($1::uuid, $3::uuid, $2::uuid, 0, '{}'::jsonb, 'rejected', now())`,
        p,
      );
    await tx.query(
      `insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
       values ($1::uuid, 'user', 'people.unmerge', 'people', $3::text,
               jsonb_build_object('restored', $2::text, 'merge', $4::text))`,
      [...p, m.id],
    );
    return { status: 'undone', kept: survivor, restored: loser };
  });
}

/** How long a merge stays on the "Merged for you" list, and how many it shows. */
export const MERGED_LIST_DAYS = 30;
export const MERGED_LIST_MAX = 20;

export interface MergedRow {
  /** the merge's id, for the undo */
  id: string;
  /** the person kept */
  personId: string;
  /** the person folded into them */
  mergedId: string;
  name: string;
  at: string;
  /** Orbit merged them on its own, or the student said they are one person */
  by: 'orbit' | 'student';
}

/**
 * The merges of the last 30 days that can still be taken back, newest first, at most 20: there
 * is something kept to undo it by, it has not been undone, and the person kept is still there with the other folded
 * into them.
 */
export async function mergedForYou(db: Db, userId: string, now: Date): Promise<MergedRow[]> {
  const rows = await db.sql<{
    id: string;
    person_id: string;
    merged_id: string;
    name: string;
    at: string;
    actor: string;
  }>`
    select a.id::text as id, a.actor, s.id::text as person_id, l.id::text as merged_id, s.display_name as name,
           to_char(a.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
      from orbit.audit_log a
      join orbit.people s on s.id::text = a.target_id and s.user_id = a.user_id
                         and s.deleted_at is null and s.merged_into is null
      join orbit.people l on l.id::text = a.details->>'merged' and l.user_id = a.user_id and l.merged_into = s.id
     where a.user_id = ${userId}::uuid and a.action = 'people.merge' and a.details->'undo' is not null
       and a.created_at > ${now}::timestamptz - make_interval(days => ${MERGED_LIST_DAYS}::int)
       and not exists (select 1 from orbit.audit_log u
                        where u.user_id = a.user_id and u.action = 'people.unmerge'
                          and u.details->>'merge' = a.id::text)
     order by a.created_at desc, a.id desc
     limit ${MERGED_LIST_MAX}::int`;
  return rows.map((r) => ({
    id: r.id,
    personId: r.person_id,
    mergedId: r.merged_id,
    name: r.name,
    at: r.at,
    by: r.actor === 'user' ? 'student' : 'orbit',
  }));
}
