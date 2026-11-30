-- The automated LinkedIn warm-up starts in one click (POST /warmups/go). The steps that post no words (the profile
-- view, the like) start at once; the comment Orbit drafted waits for the student's OK of the exact words, given later
-- on the plan (POST /warmups/comment), before the comment step is due. A comment step that comes due with no OK is
-- skipped. Additive and re-runnable.
--
-- orbit.warmups_freeze_approved (20261212_orbit_warmup_auto.sql) is the same trigger with one opening: a running
-- warm-up whose comment was never decided (comment and comment_approved_at both null) may take its comment and its
-- approval time once. After that, as before, the approved words, the post and the account never change. The privacy
-- policy's promise holds: nothing is posted without the student's approval of the exact words.

create or replace function orbit.warmups_freeze_approved()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status <> 'preview' then
    if new.post_id is distinct from old.post_id
       or new.linkedin_account is distinct from old.linkedin_account
       or new.user_id is distinct from old.user_id then
      raise exception 'orbit.warmups: the approved comment, its post and its account cannot change after Start';
    end if;
    if (new.comment is distinct from old.comment
        or new.comment_approved_at is distinct from old.comment_approved_at)
       -- the one opening: the student's OK (or Skip) of a comment that was still waiting for it
       and not (old.status = 'running' and new.status = 'running'
                and old.comment is null and old.comment_approved_at is null
                and new.comment_approved_at is not null) then
      raise exception 'orbit.warmups: the approved comment, its post and its account cannot change after Start';
    end if;
    if new.status = 'preview' then
      raise exception 'orbit.warmups: a started warm-up cannot go back to a preview';
    end if;
  end if;
  return new;
end
$$;
revoke all on function orbit.warmups_freeze_approved() from public, anon, authenticated;
grant execute on function orbit.warmups_freeze_approved() to service_role;

comment on table orbit.warmups is
  'Orbit: automated LinkedIn warm-ups. comment is the text the student approved (at Start, or later on the plan before its step was due) and never changes after it.';
