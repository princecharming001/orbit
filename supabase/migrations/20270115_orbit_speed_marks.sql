-- The speed plan, change tracking. Three things made every import and every nightly score run slow for everyone:
--
--   1. Each updated row was turned into JSON four times (twice for updated_at, twice for the change mark), a message's
--      384-number embedding and full text included, to see whether anything had changed.
--   2. The nightly score run stamps scored_at on every person, which counted as a change: every browser pulled again and
--      every status recounted, for nothing the student can see.
--   3. The mark said "something changed" but not what, so a pull asked 31 tables to find the one that had.
--
-- Now the columns are compared by name, the embedding and the bookkeeping columns are left out, and the mark also
-- keeps when each table last changed (user_marks.tables), so a pull asks only those. And when the mark moves, a tiny
-- "look now" goes out on the student's own live channel (Supabase Realtime), so a reply shows in a second or two rather
-- than at the next poll. The channel's name is a random id only the student's signed-in browser is told, and the message
-- carries nothing: what changed is still read through orbit-api with the student's session.

alter table orbit.user_marks add column if not exists tables jsonb not null default '{}'::jsonb;
-- a table missing from `tables` has not changed since this moment
alter table orbit.user_marks add column if not exists tables_since timestamptz not null default clock_timestamp();
alter table orbit.user_marks add column if not exists live_topic uuid not null default gen_random_uuid();
alter table orbit.user_marks add column if not exists live_sent_at timestamptz;

-- ---- the mark writer ------------------------------------------------------------------------------------------------

drop function if exists orbit.move_user_marks(uuid, text);

