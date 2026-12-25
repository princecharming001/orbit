-- Two timers queued a job whether or not there was anything for it to do. Each job is a queue message, a run row
-- (orbit.job_runs) and a wake-up of the worker function, which then looks, finds nothing and waits a moment before
-- it stops. Measured live over the week to 2026-12-25 (orbit.job_runs, 4 students):
--
--   comments.tick   every 15 minutes: 672 runs, 40 of them queued a look, 602 woke the scoring worker for nothing
--                   else (no other job on its lane within 20 seconds)
--   outcomes.roll   every hour: 168 runs, all of them alone on their lane, for an update that has marked 14 sent
--                   messages silent since Orbit began
--
-- Now each timer asks first, in the cron's own statement, the same question its job asks, and queues the job only when
-- the answer is yes. Nothing is later than before: the question is the job's own, asked at the same minute.
--
--   orbit.enqueue_comments_tick   queues when a student's look is due (Comments on, not paused, never looked or last
--                                 looked over 4 hours ago: LOOK_EVERY_MS in _shared/comments/tick.ts) or an auto
--                                 draft's time has come. The draft test leaves out the attempts cap of the job
--                                 (COMMENT_CAPS.maxAttempts), so it can only say yes more often than the job, never less.
--   orbit.enqueue_outcomes        queues when a sent message has waited 7 days with no reply and no outcome
--                                 (QUIET_DAYS in packages/core/src/pipeline/cadence.ts; rollOutcomes in
--                                 orbit-worker/handlers/funnel.ts). T/idle-ticks.test.ts holds the two to the same
--                                 numbers.
--
-- Same names, arguments and return types, so the cron jobs (orbit-comments, orbit-outcomes) call them as before.
-- No table, row or schedule changes. Safe to run twice.

create or replace function orbit.enqueue_comments_tick()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- nobody's look is due and no draft's time has come: no job, no run row, no worker woken
  if not exists (
       select 1 from orbit.comment_settings s
         join orbit.users u on u.id = s.user_id and u.deleted_at is null
        where not s.paused
          and (s.last_sourced_at is null or s.last_sourced_at < now() - interval '4 hours'))
     and not exists (
       select 1 from orbit.comment_posts p
         join orbit.comment_settings s on s.user_id = p.user_id and s.mode = 'auto' and not s.paused
        where p.status = 'ready' and p.draft is not null and p.due_at is not null and p.due_at <= now())
  then
    return null;
  end if;
  return orbit.enqueue('orbit_score', jsonb_build_object(
    'kind', 'comments.tick', 'payload', '{}'::jsonb,
    'dedupeKey', 'comments.tick:' || to_char(date_trunc('minute', now() at time zone 'utc'), 'YYYY-MM-DD"T"HH24:MI')));
end
$$;

create or replace function orbit.enqueue_outcomes()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  hour text := to_char(now() at time zone 'utc', 'YYYY-MM-DD-HH24');
begin
  -- no sent message has gone quiet: nothing to mark
  if not exists (
       select 1 from orbit.drafts d
        where d.status = 'sent' and d.outcome is null and d.replied_at is null
          and d.sent_at <= now() - interval '7 days'
          and d.kind <> 'forwardable_blurb')
  then
    return 0;
  end if;
  if orbit.enqueue('orbit_cadence', jsonb_build_object(
    'kind', 'outcomes.roll', 'payload', '{}'::jsonb, 'dedupeKey', 'outcomes.roll:' || hour)) is not null then
    return 1;
  end if;
  return 0;
end
$$;

revoke all on function orbit.enqueue_comments_tick(), orbit.enqueue_outcomes() from public, anon, authenticated;
