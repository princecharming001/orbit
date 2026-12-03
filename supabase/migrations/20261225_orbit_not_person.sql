-- What is not a person, set aside. An organisation, an event, a team or a system that came in as mail (a debate
-- tournament's notification address kept as two "people") is hidden like anyone hidden by hand
-- (orbit.people.hidden_at), with the reason kept so the app can say why and so something the student brings back is
-- never set aside again (functions/_shared/ingest/notPeople.ts, run by the nightly score.user).
--
--   hidden_reason  'marketer':   they only ever pitched the student (ingest/marketers.ts)
--                  'not_person': an organisation, an event, a team or a system (ingest/notPeople.ts)
--                  'kept':       the student brought them back; neither sweep touches them again
--                  null:         not hidden, or hidden by the student's own hand
-- Additive: one more value the column may hold. No row changes here; the worker's sweep does that, and nothing is
-- deleted.

alter table orbit.people drop constraint if exists people_hidden_reason_check;
alter table orbit.people add constraint people_hidden_reason_check
  check (hidden_reason is null or hidden_reason in ('marketer', 'kept', 'not_person'));
comment on column orbit.people.hidden_reason is
  'why Orbit hid this person (marketer, not_person), or that the student brought them back (kept); null when hidden by hand';