-- Moves the named marks ('c' changed, 'l' linkedin, 'a' autopilot) for one user, and notes which table it was for; each
-- once per transaction. A user that is gone (an account deleted in this same transaction) is skipped.
create or replace function orbit.move_user_marks(p_user uuid, p_kinds text, p_table text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  done text := coalesce(current_setting('orbit.marks_moved', true), '');
  want text := '';
  tbl text;
  k text;
  topic uuid;
begin
  if p_user is null or coalesce(p_kinds, '') = '' then
    return;
  end if;
  foreach k in array string_to_array(p_kinds, ',') loop
    if position('|' || p_user::text || ':' || k || '|' in done) = 0 then
      want := want || k;
      done := done || '|' || p_user::text || ':' || k || '|';
    end if;
  end loop;
  if p_table is not null and position('|' || p_user::text || ':t.' || p_table || '|' in done) = 0 then
    tbl := p_table;
    done := done || '|' || p_user::text || ':t.' || p_table || '|';
  end if;
  if want = '' and tbl is null then
    return;
  end if;
  perform set_config('orbit.marks_moved', done, true);
  insert into orbit.user_marks as m (user_id, changed_at, linkedin_at, autopilot_at, tables)
  select p_user, clock_timestamp(), clock_timestamp(), clock_timestamp(),
         case when tbl is null then '{}'::jsonb else jsonb_build_object(tbl, clock_timestamp()) end
   where exists (select 1 from orbit.users u where u.id = p_user)
  on conflict (user_id) do update set
    changed_at = case when position('c' in want) > 0
                      then greatest(clock_timestamp(), m.changed_at + interval '1 microsecond')
                      else m.changed_at end,
    linkedin_at = case when position('l' in want) > 0
                       then greatest(clock_timestamp(), m.linkedin_at + interval '1 microsecond')
                       else m.linkedin_at end,
    autopilot_at = case when position('a' in want) > 0
                        then greatest(clock_timestamp(), m.autopilot_at + interval '1 microsecond')
                        else m.autopilot_at end,
    tables = case when tbl is null then m.tables else m.tables || jsonb_build_object(tbl, clock_timestamp()) end;

  -- the live nudge: at most one a second per student (an import commits many times), never a reason for a write to fail
  if position('c' in want) > 0 and to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    begin
      update orbit.user_marks m set live_sent_at = clock_timestamp()
       where m.user_id = p_user and (m.live_sent_at is null or m.live_sent_at < clock_timestamp() - interval '1 second')
      returning m.live_topic into topic;
      if topic is not null then
        execute 'select realtime.send($1, $2, $3, false)' using '{}'::jsonb, 'changed'::text, 'orbit:' || topic::text;
      end if;
    exception when others then
      null;
    end;
  end if;
end
$$;

create or replace function orbit.mark_user_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  uid uuid;
  kinds text := 'c';
  tbl text := tg_table_name;
begin
  if tg_op = 'DELETE' then
    r := old;
  else
    r := new;
  end if;
  if tg_table_name = 'users' then
    uid := r.id;
    kinds := 'a';
    tbl := null;
  elsif tg_table_name = 'audit_log' then
    uid := r.user_id;
    kinds := 'a';
    tbl := null;
  else
    uid := r.user_id;
    if tg_table_name = 'integration_accounts' then
      if r.provider = 'linkedin' then
        kinds := 'c,l';
      end if;
    elsif tg_table_name = 'person_identities' then
      if r.source = 'linkedin_relation' then
        kinds := 'c,l';
      end if;
    elsif tg_table_name in ('drafts', 'suggestions', 'goals') then
      kinds := 'c,a';
    elsif tg_table_name = 'messages' then
      if r.direction = 'in' then
        kinds := 'c,a';
      end if;
    end if;
  end if;
  perform orbit.move_user_marks(uid, kinds, tbl);
  return null;
end
$$;

revoke all on function orbit.move_user_marks(uuid, text, text), orbit.mark_user_change() from public, anon, authenticated;
grant execute on function orbit.move_user_marks(uuid, text, text), orbit.mark_user_change() to service_role;

-- ---- the triggers, by column name ---------------------------------------------------------------------------------

-- updated_at for a row that really changed (the trigger's own condition says so)
create or replace function orbit.touch_updated_at_now()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

-- a write that set updated_at itself and changed nothing else keeps the old one, as orbit.touch_updated_at() does
create or replace function orbit.keep_updated_at()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.updated_at := old.updated_at;
  return new;
end
$$;
revoke all on function orbit.touch_updated_at_now(), orbit.keep_updated_at() from public, anon, authenticated;
grant execute on function orbit.touch_updated_at_now(), orbit.keep_updated_at() to service_role;

-- Builds both kinds of trigger from each table's columns as they are now. A trigger's condition is a fixed list, so a
-- migration that adds a column to a pulled table ends with `select orbit.rebuild_change_triggers();`
-- (supabase/tests/sql/user-marks.test.ts fails when one is missing).
create or replace function orbit.rebuild_change_triggers()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  differs text;
  n int := 0;
begin
  for r in
    select c.relname as t,
           '(' || string_agg('old.' || quote_ident(a.attname), ', ' order by a.attnum) || ')' as olds,
           '(' || string_agg('new.' || quote_ident(a.attname), ', ' order by a.attnum) || ')' as news,
           exists (select 1 from pg_catalog.pg_trigger g
                    where g.tgrelid = c.oid and g.tgname = 'touch_updated_at') as touched
      from pg_catalog.pg_class c
      join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
     where c.relnamespace = 'orbit'::regnamespace
       and exists (select 1 from pg_catalog.pg_trigger g where g.tgrelid = c.oid and g.tgname = 'user_marks_upd')
       -- bookkeeping, and the embedding: none of them is anything the browser shows
       and a.attname not in ('updated_at', 'scored_at', 'roles_from_headline_at', 'embedding')
     group by c.oid, c.relname
  loop
    differs := r.olds || ' is distinct from ' || r.news;
    execute format('drop trigger user_marks_upd on orbit.%I', r.t);
    execute format(
      'create constraint trigger user_marks_upd after update on orbit.%I deferrable initially deferred for each row '
      'when (%s%s) execute function orbit.mark_user_change()',
      r.t,
      -- a warm-up still in preview is never pulled (20261212_orbit_warmup_auto.sql)
      case when r.t = 'warmups' then 'new.status <> ''preview'' and ' else '' end,
      differs
    );
    if r.touched then
      execute format('drop trigger touch_updated_at on orbit.%I', r.t);
      execute format('drop trigger if exists touch_updated_at_keep on orbit.%I', r.t);
      execute format(
        'create trigger touch_updated_at before update on orbit.%I for each row when (%s) '
        'execute function orbit.touch_updated_at_now()', r.t, differs);
      execute format(
        'create trigger touch_updated_at_keep before update on orbit.%I for each row '
        'when (new.updated_at is distinct from old.updated_at and not (%s)) '
        'execute function orbit.keep_updated_at()', r.t, differs);
    end if;
    n := n + 1;
  end loop;
  return n;
end
$$;
revoke all on function orbit.rebuild_change_triggers() from public, anon, authenticated;
grant execute on function orbit.rebuild_change_triggers() to service_role;

select orbit.rebuild_change_triggers();
