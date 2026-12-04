/**
 * LinkedIn connection requests already out, and the message kept for after one is accepted.
 *
 *   requestOut         whether Orbit knows of a request from the student to this person that is still waiting (sent
 *                      or unconfirmed in orbit.linkedin_connects): no second request is ever sent while one waits
 *   markRequestSent    a request went (a note sent as a request): the same once-per-person marker Connect writes,
 *                      so Connect and a later draft both see it
 *   readyAfterAccept   the people who just became connections: a message kept for after they accept
 *                      (DRAFT_AFTER_ACCEPT) becomes a ready draft (DRAFT_ACCEPTED) with one notification. Nothing is
 *                      sent: the student sends it.
 */
import { DRAFT_ACCEPTED, DRAFT_AFTER_ACCEPT } from '@orbit/core/linkedin/afterAccept';
import type { Db } from '../db.ts';

/** Who on LinkedIn the marker names: their profile name when Orbit has it, else their member id. */
export function requestTargets(
  slug: string | null | undefined,
  memberId: string | null | undefined,
): string[] {
  return [
    ...(slug?.trim() ? [`in:${slug.trim().toLowerCase()}`] : []),
    ...(memberId ? [`id:${memberId}`] : []),
  ];
}

/** A request from the student to this person is waiting (or may have gone): true. */
export async function requestOut(
  db: Db,
  userId: string,
  person: { id: string; linkedin_slug?: string | null; linkedin_member_id?: string | null },
): Promise<boolean> {
  const targets = requestTargets(person.linkedin_slug, person.linkedin_member_id);
  const [row] = await db.sql<{ one: number }>`
    select 1 as one from orbit.linkedin_connects
     where user_id = ${userId}::uuid and status in ('sent', 'unconfirmed')
       and (person_id = ${person.id}::uuid or target = any(${targets}::text[]))
     limit 1`;
  return !!row;
}

/** Leave the once-per-person marker for a request that went (a draft sent as a request with its note). */
export async function markRequestSent(
  db: Db,
  userId: string,
  person: { id: string; linkedin_slug?: string | null; linkedin_member_id?: string | null },
  now: Date,
  invitationId: string | null = null,
): Promise<void> {
  const target = requestTargets(person.linkedin_slug, person.linkedin_member_id)[0];
  if (!target) return;
  await db.sql`
    insert into orbit.linkedin_connects (user_id, target, person_id, status, invitation_id, created_at, sent_at)
    values (${userId}::uuid, ${target}, ${person.id}::uuid, 'sent', ${invitationId}, ${now}::timestamptz,
            ${now}::timestamptz)
    on conflict (user_id, target) do update set status = 'sent', sent_at = excluded.sent_at,
      person_id = coalesce(orbit.linkedin_connects.person_id, excluded.person_id)`;
}

/**
 * They accepted: each message kept for after (DRAFT_AFTER_ACCEPT) for these people becomes a ready draft
 * (DRAFT_ACCEPTED), and the student gets one notification per person. Returns the drafts that became ready.
 */
export async function readyAfterAccept(
  db: Db,
  userId: string,
  personIds: string[],
  now: Date,
): Promise<{ draftId: string; personId: string }[]> {
  if (!personIds.length) return [];
  const ready = await db.sql<{ id: string; person_id: string }>`
    update orbit.drafts set error = ${DRAFT_ACCEPTED}, updated_at = ${now}::timestamptz
     where user_id = ${userId}::uuid and person_id = any(${personIds}::uuid[]) and channel = 'linkedin'
       and status = 'draft' and error = ${DRAFT_AFTER_ACCEPT}
    returning id, person_id`;
  if (!ready.length) return [];
  const people = [...new Set(ready.map((r) => r.person_id))];
  const names = await db.sql<{ id: string; display_name: string; first_name: string | null }>`
    select id, display_name, first_name from orbit.people where id = any(${people}::uuid[])`;
  for (const p of names) {
    const first = p.first_name?.trim() || p.display_name.split(/\s+/)[0] || 'They';
    await db.sql`
      insert into orbit.notifications (user_id, kind, title, body, link, created_at, updated_at)
      values (${userId}::uuid, 'system', ${`${first} accepted your request`},
              ${'Your message is ready to send.'}, ${'/inbox'}, ${now}::timestamptz,
              ${now}::timestamptz)`;
  }
  return ready.map((r) => ({ draftId: r.id, personId: r.person_id }));
}
