/**
 * A chat's message times, kept by the server (orbit.chats.data `lastInboundAt` / `lastOutboundAt`, the CoffeeChat
 * fields the browser reads for "Replies, last day", the reply rate and the bump timers). In local mode the browser's
 * own mail and LinkedIn readers set them; on an account the server stores the messages, and nothing set them, so every
 * account read 0 replies.
 *
 * `keepChatTimes` runs after every ingest that stored a message (Gmail, LinkedIn, Instagram, X), over the threads that
 * changed, in one statement:
 *   - lastOutboundAt: the newest message the student sent the chat's person, or the newest draft sent to them (a
 *     LinkedIn connection request leaves no message);
 *   - lastInboundAt: the newest message from the person (not automated), when it answers the student (core
 *     `answersOutreach`): in a chat still waiting on a first reply only a message at or after the outreach started
 *     counts, so someone who wrote first has not "replied".
 * Times only move forward, and a chat is written only when one moves (its updated_at then moves, and the browser
 * pulls it). `chatIds` instead reads everything stored for those chats' people: a chat the app just created. A thread
 * a sent draft went into is linked to that draft's chat (threads.chat_id) on the way.
 *
 * `moveOnReply` is the stage rule: once the classifier has read a reply (classify.message), the chat that waits on the
 * person (outreach_sent, no_response) moves to "replied". An auto-reply moves nothing, a decline or an unsubscribe
 * closes the chat instead (replies.ts closeOnReply), and Instagram and X already moved on arrival
 * (social/chats.ts afterInbound), so nothing is moved twice.
 */
import type { Db } from '../db.ts';
import { moveChat } from '../slots/slots.ts';

/** Stages in which the student's ask has not been answered yet (core AWAITING_FIRST_REPLY). */
export const AWAITING_FIRST_REPLY = ['identified', 'warming', 'outreach_sent', 'no_response'] as const;
/** The stages a reply moves to "replied" (the personal lane's WAITING_STAGES). */
export const REPLY_MOVES_FROM = ['outreach_sent', 'no_response'] as const;
/** Classes that are no answer (an auto-reply), or that close the chat instead of moving it on. */
export const NOT_A_REPLY: ReadonlySet<string> = new Set(['out_of_office', 'decline', 'unsubscribe']);
/** How a time is written into chats.data: the browser's own ISO form (Date#toISOString). */
export const ISO_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
/** A stored time that reads as a timestamp; anything else in chats.data is left unread. */
const ISO_LIKE = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}';

/** A time stored in chats.data, as a timestamptz (null when it does not read as one); `re` is ISO_LIKE's parameter. */
const at = (field: string, re = '$2') =>
  `case when c.data->>'${field}' ~ ${re} then (c.data->>'${field}')::timestamptz end`;

/**
 * The update, over the messages `m` (a CTE) and the open chats `chatsWhere` picks. $1 the user, $2 ISO_LIKE, $3 the
 * awaiting stages, $4 ISO_FORMAT, $5 the thread or chat ids.
 */
const timesSql = (messages: string, chatsWhere: string) => `
  with m as (${messages}),
  x as (
    select c.id, c.stage,
           ${at('lastInboundAt')} as had_in,
           ${at('lastOutboundAt')} as had_out,
           (select max(m.sent_at) from m where m.direction = 'in' and m.from_person_id = c.person_id) as in_at,
           greatest(
             (select max(m.sent_at) from m where m.direction = 'out' and c.person_id = any(m.to_person_ids)),
             (select max(d.sent_at) from orbit.drafts d
               where d.user_id = c.user_id and d.person_id = c.person_id and d.status = 'sent')) as out_at,
           least(
             ${at('firstOutreachAt')},
             ${at('introducedAt')},
             ${at('lastOutboundAt')},
             (select min(m.sent_at) from m where m.direction = 'out' and c.person_id = any(m.to_person_ids)
                 and m.sent_at >= c.created_at - interval '14 days'),
             (select min(d.sent_at) from orbit.drafts d
               where d.user_id = c.user_id and d.person_id = c.person_id and d.status = 'sent'
                 and d.kind <> 'forwardable_blurb' and d.sent_at >= c.created_at - interval '14 days'),
             case when c.stage in ('outreach_sent', 'no_response') then c.stage_entered_at end) as started
      from orbit.chats c
     where c.user_id = $1::uuid and c.archived_at is null and ${chatsWhere}
  ),
  y as (
    select x.id,
           case when x.in_at > coalesce(x.had_in, '-infinity'::timestamptz)
                 and (x.stage <> all($3::text[]) or x.in_at >= x.started) then x.in_at end as new_in,
           case when x.out_at > coalesce(x.had_out, '-infinity'::timestamptz) then x.out_at end as new_out
      from x
  )
  update orbit.chats c set data = c.data
         || case when y.new_in is null then '{}'::jsonb
                 else jsonb_build_object('lastInboundAt', to_char(y.new_in at time zone 'utc', $4)) end
         || case when y.new_out is null then '{}'::jsonb
                 else jsonb_build_object('lastOutboundAt', to_char(y.new_out at time zone 'utc', $4)) end
    from y
   where c.id = y.id and (y.new_in is not null or y.new_out is not null)
  returning c.id`;

