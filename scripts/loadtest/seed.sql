-- One made-up student, :u of 500: 1,000 people for most, 5,000 for one in twelve, with the ties, scores, messages and
-- schools a real account has. Run with triggers off (seed.sh), so the marks they would keep are written here.
set session_replication_role = replica;
begin;
create temp table me on commit drop as
  select md5('student-' || :u)::uuid as id, case when :u % 12 = 0 then 5000 else 1000 end as n;
insert into orbit.users (id, google_sub, email, full_name, first_name, school, timezone, onboarding, last_seen_at)
  select id, 'load-' || :u, 'student' || :u || '@example.com', 'Student ' || :u, 'Student', 'Example University',
         'America/New_York', '{"completed_at":"2026-12-01T00:00:00Z"}', now() from me;
insert into orbit.memberships (user_id, status) select id, 'grandfathered' from me;
insert into orbit.sessions (id, user_id, refresh_hash, expires_at)
  select md5('session-' || :u)::uuid, id, md5('refresh-' || :u), now() + interval '30 days' from me;
insert into orbit.integration_accounts (user_id, provider, external_account_id, email, status, last_synced_at, is_primary, sync_state)
  select id, 'google', 'g' || :u, 'student' || :u || '@example.com', 'active', now(), true,
         '{"gmail":{"backfill":{"phase":"complete","done":1000,"total":1000}}}' from me;
insert into orbit.organizations (id, user_id, name, name_norm, domains)
  select md5(:u || '-org-' || o)::uuid, me.id, 'Company ' || o, 'company ' || o, array['company' || o || '.test']
    from me, generate_series(1, me.n / 4) o;
create temp table p on commit drop as
  select md5(:u || '-person-' || i)::uuid as pid, i, md5(:u || '-org-' || (1 + i % (me.n / 4)))::uuid as oid, me.id as uid
    from me, generate_series(1, me.n) i;
insert into orbit.people (id, user_id, display_name, first_name, last_name, name_norm, primary_email, headline, title, org_id,
                          org_raw, location, linkedin_url, linkedin_slug, linkedin_member_id, sources, last_interaction_at,
                          strength, created_at, updated_at)
  select pid, uid, 'Person ' || i, 'Person', i::text, 'person ' || i, 'p' || i || '@company' || (1 + i % 200) || '.test',
         'Works on things that take a line or two to say, at a company with a name',
         case i % 4 when 0 then 'Software Engineer' when 1 then 'Product Manager' when 2 then 'Analyst' else 'Recruiter' end,
         oid, 'Company ' || (1 + i % 200), 'New York', 'https://www.linkedin.com/in/person-' || i, 'person-' || i, 'M' || i,
         array['linkedin', 'gmail'], now() - (i % 700) * interval '1 day', (i % 100) / 100.0,
         now() - interval '40 days', now() - interval '20 days' + i * interval '1 second'
    from p;
insert into orbit.person_identities (user_id, person_id, kind, value_norm, source)
  select uid, pid, 'email', 'p' || i || '@company' || (1 + i % 200) || '.test', 'gmail' from p
  union all select uid, pid, 'linkedin_slug', 'person-' || i, 'linkedin' from p;
insert into orbit.affiliations (user_id, person_id, org_id, org_raw, kind, title, is_current, source)
  select uid, pid, oid, 'Company', 'employment', 'Analyst', true, 'linkedin' from p where i % 2 = 0;
insert into orbit.tie_scores (user_id, person_id, score, share_score, band, features, contributions, explanation, model_version, updated_at)
  select uid, pid, i % 100, i % 100, 'light', '{"reciprocity":0.5,"recency":0.2,"volume":0.4}',
         '{"reciprocity":12,"recency":4,"volume":8}', array['You have written a few times'], 'tie-v1',
         now() - interval '15 days' + i * interval '1 second' from p;
insert into orbit.ties (user_id, a_person_id, b_person_id, kind, weight, confidence, evidence, updated_at)
  select a.uid, least(a.pid, b.pid), greatest(a.pid, b.pid), k.kind, 0.4, 0.6, '{"org":"Company"}',
         now() - interval '10 days' + a.i * interval '1 second'
    from p a cross join (values (1, 'co_tenure'), (2, 'same_current_company'), (3, 'email_cc'), (7, 'linkedin_mutual')) k(step, kind)
    join p b on b.i = a.i + k.step;
insert into orbit.threads (id, user_id, provider, external_id, subject, participant_person_ids, participant_count, first_at,
                           last_at, message_count, last_direction)
  select md5(:u || '-thread-' || i)::uuid, uid, case i % 2 when 0 then 'gmail' else 'linkedin' end, 't' || i, 'Hello', array[pid],
         2, now() - (i % 700 + 1) * interval '1 day', now() - (i % 700) * interval '1 day', 5, case i % 3 when 0 then 'in' else 'out' end
    from p where i % 3 = 0;
insert into orbit.messages (user_id, thread_id, provider, external_id, direction, from_person_id, to_person_ids, sent_at, subject,
                            snippet, body_text)
  select uid, md5(:u || '-thread-' || i)::uuid, case i % 2 when 0 then 'gmail' else 'linkedin' end, 'm' || i || '-' || m,
         case (i + m) % 2 when 0 then 'in' else 'out' end, case (i + m) % 2 when 0 then pid end,
         case (i + m) % 2 when 0 then '{}'::uuid[] else array[pid] end, now() - (i % 700) * interval '1 day' - m * interval '1 hour',
         'Hello', 'A line from the message', repeat('A made-up sentence of ordinary length. ', 12)
    from p, generate_series(1, 4) m where i % 3 = 0;
insert into orbit.goals (id, user_id, kind, title) select md5('goal-' || :u)::uuid, id, 'recruiting', 'Find a summer role' from me;
insert into orbit.recommendations (user_id, person_id, candidate, source, rank, batch_id)
  select uid, pid, '{}', 'network', i, md5(:u || '-batch')::uuid from p where i <= 100;
insert into orbit.user_marks (user_id) select id from me on conflict do nothing;
-- an import writes a few hundred rows a transaction, so few share a moment; one transaction here would give all of them one
update orbit.person_identities t set created_at = now() - interval '18 days' + random() * interval '7 days' from me where t.user_id = me.id;
update orbit.organizations t set updated_at = now() - interval '18 days' + random() * interval '7 days' from me where t.user_id = me.id;
update orbit.affiliations t set updated_at = now() - interval '18 days' + random() * interval '7 days' from me where t.user_id = me.id;
update orbit.threads t set updated_at = now() - interval '18 days' + random() * interval '7 days' from me where t.user_id = me.id;
update orbit.messages t set updated_at = now() - interval '18 days' + random() * interval '7 days' from me where t.user_id = me.id;
commit;
