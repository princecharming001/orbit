-- Replies on accounts. The morning brief read "Replies, last day 0" and "Reply rate 0%" for a student who had a reply:
-- the browser counts a reply from a chat's lastInboundAt (orbit.chats.data), which only the browser's own mail and
-- LinkedIn readers set, in local mode. On an account the server stores the messages, and no server code set it, so it
-- was never set. The functions now keep lastInboundAt / lastOutboundAt after every ingest (ingest/chatTimes.ts), link a
-- sent draft to the person's chat when it has none (a message the student wrote themselves is kept without one), and
-- link a thread to the chat its sent draft belongs to. This is the same for what is stored already, once:
--
--   1. a sent draft with no chat: the person's chat (their live one, else for anything but a first message any open
--      one; the draft's goal first, then the latest), opened no later than 14 days after the send;
--   2. a thread with no chat: the chat of the newest sent draft that went into it;
--   3. every open chat: lastOutboundAt from the newest message to the person or draft sent to them, and lastInboundAt
--      from the newest message from them (not automated) when it answers the student: in a chat still waiting on a
--      first reply, only one at or after the outreach began (core answersOutreach). Times only move forward.
--
-- Data only and additive: no table, column, function or trigger changes. Every step writes only what is unset or
-- older, so running it twice changes nothing the second time. Stages are not moved here (the reply classifier moves
-- a chat that waits on a reply as each new reply is read). A row it changes moves its updated_at, so browsers pull it.

-- 1. sent drafts without a chat ------------------------------------------------------------------------------------
with pick as (
  select d.id,
         (select c.id from orbit.chats c
           where c.user_id = d.user_id and c.person_id = d.person_id and c.archived_at is null
             and c.stage <> 'archived'
             and (d.kind not in ('outreach', 'first_touch', 'warm_first_touch')
                  or c.stage not in ('declined', 'no_response'))
             and d.sent_at >= c.created_at - interval '14 days'
           order by (c.stage not in ('declined', 'no_response')) desc,
                    (c.goal_id is not distinct from d.goal_id) desc, c.updated_at desc
           limit 1) as chat_id
    from orbit.drafts d
   where d.status = 'sent' and d.chat_id is null and d.sent_at is not null
)
update orbit.drafts d set chat_id = pick.chat_id
  from pick
 where d.id = pick.id and pick.chat_id is not null and d.chat_id is null;

-- 2. threads without a chat ----------------------------------------------------------------------------------------
with link as (
  select distinct on (t.id) t.id, d.chat_id
    from orbit.threads t
    join orbit.drafts d on d.user_id = t.user_id and d.thread_external_id = t.external_id and d.channel = t.provider
   where t.chat_id is null and d.status = 'sent' and d.chat_id is not null
   order by t.id, d.sent_at desc
)
update orbit.threads t set chat_id = link.chat_id
  from link
 where t.id = link.id and t.chat_id is null;

-- 3. lastOutboundAt / lastInboundAt --------------------------------------------------------------------------------
with x as (
  select c.id, c.stage,
         case when c.data->>'lastInboundAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}'
              then (c.data->>'lastInboundAt')::timestamptz end as had_in,
         case when c.data->>'lastOutboundAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}'
              then (c.data->>'lastOutboundAt')::timestamptz end as had_out,
         (select max(m.sent_at) from orbit.messages m
           where m.user_id = c.user_id and m.direction = 'in' and m.from_person_id = c.person_id
             and not m.is_automated) as in_at,
         greatest(
           (select max(m.sent_at) from orbit.messages m
             where m.user_id = c.user_id and m.direction = 'out' and c.person_id = any(m.to_person_ids)
               and not m.is_automated),
           (select max(d.sent_at) from orbit.drafts d
             where d.user_id = c.user_id and d.person_id = c.person_id and d.status = 'sent')) as out_at,
         least(
           case when c.data->>'firstOutreachAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}'
                then (c.data->>'firstOutreachAt')::timestamptz end,
           case when c.data->>'introducedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}'
                then (c.data->>'introducedAt')::timestamptz end,
           case when c.data->>'lastOutboundAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}'
                then (c.data->>'lastOutboundAt')::timestamptz end,
           (select min(m.sent_at) from orbit.messages m
             where m.user_id = c.user_id and m.direction = 'out' and c.person_id = any(m.to_person_ids)
               and not m.is_automated and m.sent_at >= c.created_at - interval '14 days'),
           (select min(d.sent_at) from orbit.drafts d
             where d.user_id = c.user_id and d.person_id = c.person_id and d.status = 'sent'
               and d.kind <> 'forwardable_blurb' and d.sent_at >= c.created_at - interval '14 days'),
           case when c.stage in ('outreach_sent', 'no_response') then c.stage_entered_at end) as started
    from orbit.chats c
   where c.archived_at is null
),
y as (
  select x.id,
         case when x.in_at > coalesce(x.had_in, '-infinity'::timestamptz)
               and (x.stage not in ('identified', 'warming', 'outreach_sent', 'no_response') or x.in_at >= x.started)
              then x.in_at end as new_in,
         case when x.out_at > coalesce(x.had_out, '-infinity'::timestamptz) then x.out_at end as new_out
    from x
)
update orbit.chats c set data = c.data
       || case when y.new_in is null then '{}'::jsonb
               else jsonb_build_object('lastInboundAt',
                      to_char(y.new_in at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) end
       || case when y.new_out is null then '{}'::jsonb
               else jsonb_build_object('lastOutboundAt',
                      to_char(y.new_out at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) end
  from y
 where c.id = y.id and (y.new_in is not null or y.new_out is not null);
