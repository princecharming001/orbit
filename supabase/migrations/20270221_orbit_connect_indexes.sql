-- Indexes for the references among the connected-apps tables (20270210): without one, taking away an app or an account
-- reads the whole call log once for each app. Additive only.

create index if not exists connect_calls_app_idx on orbit_private.connect_calls (app_id);
create index if not exists connect_sends_app_idx on orbit_private.connect_sends (app_id);
create index if not exists connect_requests_user_idx on orbit_private.connect_requests (user_id);
