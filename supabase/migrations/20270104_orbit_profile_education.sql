-- Search by major ("math majors at Berkeley"): the schools on a LinkedIn profile, with degree and field of study, are
-- kept beside its About and jobs. Older reads have none until they are read again.
alter table orbit.profile_reads add column if not exists education jsonb not null default '[]'::jsonb;
alter table orbit_private.profile_pages add column if not exists education jsonb not null default '[]'::jsonb;
