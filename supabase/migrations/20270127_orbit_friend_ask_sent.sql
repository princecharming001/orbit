-- An intro ask also goes to the friend as the asker's own LinkedIn message, when the two are connected there: the
-- ask used to wait in Orbit alone, where the friend saw it only if they opened the app, while the asker's list said
-- "asked". These say where it went and when; both empty means it waits in Orbit and nothing left it.
-- Additive: two nullable columns, no rewrite.
alter table orbit.friend_intro_asks add column if not exists sent_channel text;
alter table orbit.friend_intro_asks add column if not exists sent_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'friend_intro_asks_sent_channel') then
    alter table orbit.friend_intro_asks add constraint friend_intro_asks_sent_channel
      check (sent_channel is null or sent_channel = 'linkedin');
  end if;
end $$;
