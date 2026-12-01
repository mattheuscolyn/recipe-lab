-- Match the two roles and JWT subject used by Supabase. No production user data.
create role anon;
create role authenticated;
create schema auth;
create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, is_anonymous boolean default false);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
grant usage on schema auth to authenticated, anon;
grant execute on function auth.uid() to authenticated, anon;
create function public.rls_auto_enable() returns void language sql as $$select$$;
create schema storage;
create table storage.buckets(id text primary key, name text not null, public boolean default false, file_size_limit int, allowed_mime_types text[]);
create table storage.objects(bucket_id text references storage.buckets(id), name text not null, primary key(bucket_id,name));
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated;
grant select, insert on storage.objects to anon, authenticated;
-- Simulate an existing Auth user from before the signup restriction.
insert into auth.users(id,email,email_confirmed_at) values ('10000000-0000-4000-8000-000000000099','outsider@example.test',now());
