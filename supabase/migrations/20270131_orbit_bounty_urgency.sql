-- How urgent a bounty is, 1 (no rush) to 5 (urgent), set by the one asking. Until now the five steps on the card were
-- worked out from the price, one for every $10: bounties still open keep the level they show, once, so running this
-- again never undoes a level somebody set. It replaces the day a bounty was needed by; needed_by stays and is no
-- longer read.
do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'orbit' and table_name = 'group_bounties' and column_name = 'urgency') then
    alter table orbit.group_bounties add column urgency smallint not null default 3
      constraint group_bounties_urgency_check check (urgency between 1 and 5);
    update orbit.group_bounties set urgency = least(5, greatest(1, ceil(reward / 10.0)))
     where status in ('open', 'claimed');
  end if;
end $$;
