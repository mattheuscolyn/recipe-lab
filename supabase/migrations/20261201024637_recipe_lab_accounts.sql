create schema recipe_lab_private;
revoke all on schema recipe_lab_private from public, anon, authenticated;
grant usage on schema recipe_lab_private to authenticated;

create table public.households (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  is_personal boolean not null default false
);
create unique index household_personal_owner on public.households(owner_id) where is_personal;

create table public.household_members (
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (household_id, user_id)
);
create index household_members_user on public.household_members(user_id, household_id);

alter table public.households enable row level security;
alter table public.household_members enable row level security;
revoke all on public.households, public.household_members from public, anon, authenticated;
grant select on public.households, public.household_members to authenticated;
create policy read_own_memberships on public.household_members for select to authenticated using (user_id = (select auth.uid()));
create policy read_member_household on public.households for select to authenticated using (
  id in (select household_id from public.household_members where user_id = (select auth.uid()))
);

create table recipe_lab_private.household_invites (
  token uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  expires_at timestamptz not null default (now() + interval '1 day'),
  used_at timestamptz
);
alter table recipe_lab_private.household_invites enable row level security;

create function recipe_lab_private.ensure_household()
returns void language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
declare home uuid;
begin
  if actor is null then raise insufficient_privilege; end if;
  insert into public.households(owner_id, name, is_personal)
  values (actor, 'My kitchen', true)
  on conflict (owner_id) where is_personal do nothing;
  select id into home from public.households where owner_id = actor and is_personal;
  insert into public.household_members(household_id, user_id)
  values (home, actor) on conflict do nothing;
end;
$$;

