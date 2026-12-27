/**
 * LinkedIn connection requests already out, and the message kept for after one is accepted.
 *
 *   requestOut         whether Orbit knows of a request from the student to this person that is still waiting (sent
 *                      or unconfirmed in orbit.linkedin_connects): no second request is ever sent while one waits
 *   markRequestSent    a request went (a note sent as a request): the same once-per-person marker Connect writes,
 *                      so Connect and a later draft both see it
 *   readyAfterAccept   the people who just became connections: a message kept for after they accept
 *                      (DRAFT_AFTER_ACCEPT) becomes a ready draft (DRAFT_ACCEPTED) with one notification, and the
 *                      time they accepted is kept on it (`ask.accepted_at`). One the student approved with the
 *                      request (core linkedin/afterAccept.ts) is approved instead for 5 to 15 minutes after the accept
 *                      and its send job queued (sending/send.ts checks everything again at that time), unless the
 *                      words changed since, the approval is too old, they are do-not-contact, they wrote first, or
 *                      the accept was noticed too late: then it is a ready draft like any other. Someone the
 *                      student took off the pipeline (every card of theirs archived) gets nothing on its own and
 *                      no notification: the words wait on their page.
 */
import {
  AFTER_ACCEPT_APPROVAL_DAYS,
  afterAcceptHash,
  afterAcceptSendAt,
  clockWords,
  DRAFT_ACCEPTED,
  DRAFT_AFTER_ACCEPT,
} from '@orbit/core/linkedin/afterAccept';
import type { Db } from '../db.ts';
import type { Queue } from '../queue.ts';
import { iso } from '../rows.ts';
import { validZone } from '../zones.ts';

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

/** Who accepted, and when (the relation's own time when LinkedIn gave one). */
export interface Accepted {
  personId: string;
  acceptedAt?: string | null;
}

/**
 * They accepted: each message kept for after (DRAFT_AFTER_ACCEPT) for these people becomes a ready draft
 * (DRAFT_ACCEPTED) with the accept time on it, or, when the student approved it with the request and it still holds,
 * is approved to go 5 to 15 minutes after the accept, with its send job queued (`queue`; without one the cadence
 * scan's due sends pick it up). The student gets one notification per person. Returns the drafts that changed.
 */
export async function readyAfterAccept(
  db: Db,
  userId: string,
  accepted: (string | Accepted)[],
  now: Date,
  opts: { queue?: Queue; random?: () => number } = {},
): Promise<{ draftId: string; personId: string; sendAt?: string }[]> {
  const when = new Map<string, Date>();
  for (const a of accepted) {
    const { personId, acceptedAt } = typeof a === 'string' ? { personId: a, acceptedAt: null } : a;
    const t = acceptedAt ? new Date(acceptedAt) : now;
    const at = Number.isNaN(t.getTime()) || t > now ? now : t;
    const had = when.get(personId);
    if (!had || at < had) when.set(personId, at);
  }
  const personIds = [...when.keys()];
  if (!personIds.length) return [];
  const ready = await db.sql<{
    id: string;
    person_id: string;
    body: string;
    ask: { after_accept?: { hash?: string; approved_at?: string } } | null;
  }>`
    update orbit.drafts set error = ${DRAFT_ACCEPTED}, updated_at = ${now}::timestamptz
     where user_id = ${userId}::uuid and person_id = any(${personIds}::uuid[]) and channel = 'linkedin'
       and status = 'draft' and error = ${DRAFT_AFTER_ACCEPT}
    returning id, person_id, body, ask`;
  if (!ready.length) return [];
  const people = [...new Set(ready.map((r) => r.person_id))];
  const names = await db.sql<{
    id: string;
    display_name: string;
    first_name: string | null;
    do_not_contact: boolean;
    off_pipeline: boolean;
  }>`
    select p.id, p.display_name, p.first_name, p.do_not_contact,
           -- taken off the pipeline and not put back (core linkedin/afterAccept.ts offPipeline): they had a card and
           -- every card of theirs is archived
           (exists (select 1 from orbit.chats c where c.user_id = ${userId}::uuid and c.person_id = p.id)
            and not exists (select 1 from orbit.chats c
                             where c.user_id = ${userId}::uuid and c.person_id = p.id and c.stage <> 'archived'))
             as off_pipeline
      from orbit.people p where p.id = any(${people}::uuid[])`;
  const byId = new Map(names.map((p) => [p.id, p]));
  const [u] = await db.sql<{ timezone: string | null }>`
    select timezone from orbit.users where id = ${userId}::uuid`;
  const zone = validZone(u?.timezone ?? '') ?? 'America/New_York';
  const out: { draftId: string; personId: string; sendAt?: string }[] = [];
  /** per person, the soonest follow-up going on its own, for the notification */
  const goes = new Map<string, Date>();
  for (const r of ready) {
    const acceptedAt = when.get(r.person_id) ?? now;
    await db.sql`
      update orbit.drafts set ask = coalesce(ask, '{}'::jsonb) || ${{ accepted_at: iso(acceptedAt) }}::jsonb
       where id = ${r.id}::uuid`;
    const sendAt = await sendsOnItsOwn(db, userId, r, byId.get(r.person_id), acceptedAt, now, opts.random);
    if (!sendAt) {
      out.push({ draftId: r.id, personId: r.person_id });
      continue;
    }
    const [row] = await db.sql<{ id: string }>`
      update orbit.drafts set status = 'approved', send_at = ${sendAt}::timestamptz, error = null,
                              ask = coalesce(ask, '{}'::jsonb) || '{"send_time":"after_accept"}'::jsonb
       where id = ${r.id}::uuid and status = 'draft' and error = ${DRAFT_ACCEPTED}
      returning id`;
    if (!row) {
      out.push({ draftId: r.id, personId: r.person_id });
      continue;
    }
    await db.sql`
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      values (${userId}::uuid, 'system', 'draft.schedule', 'drafts', ${r.id},
              ${{ reason: 'after_accept', send_at: iso(sendAt), accepted_at: iso(acceptedAt) }}::jsonb)`;
    await opts.queue?.enqueue(
      {
        kind: 'send.draft',
        userId,
        payload: { draftId: r.id },
        dedupeKey: `send:${r.id}:after_accept:${iso(sendAt)}`,
      },
      { delaySec: Math.max(1, Math.ceil((sendAt.getTime() - now.getTime()) / 1000)) },
    );
    const had = goes.get(r.person_id);
    if (!had || sendAt < had) goes.set(r.person_id, sendAt);
    out.push({ draftId: r.id, personId: r.person_id, sendAt: iso(sendAt)! });
  }
  for (const id of people) {
    const p = byId.get(id);
    // someone the student took off the pipeline: the message is ready on their page, and nothing is said about it
    if (!p || p.off_pipeline) continue;
    const first = p.first_name?.trim() || p.display_name.split(/\s+/)[0] || 'They';
    const at = goes.get(id);
    const body = at
      ? `Your follow up sends about ${clockWords(at, zone)}. Cancel it in Drafts, Scheduled.`
      : 'Your message is ready to send.';
    await db.sql`
      insert into orbit.notifications (user_id, kind, title, body, link, created_at, updated_at)
      values (${userId}::uuid, 'system', ${`${first} accepted your request`}, ${body},
              ${at ? '/inbox?tab=scheduled' : '/inbox'}, ${now}::timestamptz, ${now}::timestamptz)`;
  }
  return out;
}

