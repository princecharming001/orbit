-- A few words under a bounty, in the words of the one asking: who they are and why they want the intro. Optional, and
-- theirs to add or change while the bounty is open. Additive: bounties already up simply have none.
alter table orbit.group_bounties add column if not exists bio text;
alter table orbit.group_bounties drop constraint if exists group_bounties_bio_check;
alter table orbit.group_bounties add constraint group_bounties_bio_check check (char_length(bio) between 1 and 300);
