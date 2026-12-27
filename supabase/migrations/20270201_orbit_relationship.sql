-- Drafts written from where the two people stand (docs: packages/core/src/relationship). What was asked for is kept
-- beside what was written, with the state the draft was written from, so a draft that went stale can be told apart and
-- a kind the planner changed is still found by the kind that was asked.
--
--   drafts.asked_kind      the kind the caller asked for, when the planner wrote another one; null when they are the same
--   drafts.brief_version   the newest message of theirs and whether it was answered, when the draft was written
--   drafts.plan            {do, move, stage, basis, addresses, reason, note}: why it says what it says
--   drafts.discard_reason  why the student threw it away, when they said: too_long, too_formal, too_casual,
--                          wrong_context, not_now
--   draft_edits.*          who an edit was to and what kind of message it was, so a lesson stays where it belongs
--
-- Additive: nullable columns, one index, one view for the service role. No policy changes.

alter table orbit.drafts add column if not exists asked_kind text;
alter table orbit.drafts add column if not exists brief_version text;
alter table orbit.drafts add column if not exists plan jsonb;
alter table orbit.drafts add column if not exists discard_reason text
  check (discard_reason is null or discard_reason in ('too_long', 'too_formal', 'too_casual', 'wrong_context', 'not_now'));

alter table orbit.draft_edits add column if not exists person_id uuid;
alter table orbit.draft_edits add column if not exists channel text;
alter table orbit.draft_edits add column if not exists stage text;
alter table orbit.draft_edits add column if not exists move text;
alter table orbit.draft_edits add column if not exists basis text;

-- the newest messages from one person, whatever thread they are in (messages_to_people_gin covers the other way)
create index if not exists messages_pair_time on orbit.messages (user_id, from_person_id, sent_at desc)
  where from_person_id is not null and not is_automated;

-- how well drafts fit, by week: written, sent, sent as written, words changed, thrown away, answered. No text in it.
create or replace view orbit.v_draft_fit with (security_invoker = true) as
  select date_trunc('week', d.created_at)::date as week, d.channel, coalesce(d.asked_kind, d.kind) as asked_kind, d.kind,
         d.plan->>'stage' as stage, d.plan->>'move' as move, d.prompt_version,
         count(*)::int as drafts,
         count(*) filter (where d.status = 'sent')::int as sent,
         count(*) filter (where d.status = 'sent' and e.draft_id is null)::int as sent_as_written,
         percentile_cont(0.5) within group (order by
           e.distance::float / greatest(1, array_length(regexp_split_to_array(btrim(e.before), '\s+'), 1)))
           filter (where e.draft_id is not null) as median_share_changed,
         count(*) filter (where d.status = 'discarded')::int as discarded,
         count(*) filter (where d.status = 'sent' and d.replied_at is not null)::int as answered
    from orbit.drafts d left join orbit.draft_edits e on e.draft_id = d.id
   group by 1, 2, 3, 4, 5, 6, 7;
revoke all on orbit.v_draft_fit from public, anon, authenticated;
grant select on orbit.v_draft_fit to service_role;

-- columns added to a pulled table: the "only when something changed" triggers read them too
select orbit.rebuild_change_triggers();
