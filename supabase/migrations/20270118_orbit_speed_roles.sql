-- The speed plan, Roles saves (docs/plan/47-speed.md): two reads that went through the whole table of roles.

-- a board's earlier listings of the same titles, closed ones included (_shared/roles/intake.ts keepListings);
-- jobs_board_idx covers open roles only
create index if not exists jobs_board_title_idx on orbit_private.jobs (board_id, title_key);

-- the list rows that name a board's role by its link (_shared/roles/intake.ts linkRepeatsFromLists)
create index if not exists jobs_board_ref_idx on orbit_private.jobs ((meta->>'boardRef')) where dupe_of is null;
