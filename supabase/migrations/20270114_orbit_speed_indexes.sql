-- The speed plan, server indexes. Every list below was read from the live database's own statistics: people were scanned
-- end to end 147,000 times and calendar events 79,000 times, because "is this person on that message" had no index.
--
--   GIN over the person arrays   a message's recipients, a thread's and a meeting's people, a note's people. They serve
--                                `col @> array[person]` (never `person = any(col)`, which no index can answer).
--   partial and expression ones  the lookups the send limits, replies, the audit trail and the spend caps make on every
--                                press.
--   foreign keys                 the ones without an index of their own, so deleting a person or an account does not scan
--                                the table on the other side.
-- Plain `create index`: the tables are small (the largest has 21,000 rows) and each builds in well under a second.
-- Additive, except ties_a_idx, which is the first two columns of the table's own unique index.

create index if not exists messages_to_people_gin on orbit.messages using gin (to_person_ids);
create index if not exists messages_cc_people_gin on orbit.messages using gin (cc_person_ids);
create index if not exists threads_people_gin on orbit.threads using gin (participant_person_ids);
create index if not exists calendar_events_people_gin on orbit.calendar_events using gin (attendee_person_ids);
create index if not exists notes_people_gin on orbit.notes using gin (person_ids);

create index if not exists messages_user_external_idx on orbit.messages (user_id, external_id);
create index if not exists messages_linkedin_in_idx on orbit.messages (user_id, sent_at desc)
  where provider = 'linkedin' and direction = 'in';
create index if not exists drafts_sent_idx on orbit.drafts (user_id, channel, sent_at) where status = 'sent';
create index if not exists drafts_reply_to_idx on orbit.drafts (user_id, (ask->>'replyToMessageId'))
  where ask ? 'replyToMessageId';
create index if not exists audit_log_target_idx on orbit.audit_log (user_id, target_table, target_id, created_at desc);
create index if not exists usage_ledger_provider_idx on orbit.usage_ledger (provider, created_at)
  include (operation, units, cost_usd);

create index if not exists people_slug_lower_idx on orbit.people (user_id, lower(linkedin_slug))
  where linkedin_slug is not null;
create index if not exists people_email_lower_idx on orbit.people (user_id, lower(primary_email))
  where primary_email is not null;
create index if not exists people_display_lower_idx on orbit.people (user_id, lower(btrim(display_name)));

-- a friend's people searched by a part of their name
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_trgm') then
    create extension if not exists pg_trgm with schema extensions;
    execute 'create index if not exists friend_shares_name_trgm_idx on orbit.friend_shares '
      'using gin (lower(display_name) extensions.gin_trgm_ops)';
  end if;
end
$$;

-- the foreign keys no index led with
create index if not exists comment_posts_chat_fk_idx on orbit.comment_posts (chat_id) where chat_id is not null;
create index if not exists comment_posts_person_fk_idx on orbit.comment_posts (person_id) where person_id is not null;
create index if not exists group_bounty_offers_user_fk_idx on orbit.group_bounty_offers (user_id);
create index if not exists group_post_reports_user_fk_idx on orbit.group_post_reports (user_id);
create index if not exists group_post_votes_user_fk_idx on orbit.group_post_votes (user_id);
create index if not exists linkedin_connects_person_fk_idx on orbit.linkedin_connects (person_id);
create index if not exists profile_reads_person_fk_idx on orbit.profile_reads (person_id);
create index if not exists profile_requests_person_fk_idx on orbit.profile_requests (person_id);
create index if not exists reputation_events_from_user_fk_idx on orbit.reputation_events (from_user_id);
create index if not exists search_labels_person_fk_idx on orbit.search_labels (person_id);
create index if not exists social_list_reads_owner_fk_idx on orbit.social_list_reads (owner_user_id);
create index if not exists social_list_reads_read_by_fk_idx on orbit.social_list_reads (read_by);
create index if not exists social_lookups_target_fk_idx on orbit.social_lookups (target_person_id);
create index if not exists social_match_asks_person_fk_idx on orbit.social_match_asks (person_id);
create index if not exists social_not_same_person_fk_idx on orbit.social_not_same (person_id);
create index if not exists job_board_lookups_board_fk_idx on orbit_private.job_board_lookups (board_id);
create index if not exists role_company_fetches_board_fk_idx on orbit_private.role_company_fetches (board_id);

-- (user_id, a_person_id) is the start of the unique (user_id, a_person_id, b_person_id, kind)
drop index if exists orbit.ties_a_idx;