const COLUMNS = 'm.direction, m.sent_at, m.from_person_id, m.to_person_ids';

/** The messages of the threads that changed, and the open chats of the people on them. */
const BY_THREADS = timesSql(
  `select ${COLUMNS} from orbit.messages m
    where m.user_id = $1::uuid and m.thread_id = any($5::uuid[]) and not m.is_automated`,
  `c.person_id in (select m.from_person_id from m where m.direction = 'in'
                   union select unnest(m.to_person_ids) from m where m.direction = 'out')`,
);

/** Everything stored with these chats' people. */
const BY_CHATS = timesSql(
  `select ${COLUMNS} from orbit.messages m
    where m.user_id = $1::uuid and not m.is_automated
      and (m.from_person_id = any(array(select person_id from orbit.chats where id = any($5::uuid[])))
        or m.to_person_ids && array(select person_id from orbit.chats where id = any($5::uuid[])))`,
  'c.id = any($5::uuid[])',
);

/**
 * A thread a sent draft went into belongs to that draft's chat (threads.chat_id, the link the browser's local readers
 * keep): a thread Orbit started is stored by the next sync, after the send. $1 user, $2 threads.
 */
const LINK_THREADS = `
  update orbit.threads t set chat_id = l.chat_id
    from (select distinct on (t2.id) t2.id, d.chat_id
            from orbit.threads t2
            join orbit.drafts d on d.user_id = t2.user_id and d.thread_external_id = t2.external_id
                               and d.channel = t2.provider
           where t2.user_id = $1::uuid and t2.id = any($2::uuid[]) and t2.chat_id is null
             and d.status = 'sent' and d.chat_id is not null
           order by t2.id, d.sent_at desc) l
   where t.id = l.id and t.chat_id is null`;

/** Moves lastInboundAt / lastOutboundAt forward from what is stored; returns the chats written. See the file comment. */
export async function keepChatTimes(
  db: Db,
  userId: string,
  scope: { threadIds: string[] } | { chatIds: string[] },
): Promise<string[]> {
  const byThreads = 'threadIds' in scope;
  const ids = [...new Set(byThreads ? scope.threadIds : scope.chatIds)].filter(Boolean);
  if (!ids.length) return [];
  if (byThreads) await db.query(LINK_THREADS, [userId, ids]);
  const rows = await db.query<{ id: string }>(byThreads ? BY_THREADS : BY_CHATS, [
    userId,
    ISO_LIKE,
    [...AWAITING_FIRST_REPLY],
    ISO_FORMAT,
    ids,
  ]);
  return rows.map((r) => r.id);
}

/**
 * `keepChatTimes` that never stops the ingest that called it: in its own savepoint, so a failure rolls back only this
 * and the messages stay stored. The next ingest for the person tries again.
 */
export async function keepChatTimesQuietly(
  db: Db,
  userId: string,
  scope: { threadIds: string[] } | { chatIds: string[] },
): Promise<string[]> {
  try {
    return await db.begin((tx) => keepChatTimes(tx, userId, scope));
  } catch (e) {
    console.warn('[orbit chat times]', e instanceof Error ? e.message : e);
    return [];
  }
}

/**
 * A reply the classifier read: the person's chat that waits on them moves to "replied" when the message came at or
 * after the outreach (see the file comment). Returns the chat moved, if any.
 */
export async function moveOnReply(
  db: Db,
  userId: string,
  messageId: string,
  replyClass: string,
  now: Date,
): Promise<string | null> {
  if (NOT_A_REPLY.has(replyClass)) return null;
  const [c] = await db.query<{ id: string; provider: string }>(
    `select c.id, m.provider
       from orbit.messages m
       join orbit.chats c on c.user_id = m.user_id and c.person_id = m.from_person_id and c.archived_at is null
      where m.id = $1::uuid and m.user_id = $2::uuid and m.direction = 'in' and not m.is_automated
        and m.provider in ('gmail', 'linkedin') and c.stage = any($3::text[])
        and m.sent_at >= least(
              ${at('firstOutreachAt', '$4')},
              ${at('introducedAt', '$4')},
              ${at('lastOutboundAt', '$4')},
              (select min(d.sent_at) from orbit.drafts d
                where d.user_id = c.user_id and d.person_id = c.person_id and d.status = 'sent'
                  and d.kind <> 'forwardable_blurb' and d.sent_at >= c.created_at - interval '14 days'),
              c.stage_entered_at)
      order by c.updated_at desc
      limit 1`,
    [messageId, userId, [...REPLY_MOVES_FROM], ISO_LIKE],
  );
  if (!c) return null;
  await moveChat(db, userId, c.id, 'replied', `${c.provider}_reply:${messageId}`, now);
  return c.id;
}
