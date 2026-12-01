-- A private deployment starts with one reserved email. Once verified, authorization follows its Auth UUID.
create table recipe_lab_private.approved_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade
);
create table recipe_lab_private.owner_enrollment (
  singleton boolean primary key default true check (singleton),
  email text not null check (email = lower(btrim(email)) and email <> '')
);
alter table recipe_lab_private.approved_accounts enable row level security;
alter table recipe_lab_private.owner_enrollment enable row level security;
revoke all on recipe_lab_private.approved_accounts, recipe_lab_private.owner_enrollment from public, anon, authenticated;

create function recipe_lab_private.is_approved()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from recipe_lab_private.approved_accounts where user_id = (select auth.uid()));
$$;
revoke all on function recipe_lab_private.is_approved() from public, anon, authenticated;
grant execute on function recipe_lab_private.is_approved() to authenticated;

create function recipe_lab_private.restrict_signup()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(new.is_anonymous, false) or not exists (
    select 1 from recipe_lab_private.owner_enrollment where email = lower(btrim(new.email))
  ) then
    raise exception using errcode = '42501', message = 'Recipe Lab is private.';
  end if;
  return new;
end;
$$;

create function recipe_lab_private.confirm_owner()
returns trigger language plpgsql security definer set search_path = '' as $$
declare reserved_email text;
begin
  if new.email_confirmed_at is null or coalesce(new.is_anonymous, false) then return new; end if;
  if exists (select 1 from recipe_lab_private.approved_accounts) then return new; end if;
  delete from recipe_lab_private.owner_enrollment where email = lower(btrim(new.email)) returning email into reserved_email;
  if reserved_email is not null then
    insert into recipe_lab_private.approved_accounts(user_id) values (new.id) on conflict do nothing;
  end if;
  return new;
end;
$$;

revoke all on function recipe_lab_private.restrict_signup(), recipe_lab_private.confirm_owner() from public, anon, authenticated;
create trigger recipe_lab_restrict_signup before insert on auth.users
for each row execute function recipe_lab_private.restrict_signup();
create trigger recipe_lab_confirm_owner after insert or update of email_confirmed_at on auth.users
for each row execute function recipe_lab_private.confirm_owner();

create function public.recipe_lab_access()
returns boolean language sql stable security invoker set search_path = '' as $$
  select recipe_lab_private.is_approved();
$$;
revoke all on function public.recipe_lab_access() from public, anon, authenticated;
grant execute on function public.recipe_lab_access() to authenticated;

-- Keep existing row scopes and add an independent access requirement to every client-readable table.
do $$
declare relation text;
begin
  foreach relation in array array['households','household_members','recipe_lab_records','recipe_revisions','recipe_ratings'] loop
    execute format('create policy approved_account on public.%I as restrictive for all to authenticated using ((select recipe_lab_private.is_approved())) with check ((select recipe_lab_private.is_approved()))', relation);
  end loop;
end;
$$;

alter function recipe_lab_private.ensure_household() rename to ensure_household_unchecked;
alter function recipe_lab_private.commit(uuid, uuid, jsonb, boolean) rename to commit_unchecked;
revoke all on function recipe_lab_private.ensure_household_unchecked(),
  recipe_lab_private.commit_unchecked(uuid, uuid, jsonb, boolean) from public, anon, authenticated;

create function recipe_lab_private.ensure_household()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not recipe_lab_private.is_approved() then raise insufficient_privilege; end if;
  perform recipe_lab_private.ensure_household_unchecked();
end;
$$;

create function recipe_lab_private.commit(actor uuid, household uuid, changes jsonb, initial_import boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not recipe_lab_private.is_approved() or initial_import or exists (
    select 1 from jsonb_array_elements(changes) as item where item->>'key' = 'recipe-lab.cloud-import.v1'
  ) then raise insufficient_privilege; end if;
  perform recipe_lab_private.commit_unchecked(actor, household, changes, false);
end;
$$;

-- Rebind the public write entry points to the guarded implementations.
create or replace function public.recipe_lab_households()
returns setof public.households language plpgsql security invoker set search_path = '' as $$
begin
  perform recipe_lab_private.ensure_household();
  return query select * from public.households order by is_personal desc, name, id;
end;
$$;

create or replace function public.recipe_lab_commit(actor uuid, household uuid, changes jsonb, initial_import boolean default false)
returns void language sql security invoker set search_path = '' as $$
  select recipe_lab_private.commit(actor, household, changes, initial_import);
$$;
revoke all on function recipe_lab_private.ensure_household(), recipe_lab_private.commit(uuid, uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function recipe_lab_private.ensure_household(), recipe_lab_private.commit(uuid, uuid, jsonb, boolean) to authenticated;

revoke execute on function public.recipe_lab_invite(uuid), public.recipe_lab_join(uuid),
  recipe_lab_private.invite(uuid), recipe_lab_private.join_household(uuid)
  from public, anon, authenticated;
revoke execute on function public.recipe_lab_remove_member(uuid, uuid), recipe_lab_private.remove_member(uuid, uuid)
  from public, anon, authenticated;

create table public.recipe_photos partition of public.recipe_lab_records for values in ('recipe-lab.recipe-photos.v1');
alter table public.recipe_photos enable row level security;
revoke all on public.recipe_photos from public, anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recipe-photos', 'recipe-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp']);

create function recipe_lab_private.photo_access(object_name text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select (select recipe_lab_private.is_approved()) and exists (
    select 1 from public.household_members
    where user_id = (select auth.uid()) and household_id::text = split_part(object_name, '/', 1)
  ) and object_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp)$';
$$;
revoke all on function recipe_lab_private.photo_access(text) from public, anon, authenticated;
grant execute on function recipe_lab_private.photo_access(text) to authenticated;

create policy recipe_photos_guard on storage.objects as restrictive for all to authenticated
  using (bucket_id <> 'recipe-photos' or recipe_lab_private.photo_access(name))
  with check (bucket_id <> 'recipe-photos' or recipe_lab_private.photo_access(name));
create policy recipe_photos_read on storage.objects for select to authenticated
  using (bucket_id = 'recipe-photos' and recipe_lab_private.photo_access(name));
create policy recipe_photos_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'recipe-photos' and recipe_lab_private.photo_access(name));
