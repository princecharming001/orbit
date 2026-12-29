-- The pictures drawn for each email (supabase/functions/_shared/email/pictures.ts): one GIF per email, public so a mail
-- app can show it, under a random name. Only the service role writes here. Additive only: one bucket.
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('email-pictures', 'email-pictures', true, 2500000, array['image/gif'])
    on conflict (id) do nothing;
  end if;
end
$$;
