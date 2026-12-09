-- Two LinkedIn imports of the same person at once could each add their current job, so the job showed twice.
-- Keep the oldest copy of each current role (the import now adds one only when none is there).
delete from orbit.affiliations a
 using orbit.affiliations b
 where a.kind = 'employment' and b.kind = 'employment'
   and a.is_current and b.is_current
   and a.person_id = b.person_id
   and a.org_id is not distinct from b.org_id
   and a.source = b.source
   and a.org_id is not null
   and (a.created_at, a.id) > (b.created_at, b.id);

