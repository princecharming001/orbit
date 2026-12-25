-- A bounty's reward is play money now: $1 to $50, set by the one asking to say how much it matters. Nothing is held,
-- paid or taken from anyone's ELO. ELO staked on a bounty that still stands goes back, once (reputation_events_once),
-- and its value is brought inside the new range. Closed bounties keep the number they closed with.
alter table orbit.group_bounties drop constraint if exists group_bounties_reward_check;
alter table orbit.group_bounties add constraint group_bounties_reward_check check (reward between 1 and 100);

insert into orbit.reputation_events (user_id, group_slug, delta, kind, ref)
select b.user_id, b.group_slug, -e.delta, 'bounty_refund', b.id
  from orbit.group_bounties b
  join orbit.reputation_events e on e.kind = 'bounty_stake' and e.ref = b.id and e.user_id = b.user_id
 where b.status in ('open', 'claimed')
on conflict do nothing;

update orbit.group_bounties set reward = 50 where status in ('open', 'claimed') and reward > 50;
