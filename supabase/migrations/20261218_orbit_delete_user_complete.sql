-- Launch audit item 11: deleting an account leaves nothing behind that names the student.
--
-- orbit.delete_user (last defined in 20261130_orbit_social_sources.sql) removed every row with a user_id column, the
-- friend tables, the student's Vault secrets, their queued jobs and their own accounts in the shared social graph.
-- It did not reach what is keyed some other way. This version is that function with these added, and nothing taken
-- away:
--
--   1. public.orbit_unipile_links: the sign-in link rows for the Unipile accounts recorded for THIS student
--      (orbit.integration_accounts.external_account_id). No other account's row is read or touched.
--   2. public.orbit_proxy_spend: the chat's spend under `user:<uuid>` (lifetime, each day, each month).
--   3. orbit_private.claude_usage: the chat's usage rows under `user:<uuid>:<day>`.
--   4. Other students' rows that name this student by id inside JSON or text: a friend's card to ask them
--      (orbit.suggestions) is deleted; a friend's audit row and a friend's forwarded draft keep everything but the
--      id, which becomes the words 'deleted-user'.
--   5. The owner's launch switches (orbit_private.source_launch, feature_launch) forget who changed them, when that
--      was this account. The switch itself is unchanged.
--   6. Queued and dead jobs that name the student anywhere in the message, not only as the job's own user.
--
-- Additive: `create or replace` of one function, same signature, same grants. No table or column changes.
create or replace function orbit.delete_user(p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  q text;
  t text;
  uid text := p_user::text;
begin
  -- as before: the student's own Instagram and X accounts leave the shared graph and are kept out of it
  insert into orbit.social_suppressed (platform, account_id, reason)
  select i.provider, i.social_account_id, 'deleted_user'
    from orbit.integration_accounts i
   where i.user_id = p_user and i.provider in ('instagram', 'x') and i.social_account_id is not null
  on conflict do nothing;
  delete from orbit.social_follows f
   using orbit.integration_accounts i
   where i.user_id = p_user and i.provider in ('instagram', 'x') and i.social_account_id is not null
     and f.platform = i.provider and (f.follower_id = i.social_account_id or f.followed_id = i.social_account_id);
  delete from orbit.social_list_reads r
   using orbit.integration_accounts i
   where i.user_id = p_user and i.provider in ('instagram', 'x') and i.social_account_id is not null
     and r.platform = i.provider and r.account_id = i.social_account_id;
  delete from orbit.social_accounts a
   using orbit.integration_accounts i
   where i.user_id = p_user and i.provider in ('instagram', 'x') and i.social_account_id is not null
     and a.platform = i.provider and a.account_id = i.social_account_id;
  update orbit.social_list_reads set read_by = null where read_by = p_user;

  -- 1. the sign-in links of this student's own Unipile accounts, while their account ids are still on record
  if to_regclass('public.orbit_unipile_links') is not null then
    delete from public.orbit_unipile_links l
     using orbit.integration_accounts i
     where i.user_id = p_user and i.external_account_id is not null and l.account_id = i.external_account_id;
  end if;

  delete from vault.secrets s
   where s.id in (select token_secret_id from orbit.integration_accounts where user_id = p_user and token_secret_id is not null)
      or s.name like '%:' || uid;

  -- 6. jobs: the student's own, and any that name them in the payload
  foreach q in array orbit.queue_names() loop
    execute format('delete from pgmq.%I where message->>''userId'' = $1 or message::text like $2', 'q_' || q)
      using uid, '%' || uid || '%';
    execute format('delete from pgmq.%I where message->>''userId'' = $1 or message::text like $2', 'a_' || q)
      using uid, '%' || uid || '%';
  end loop;
  delete from orbit.dead_letters where message->>'userId' = uid or message::text like '%' || uid || '%';

  delete from orbit.friend_intro_asks where asker_user_id = p_user or friend_user_id = p_user;
  delete from orbit.friend_shares where owner_user_id = p_user;
  delete from orbit.friend_share_settings where owner_user_id = p_user;
  delete from orbit.friendships where a = p_user or b = p_user;
  delete from orbit.friend_invites where from_user_id = p_user;

  delete from orbit.users where id = p_user;

  for t in
    select c.table_name from information_schema.columns c
    join information_schema.tables bt
      on bt.table_schema = c.table_schema and bt.table_name = c.table_name and bt.table_type = 'BASE TABLE'
    where c.table_schema = 'orbit' and c.column_name = 'user_id'
  loop
    execute format('delete from orbit.%I where user_id = $1', t) using p_user;
  end loop;

  -- 2 and 3. the chat's spend and usage, kept under `user:<uuid>` and `user:<uuid>:<day or month>`
  if to_regclass('public.orbit_proxy_spend') is not null then
    delete from public.orbit_proxy_spend where subject = 'user:' || uid or subject like 'user:' || uid || ':%';
  end if;
  if to_regclass('orbit_private.claude_usage') is not null then
    delete from orbit_private.claude_usage where subject = 'user:' || uid or subject like 'user:' || uid || ':%';
  end if;

  -- 4. what other students' rows say about this one. Their own rows went above; these are a friend's.
  --    A card to ask this student for an introduction has nobody left to ask.
  if to_regclass('orbit.suggestions') is not null then
    delete from orbit.suggestions
     where payload::text like '%' || uid || '%' or dedupe_key like '%' || uid || '%';
  end if;
  --    A friend's audit rows and forwarded drafts stay theirs, with the id replaced by the words 'deleted-user'.
  update orbit.audit_log
     set target_id = nullif(target_id, uid),
         details = replace(details::text, uid, 'deleted-user')::jsonb
   where target_id = uid or details::text like '%' || uid || '%';
  update orbit.drafts
     set via = replace(via::text, uid, 'deleted-user')::jsonb
   where via is not null and via::text like '%' || uid || '%';

  -- 5. the launch switches forget who changed them
  if to_regclass('orbit_private.source_launch') is not null then
    update orbit_private.source_launch set changed_by = null where changed_by = p_user;
  end if;
  if to_regclass('orbit_private.feature_launch') is not null then
    update orbit_private.feature_launch set changed_by = null where changed_by = p_user;
  end if;
end
$$;
revoke all on function orbit.delete_user(uuid) from public, anon, authenticated;
grant execute on function orbit.delete_user(uuid) to service_role;