create function recipe_lab_private.invite(household uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare invitation uuid;
begin
  if auth.uid() is null or not exists (
    select 1 from public.households where id = household and owner_id = auth.uid()
  ) then raise insufficient_privilege; end if;
  insert into recipe_lab_private.household_invites(household_id)
  values (household) returning token into invitation;
  return invitation;
end;
$$;

create function recipe_lab_private.join_household(invitation uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
declare home uuid;
begin
  if actor is null then raise insufficient_privilege; end if;
  update recipe_lab_private.household_invites set used_at = now()
  where token = invitation and used_at is null and expires_at > now()
  returning household_id into home;
  if home is null then raise exception 'This invitation is invalid, expired, or already used.'; end if;
  insert into public.household_members(household_id, user_id) values (home, actor) on conflict do nothing;
  return home;
end;
$$;

create function recipe_lab_private.remove_member(household uuid, member uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.households where id = household and owner_id = auth.uid() and owner_id <> member
  ) then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(hashtextextended(household::text, 0));
  delete from public.household_members where household_id = household and user_id = member;
end;
$$;

create function public.recipe_lab_households()
returns setof public.households language plpgsql security invoker set search_path = '' as $$
begin
  perform recipe_lab_private.ensure_household();
  return query select * from public.households order by is_personal desc, name, id;
end;
$$;
create function public.recipe_lab_invite(household uuid)
returns uuid language sql security invoker set search_path = '' as $$
  select recipe_lab_private.invite(household);
$$;
create function public.recipe_lab_join(invitation uuid)
returns uuid language sql security invoker set search_path = '' as $$
  select recipe_lab_private.join_household(invitation);
$$;
create function public.recipe_lab_remove_member(household uuid, member uuid)
returns void language sql security invoker set search_path = '' as $$
  select recipe_lab_private.remove_member(household, member);
$$;

-- Preserve the existing domain contracts. The partitions separate transactional document groups
-- while allowing a single atomic compare-and-swap across pantry, history and saved planning data.
create table public.recipe_lab_records (
  scope_id uuid not null,
  record_key text not null,
  payload text not null check (
    octet_length(payload) <= 12000000 and jsonb_typeof(payload::jsonb) in ('object', 'array')
  ),
  primary key (scope_id, record_key)
) partition by list (record_key);

create table public.recipes partition of public.recipe_lab_records for values in
  ('recipe-lab.personal-recipes.v1', 'recipe-lab.personal-recipes.v1.import-pending', 'recipe-lab.recipe-curation.v1');
create table public.recipe_notes partition of public.recipe_lab_records for values in ('recipe-lab.personal-recipe-notes.v1');
create table public.recipe_preferences partition of public.recipe_lab_records for values in ('recipe-lab.recipe-feedback.v1');
create table public.pantry_inventory partition of public.recipe_lab_records for values in ('recipe-lab.weekly-operations.v1');
create table public.saved_weeks partition of public.recipe_lab_records for values in
  ('recipe-lab.personal.v1', 'recipe-lab.personal.v3', 'recipe-lab.personal.v3.accepted-week', 'recipe-lab.personal.v3.accepted-week.pending');
create table public.meal_history partition of public.recipe_lab_records for values in ('recipe-lab.eating-history.v1');
create table public.prep_reviews partition of public.recipe_lab_records for values in ('recipe-lab.household-prep-reviews.v1');
create table public.grocery_progress partition of public.recipe_lab_records for values in ('recipe-lab.generated-grocery-checks.v1', 'recipe-lab.prep-checklist.v1');
create table public.household_settings partition of public.recipe_lab_records for values in ('recipe-lab.household-settings.v1', 'recipe-lab.local-prices.v1');
create table public.browser_imports partition of public.recipe_lab_records for values in ('recipe-lab.cloud-import.v1');

create function recipe_lab_private.is_private_key(key text)
returns boolean language sql immutable security invoker set search_path = '' as $$
  select key in ('recipe-lab.personal-recipe-notes.v1', 'recipe-lab.recipe-feedback.v1', 'recipe-lab.cloud-import.v1');
$$;

alter table public.recipe_lab_records enable row level security;
revoke all on public.recipe_lab_records from public, anon, authenticated;
grant select on public.recipe_lab_records to authenticated;
create policy scope_records on public.recipe_lab_records for all to authenticated
using (
  case when recipe_lab_private.is_private_key(record_key) then scope_id = (select auth.uid())
  else scope_id in (select household_id from public.household_members where user_id = (select auth.uid())) end
)
with check (
  case when recipe_lab_private.is_private_key(record_key) then scope_id = (select auth.uid())
  else scope_id in (select household_id from public.household_members where user_id = (select auth.uid())) end
);

do $$
declare child regclass;
begin
  for child in select inhrelid::regclass from pg_inherits where inhparent = 'public.recipe_lab_records'::regclass loop
    execute format('alter table %s enable row level security', child);
    execute format('revoke all on %s from public, anon, authenticated', child);
  end loop;
end;
$$;

create table public.recipe_revisions (
  household_id uuid not null references public.households(id) on delete cascade,
  recipe_id uuid not null,
  revision_id text not null,
  snapshot jsonb not null,
  primary key (household_id, recipe_id, revision_id)
);
alter table public.recipe_revisions enable row level security;
revoke all on public.recipe_revisions from public, anon, authenticated;
grant select on public.recipe_revisions to authenticated;
create policy select_household_revisions on public.recipe_revisions for select to authenticated
  using (household_id in (select household_id from public.household_members where user_id = (select auth.uid())));

-- Free-text notes stay private. These separately published numeric ratings can be
-- read by current household members and can only be written by their author.
create table public.recipe_ratings (
  household_id uuid not null references public.households(id) on delete cascade,
  recipe_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  rating smallint not null check (rating between 1 and 5),
  primary key (household_id, recipe_id, user_id)
);
alter table public.recipe_ratings enable row level security;
revoke all on public.recipe_ratings from public, anon, authenticated;
grant select, insert, update, delete on public.recipe_ratings to authenticated;
create policy select_household_ratings on public.recipe_ratings for select to authenticated
  using (household_id in (select household_id from public.household_members where user_id = (select auth.uid())));
create policy write_own_rating on public.recipe_ratings for all to authenticated
  using (user_id = (select auth.uid()) and household_id in (select household_id from public.household_members where user_id = (select auth.uid())))
  with check (user_id = (select auth.uid()) and household_id in (select household_id from public.household_members where user_id = (select auth.uid())));

create function public.recipe_lab_read(actor uuid, household uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare records jsonb;
declare ratings jsonb;
begin
  if auth.uid() is null or auth.uid() <> actor or not exists (
    select 1 from public.household_members where household_id = household and user_id = actor
  ) then raise insufficient_privilege; end if;
  select coalesce(jsonb_object_agg(record_key, payload), '{}'::jsonb) into records from public.recipe_lab_records
  where scope_id = case when recipe_lab_private.is_private_key(record_key) then actor else household end;
  select coalesce(jsonb_agg(jsonb_build_object('recipeId', recipe_id, 'userId', user_id, 'rating', rating) order by recipe_id, user_id), '[]'::jsonb)
    into ratings from public.recipe_ratings where household_id = household;
  return records || jsonb_build_object('recipe-lab.shared-ratings.read-only', ratings::text);
end;
$$;

create function recipe_lab_private.commit(actor uuid, household uuid, changes jsonb, initial_import boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare item jsonb;
declare record_name text;
declare target uuid;
declare current_payload text;
declare next_payload text;
declare entry jsonb;
declare revision jsonb;
declare identity jsonb;
declare existing_revision jsonb;
begin
  if auth.uid() is null or auth.uid() <> actor or not exists (
    select 1 from public.household_members where household_id = household and user_id = actor
  ) then raise insufficient_privilege; end if;
  if exists (
    select 1 from jsonb_array_elements(changes) as pair(value) group by pair.value->>'key' having count(*) > 1
  ) then raise exception 'Duplicate account record'; end if;
  if jsonb_typeof(changes) is distinct from 'array' or jsonb_array_length(changes) > 17 then
    raise exception 'Invalid account changes';
  end if;
  -- Use the same ordering across all devices and membership scopes.
  perform pg_advisory_xact_lock(hashtextextended(least(actor, household)::text, 0));
  perform pg_advisory_xact_lock(hashtextextended(greatest(actor, household)::text, 0));
  if not exists (select 1 from public.household_members where household_id = household and user_id = actor)
    then raise insufficient_privilege; end if;
  if initial_import then
    if not exists (select 1 from jsonb_array_elements(changes) c where c->>'key' = 'recipe-lab.cloud-import.v1' and c->>'after' is not null) then
      raise exception 'Import receipt is required';
    end if;
    if exists (
      select 1 from public.recipe_lab_records r
      where r.scope_id = case when recipe_lab_private.is_private_key(r.record_key) then actor else household end
      and not exists (select 1 from jsonb_array_elements(changes) c where c->>'key' = r.record_key and c->>'after' = r.payload)
    ) then raise exception using errcode = '40001', message = 'Cloud workspace already has data. Import would overwrite it.'; end if;
  end if;
  for item in select value from jsonb_array_elements(changes) loop
    record_name := item->>'key';
    if record_name is null then raise exception 'Invalid account record'; end if;
    target := case when recipe_lab_private.is_private_key(record_name) then actor else household end;
    next_payload := item->>'after';
    select payload into current_payload from public.recipe_lab_records where scope_id = target and record_key = record_name;
    if record_name = 'recipe-lab.cloud-import.v1' and not initial_import then raise insufficient_privilege; end if;
    if current_payload is not distinct from next_payload then continue; end if;
    if current_payload is distinct from item->>'before' then
      raise exception using errcode = '40001', message = 'Account data changed on another device. Reload or recover your pending changes.';
    end if;
    if record_name = 'recipe-lab.personal-recipes.v1' and next_payload is not null then
      for entry in select value from jsonb_array_elements(next_payload::jsonb->'recipes') loop
        for revision in select value from jsonb_array_elements(entry->'revisions') loop
          identity := revision->'recipe'->'identity';
          insert into public.recipe_revisions(household_id, recipe_id, revision_id, snapshot)
          values (household, (identity->>'recipeId')::uuid, identity->>'revisionId', revision) on conflict do nothing;
          select snapshot into existing_revision from public.recipe_revisions
          where household_id = household and recipe_id = (identity->>'recipeId')::uuid and revision_id = identity->>'revisionId';
          if existing_revision is distinct from revision then raise exception 'An existing recipe revision is immutable'; end if;
        end loop;
      end loop;
    end if;
    if record_name = 'recipe-lab.personal-recipe-notes.v1' then
      delete from public.recipe_ratings where household_id = household and user_id = actor;
      insert into public.recipe_ratings(household_id, recipe_id, user_id, rating)
      select household, key::uuid, actor, (value->'sharedRatings'->>household::text)::smallint
      from jsonb_each(coalesce(next_payload::jsonb, '{}'::jsonb))
      where value->'sharedRatings'->>household::text is not null;
    end if;
    if next_payload is null then
      delete from public.recipe_lab_records where scope_id = target and record_key = record_name;
    else
      insert into public.recipe_lab_records(scope_id, record_key, payload) values (target, record_name, next_payload)
      on conflict (scope_id, record_key) do update set payload = excluded.payload;
    end if;
  end loop;
end;
$$;

create function public.recipe_lab_commit(actor uuid, household uuid, changes jsonb, initial_import boolean default false)
returns void language sql security invoker set search_path = '' as $$
  select recipe_lab_private.commit(actor, household, changes, initial_import);
$$;

revoke execute on all functions in schema recipe_lab_private from public, anon, authenticated;
grant execute on all functions in schema recipe_lab_private to authenticated;
revoke execute on function public.recipe_lab_households(), public.recipe_lab_invite(uuid), public.recipe_lab_join(uuid),
  public.recipe_lab_remove_member(uuid, uuid), public.recipe_lab_read(uuid, uuid), public.recipe_lab_commit(uuid, uuid, jsonb, boolean)
  from public, anon, authenticated;
grant execute on function public.recipe_lab_households(), public.recipe_lab_invite(uuid), public.recipe_lab_join(uuid),
  public.recipe_lab_remove_member(uuid, uuid), public.recipe_lab_read(uuid, uuid), public.recipe_lab_commit(uuid, uuid, jsonb, boolean)
  to authenticated;
