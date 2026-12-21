-- A group open to anyone on Orbit (packages/core text/schoolGroups.ts: hustlers). Joining it rests on no school
-- address and no LinkedIn education: the member row says so with verified_by = 'open'.
--
-- Additive: the one check on verified_by is widened to take 'open'. No row is changed.

alter table orbit.group_members drop constraint if exists group_members_verified_by_check;
alter table orbit.group_members add constraint group_members_verified_by_check
  check (verified_by in ('email', 'linkedin', 'open'));