/**
 * When a follow-up the student approved with the request goes, or undefined when it waits for their tap: the words
 * are the ones approved (hash) and the approval is theirs in the audit log within AFTER_ACCEPT_APPROVAL_DAYS, they are
 * not do-not-contact and were not taken off the pipeline since, neither of them wrote since (they after the approval,
 * the student after the accept), and the accept was not noticed too late.
 */
async function sendsOnItsOwn(
  db: Db,
  userId: string,
  r: { id: string; person_id: string; body: string; ask: { after_accept?: { hash?: string } } | null },
  person: { do_not_contact: boolean; off_pipeline: boolean } | undefined,
  acceptedAt: Date,
  now: Date,
  random?: () => number,
): Promise<Date | undefined> {
  const hash = r.ask?.after_accept?.hash;
  if (!hash || !person || person.do_not_contact || person.off_pipeline || hash !== afterAcceptHash(r.body))
    return undefined;
  const [a] = await db.sql<{ created_at: Date }>`
    select created_at from orbit.audit_log
     where user_id = ${userId}::uuid and target_table = 'drafts' and target_id = ${r.id}
       and action = 'draft.confirm' and actor = 'user' and details->>'hash' = ${hash}
       and details->>'after_accept' = 'true'
       and created_at >= ${new Date(now.getTime() - AFTER_ACCEPT_APPROVAL_DAYS * 86_400_000)}::timestamptz
     order by created_at desc limit 1`;
  if (!a) return undefined;
  if (await wroteSince(db, userId, r.person_id, new Date(a.created_at))) return undefined;
  if (await studentWroteSince(db, userId, r.person_id, acceptedAt)) return undefined;
  return afterAcceptSendAt(acceptedAt, now, random);
}

/** They wrote to the student since `since`: their chat says so, or a one-to-one thread with them ends on their message. */
export async function wroteSince(db: Db, userId: string, personId: string, since: Date): Promise<boolean> {
  const [r] = await db.sql<{ wrote: boolean }>`
    select exists (select 1 from orbit.chats c
                    where c.user_id = ${userId}::uuid and c.person_id = ${personId}::uuid
                      and (c.data->>'lastInboundAt') is not null
                      and (c.data->>'lastInboundAt')::timestamptz > ${since}::timestamptz)
        or exists (select 1 from orbit.threads t
                    where t.user_id = ${userId}::uuid and t.participant_person_ids @> array[${personId}]::uuid[]
                      and coalesce(t.participant_count, 2) <= 2
                      and t.last_direction = 'in' and t.last_at > ${since}::timestamptz) as wrote`;
  return !!r?.wrote;
}

/** The note on a request shows in the chat with the time of the accept: only what came after this is a new message. */
const NOTE_MS = 60_000;

/**
 * The student wrote to them by hand after the accept, on LinkedIn or by email: the follow-up kept from before would
 * land on top of their own message, so it waits for their tap.
 */
export async function studentWroteSince(
  db: Db,
  userId: string,
  personId: string,
  acceptedAt: Date,
): Promise<boolean> {
  const [r] = await db.sql<{ wrote: boolean }>`
    select exists (select 1 from orbit.messages m join orbit.threads t on t.id = m.thread_id
                    where m.user_id = ${userId}::uuid and m.direction = 'out' and not m.is_automated
                      and m.sent_at > ${new Date(acceptedAt.getTime() + NOTE_MS)}::timestamptz
                      and coalesce(t.participant_count, 2) <= 2
                      and (m.to_person_ids @> array[${personId}]::uuid[]
                           or t.participant_person_ids @> array[${personId}]::uuid[])) as wrote`;
  return !!r?.wrote;
}
