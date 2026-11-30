-- Launch audit (P2, RLS completeness): orbit_private.claude_usage (20261113_orbit_claude_usage.sql) had its grants
-- revoked from public, anon and authenticated but row level security was never switched on, the one table of
-- Orbit's without it. This turns it on. No policy is added: with none, only the service role (which bypasses row
-- level security) and the security definer functions that already write and purge it can reach the rows, exactly
-- as before. Nothing else changes. Additive only.
alter table orbit_private.claude_usage enable row level security;
revoke all on orbit_private.claude_usage from public, anon, authenticated;
