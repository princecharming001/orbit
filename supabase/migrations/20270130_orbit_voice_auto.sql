-- The voice is learned on its own. Until now the server learned a student's writing style only when they pressed
-- "Learn again" in Settings, so most students were drafted for in a preset tone. `voice.card` (orbit-worker) now learns
-- from a sample of what they sent, the newest 60 emails and the newest 60 LinkedIn messages, and this function queues
-- it for the students who have something to learn from:
--   * never looked at, with at least three messages they wrote, or
--   * new messages they wrote have arrived since the last look, and either no card was learned yet or the last look
--     is more than a week old.
-- Nobody else gets a job, so a night with nothing new queues nothing. `voice_checked_at` (users.settings) is the last
-- look, learned or not; _shared/voice/voice.ts writes it.
create or replace function orbit.enqueue_voice_cards()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  n int := 0;
  day text := to_char(now() at time zone 'utc', 'YYYY-MM-DD');
begin
  for r in
    select u.id
      from orbit.users u
     where u.deleted_at is null
       and (select count(*) from (
              select 1 from orbit.messages m
               where m.user_id = u.id and m.direction = 'out' and m.body_text is not null and not m.is_automated
               limit 3) three) = 3
       and (
         u.settings->>'voice_checked_at' is null
         or (
           exists (select 1 from orbit.messages m
                    where m.user_id = u.id and m.direction = 'out' and m.body_text is not null
                      and not m.is_automated
                      and m.created_at > (u.settings->>'voice_checked_at')::timestamptz)
           and (
             coalesce((u.settings->'style_card'->>'builtFromCount')::int, 0) < 3
             or (u.settings->>'voice_checked_at')::timestamptz < now() - interval '7 days'
           )
         )
       )
  loop
    if orbit.enqueue('orbit_cadence', jsonb_build_object(
      'kind', 'voice.card', 'userId', r.id, 'payload', jsonb_build_object('reason', 'auto'),
      'dedupeKey', 'voice.card:' || r.id || ':' || day)) is not null then
      n := n + 1;
    end if;
  end loop;
  return n;
end
$$;
revoke all on function orbit.enqueue_voice_cards() from public, anon, authenticated;
grant execute on function orbit.enqueue_voice_cards() to service_role;

-- once a night, with the other voice job (03:49 in California)
select cron.schedule('orbit-voice-card', '49 11 * * *', $$select orbit.enqueue_voice_cards()$$);
