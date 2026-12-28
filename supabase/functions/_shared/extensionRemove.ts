/**
 * Taking the Chrome extension's import out again: the people only it brought, the student's own LinkedIn keys it
 * attached, where the import stood, and every token.
 *
 * Someone stays when anything else holds them: another source (Unipile, LinkedIn's own file, mail, a calendar), or
 * anything the student did with them (a note, a tag, a chat, a message, a draft, an ask, a word of their own on the
 * person), and when the web app said LinkedIn's own file holds them too (POST /extension/keep). When LinkedIn is or was
 * also connected to Orbit nobody is deleted: both ways bring the same connections, so there is no telling that one of
 * them is the extension's alone.
 */
import type { Db } from './db.ts';
import { dropWaiting, EXTENSION_PROVIDER, type ExtensionState } from './extension.ts';
import { shareRefreshKey } from './friends/shares.ts';
import { sqlQueue } from './queue.ts';

/**
 * What on a person's own row says the student did something with them. (`recruiter` is read off a headline, so it says
 * nothing of the student.)
 */
const TOUCHED = `(p.primary_email is not null or coalesce(p.notes, '') <> '' or cardinality(p.tags) > 0
  or coalesce(p.relationship_type, 'unknown') not in ('unknown', 'recruiter')
  or p.do_not_contact or p.private or p.contact_mark is not null or coalesce(p.cold_pitch->>'by' = 'student', false)
  or coalesce(p.hidden_reason = 'kept', false) or (p.hidden_at is not null and p.hidden_reason is null))`;

/** Tables that hold something of the student's on a person, by the column that names the person. */
export const HOLDS: readonly [table: string, column: string][] = [
  ['chats', 'person_id'],
  ['drafts', 'person_id'],
  ['messages', 'from_person_id'],
  ['intro_requests', 'target_person_id'],
  ['intro_requests', 'introducer_person_id'],
  ['tie_labels', 'person_id'],
  ['memories', 'person_id'],
  ['warmups', 'person_id'],
  ['linkedin_connects', 'person_id'],
  ['comment_posts', 'person_id'],
  ['action_items', 'person_id'],
  ['blocked_pairs', 'a_person_id'],
  ['blocked_pairs', 'b_person_id'],
  ['social_links', 'person_id'],
  ['text_days', 'person_id'],
  ['social_not_same', 'person_id'],
  ['social_lookups', 'target_person_id'],
  ['draft_edits', 'person_id'],
  ['search_labels', 'person_id'],
  ['do_not_merge', 'person_a'],
  ['do_not_merge', 'person_b'],
  ['action_dismissals', 'person_id'],
];
/** The same, where a row names several people. */
export const HOLDS_MANY: readonly [table: string, column: string][] = [
  ['notes', 'person_ids'],
  ['threads', 'participant_person_ids'],
  ['messages', 'to_person_ids'],
  ['messages', 'cc_person_ids'],
  ['send_batches', 'person_ids'],
  ['calendar_events', 'attendee_person_ids'],
];

/**
 * Everyone of the student's ($1) that something holds, as one list read once: asking table by table for each of up to
 * 10,000 people would read the student's messages as many times.
 */
const HELD = [
  ...HOLDS.map(([t, c]) => `select x.${c} from orbit.${t} x where x.user_id = $1::uuid`),
  ...HOLDS_MANY.map(([t, c]) => `select unnest(x.${c}) from orbit.${t} x where x.user_id = $1::uuid`),
  // the student said the two know each other well
  `select unnest(array[x.a_person_id, x.b_person_id]) from orbit.ties x
    where x.user_id = $1::uuid and x.kind = 'student_says_close'`,
  // what they are, in the student's own words
  `select x.person_id from orbit.facet_assertions x where x.user_id = $1::uuid and x.source = 'user'`,
  'select x.to_person_id from orbit.friend_invites x where x.from_user_id = $1::uuid',
  // the student asked a friend about them, or a friend asked the student
  'select x.asker_person_id from orbit.friend_intro_asks x where x.asker_user_id = $1::uuid',
  'select x.target_person_id from orbit.friend_intro_asks x where x.friend_user_id = $1::uuid',
].join('\n union all ');

export async function removeExtensionImport(db: Db, userId: string, now: Date): Promise<number> {
  const removed = await db.begin(async (tx) => {
    const [row] = await tx.sql<{ sync_state: { linkedin?: ExtensionState } | null }>`
      select sync_state from orbit.integration_accounts
       where user_id = ${userId}::uuid and provider = ${EXTENSION_PROVIDER} for update`;
    await dropWaiting(tx, userId);
    const [li] = await tx.sql<{ connected: boolean }>`
      select exists (select 1 from orbit.integration_accounts
                      where user_id = ${userId}::uuid and provider = 'linkedin'
                        and (last_synced_at is not null or sync_state->'linkedin'->>'stage' is not null)) as connected`;
    const gone = li?.connected
      ? []
      : await tx.query<{ id: string }>(
          `with held(id) as (${HELD})
           delete from orbit.people p using orbit.extension_people e
            where e.user_id = $1::uuid and e.person_id = p.id and p.user_id = $1::uuid and not p.is_self
              and p.sources <@ array['linkedin']::text[] and not ${TOUCHED}
              and not exists (select 1 from held where held.id = p.id)
           returning p.id`,
          [userId],
        );
    // a hard delete reaches the browser through the audit log, as /sync/push's do
    if (gone.length)
      await tx.sql`
        insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
        select ${userId}::uuid, 'user', 'sync.delete', 'people', id,
               ${{ reason: 'source_removed', source: EXTENSION_PROVIDER }}::jsonb
          from unnest(${gone.map((g) => g.id)}::text[]) as id`;
    await tx.sql`delete from orbit.extension_people where user_id = ${userId}::uuid`;

    // the student's own LinkedIn, when it came from here and not from a LinkedIn that is connected
    const self = row?.sync_state?.linkedin;
    if (!li?.connected) {
      await tx.sql`
        delete from orbit.person_identities where user_id = ${userId}::uuid and source = 'linkedin_extension_me'`;
      if (self?.selfMemberId)
        await tx.sql`
          update orbit.people set linkedin_member_id = null,
                 linkedin_slug = case when linkedin_slug = ${self.selfSlug ?? null} and linkedin_url is null
                                      then null else linkedin_slug end
           where user_id = ${userId}::uuid and is_self and linkedin_member_id = ${self.selfMemberId}`;
    }
    await tx.sql`
      delete from orbit.integration_accounts where user_id = ${userId}::uuid and provider = ${EXTENSION_PROVIDER}`;
    await tx.sql`
      update orbit.extension_tokens set revoked_at = ${now}::timestamptz
       where user_id = ${userId}::uuid and revoked_at is null`;
    await tx.sql`
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      values (${userId}::uuid, 'user', 'linkedin.extension_remove', 'integration_accounts', ${EXTENSION_PROVIDER},
              ${{ people: gone.length }}::jsonb)`;
    return gone.length;
  });
  // what friends see of the student's network follows
  if (removed)
    await sqlQueue(db)
      .enqueue({
        kind: 'friend_shares_refresh',
        userId,
        payload: {},
        dedupeKey: shareRefreshKey(userId, now, 'extension_removed'),
      })
      .catch(() => null);
  return removed;
}
