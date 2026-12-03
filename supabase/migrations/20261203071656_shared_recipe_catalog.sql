-- Point the approved pair at a single recipe library without adding kitchen memberships.
create table recipe_lab_private.shared_recipe_catalog (
  singleton boolean primary key default true check (singleton),
  household_id uuid not null references public.households(id) on delete cascade
);
alter table recipe_lab_private.shared_recipe_catalog enable row level security;
revoke all on recipe_lab_private.shared_recipe_catalog from public, anon, authenticated;

create function recipe_lab_private.shared_catalog_scope()
returns uuid language sql stable security definer set search_path = '' as $$
  select household_id from recipe_lab_private.shared_recipe_catalog
  where recipe_lab_private.feedback_actor_slot() is not null;
$$;

create function recipe_lab_private.catalog_for_kitchen(kitchen uuid)
returns uuid language sql stable security invoker set search_path = '' as $$
  select recipe_lab_private.shared_catalog_scope()
  where exists (select 1 from public.households h where h.id = kitchen and h.owner_id = auth.uid() and h.is_personal);
$$;

create function recipe_lab_private.is_catalog_recipe(target uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from public.recipe_revisions r
    where r.household_id = (select recipe_lab_private.shared_catalog_scope()) and r.recipe_id = target);
$$;

revoke all on function recipe_lab_private.shared_catalog_scope(), recipe_lab_private.catalog_for_kitchen(uuid),
  recipe_lab_private.is_catalog_recipe(uuid) from public, anon, authenticated;
grant execute on function recipe_lab_private.shared_catalog_scope(), recipe_lab_private.catalog_for_kitchen(uuid) to authenticated;

-- Only the live recipe document and its immutable revision history are shared.
create policy read_shared_recipe_catalog on public.recipe_lab_records for select to authenticated
  using (record_key = 'recipe-lab.personal-recipes.v1' and scope_id = (select recipe_lab_private.shared_catalog_scope()));
create policy read_shared_recipe_history on public.recipe_revisions for select to authenticated
  using (household_id = (select recipe_lab_private.shared_catalog_scope()));

create or replace function public.recipe_lab_read(actor uuid, household uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare records jsonb;
declare ratings jsonb;
declare catalog uuid := recipe_lab_private.catalog_for_kitchen(household);
begin
  if auth.uid() is null or auth.uid() <> actor or not exists (
    select 1 from public.household_members where household_id = household and user_id = actor
  ) then raise insufficient_privilege; end if;
  select coalesce(jsonb_object_agg(record_key, payload), '{}'::jsonb) into records from public.recipe_lab_records
  where scope_id = case
    when recipe_lab_private.is_private_key(record_key) then actor
    when record_key = 'recipe-lab.personal-recipes.v1' then coalesce(catalog, household)
    else household end;
  select coalesce(jsonb_agg(jsonb_build_object('recipeId', recipe_id, 'userId', user_id, 'rating', rating) order by recipe_id, user_id), '[]'::jsonb)
    into ratings from public.recipe_ratings where household_id = household;
  return records || jsonb_build_object('recipe-lab.shared-ratings.read-only', ratings::text)
    || case when catalog is not null then jsonb_build_object('recipe-lab.shared-catalog.read-only','true') else '{}'::jsonb end;
end;
$$;

create or replace function recipe_lab_private.commit_unchecked(actor uuid, household uuid, changes jsonb, initial_import boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare item jsonb;
declare record_name text;
declare target uuid;
declare catalog uuid;
declare lock_scope uuid;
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
  if exists (select 1 from jsonb_array_elements(changes) c where c->>'key' = 'recipe-lab.personal-recipes.v1') then
    catalog := recipe_lab_private.catalog_for_kitchen(household);
  end if;
  -- Keep a consistent lock order across personal and shared writes.
  for lock_scope in
    select distinct scope from unnest(array[actor, household, catalog]) s(scope)
    where scope is not null order by scope
  loop
    perform pg_advisory_xact_lock(hashtextextended(lock_scope::text, 0));
  end loop;
  if not exists (select 1 from public.household_members where household_id = household and user_id = actor)
    then raise insufficient_privilege; end if;
  if initial_import then
    if not exists (select 1 from jsonb_array_elements(changes) c where c->>'key' = 'recipe-lab.cloud-import.v1' and c->>'after' is not null) then
      raise exception 'Import receipt is required';
    end if;
    if exists (
      select 1 from public.recipe_lab_records r
      where r.scope_id = case
        when recipe_lab_private.is_private_key(r.record_key) then actor
        when r.record_key = 'recipe-lab.personal-recipes.v1' then coalesce(catalog, household)
        else household end
      and not exists (select 1 from jsonb_array_elements(changes) c where c->>'key' = r.record_key and c->>'after' = r.payload)
    ) then raise exception using errcode = '40001', message = 'Cloud workspace already has data. Import would overwrite it.'; end if;
  end if;
  for item in select value from jsonb_array_elements(changes) loop
    record_name := item->>'key';
    if record_name is null then raise exception 'Invalid account record'; end if;
    target := case
      when recipe_lab_private.is_private_key(record_name) then actor
      when record_name = 'recipe-lab.personal-recipes.v1' then coalesce(catalog, household)
      else household end;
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
          values (target, (identity->>'recipeId')::uuid, identity->>'revisionId', revision) on conflict do nothing;
          select snapshot into existing_revision from public.recipe_revisions
          where household_id = target and recipe_id = (identity->>'recipeId')::uuid and revision_id = identity->>'revisionId';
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

create or replace function recipe_lab_private.feedback_owns_recipe(actor uuid, target uuid)
returns boolean language sql stable set search_path = '' as $$
  select (actor = auth.uid() and recipe_lab_private.is_catalog_recipe(target)) or exists (
    select 1 from public.recipe_revisions r
    join public.households h on h.id = r.household_id
    where h.owner_id = actor and h.is_personal and r.recipe_id = target
  );
$$;

create or replace function recipe_lab_private.feedback_read(target uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  actor_slot smallint := recipe_lab_private.feedback_actor_slot();
  peer_recipe uuid;
  peer_id uuid;
begin
  if actor_slot is null then return null; end if;
  if not recipe_lab_private.feedback_owns_recipe(actor, target) then return null; end if;
  select m.user_id into peer_id from recipe_lab_private.feedback_members m
    join recipe_lab_private.approved_accounts a using (user_id) where m.slot <> actor_slot;
  if peer_id is not null then
    if recipe_lab_private.is_catalog_recipe(target) then
      peer_recipe := target;
    elsif actor_slot = 1 then
      select second_recipe into peer_recipe from recipe_lab_private.feedback_matches where first_recipe = target;
    else
      select first_recipe into peer_recipe from recipe_lab_private.feedback_matches where second_recipe = target;
    end if;
  end if;
  return jsonb_build_object(
    'shared', peer_recipe is not null,
    'actor', actor,
    'people', (
      select jsonb_agg(jsonb_build_object('id', m.user_id, 'name', m.display_name, 'stars', r.stars,
        'version', case when m.user_id = actor then r.version end) order by m.slot)
      from recipe_lab_private.feedback_members m
      left join recipe_lab_private.feedback_ratings r
        on r.user_id = m.user_id and r.recipe_id = case when m.user_id = actor then target else peer_recipe end
      where m.user_id = actor or (peer_recipe is not null and m.user_id = peer_id)
    ),
    'notes', (
      select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'authorId', n.user_id, 'author', m.display_name,
        'body', n.body, 'createdAt', n.created_at, 'updatedAt', n.updated_at,
        'version', case when n.user_id = actor then n.version end) order by n.created_at desc nulls last, n.id), '[]'::jsonb)
      from recipe_lab_private.feedback_notes n
      join recipe_lab_private.feedback_members m on m.user_id = n.user_id
      where (n.user_id = actor and n.recipe_id = target) or (n.user_id = peer_id and n.recipe_id = peer_recipe)
    )
  );
end;
$$;

create or replace function recipe_lab_private.feedback_planner_ratings()
returns jsonb language sql stable security definer set search_path = '' as $$
  with own_slot as (select recipe_lab_private.feedback_actor_slot() as id),
  candidates as (
    select r.recipe_id, r.stars
    from recipe_lab_private.feedback_ratings r
    where r.user_id = auth.uid()
    union all
    select case when recipe_lab_private.is_catalog_recipe(r.recipe_id) then r.recipe_id
      when s.id = 1 then f.first_recipe else f.second_recipe end, r.stars
    from own_slot s
    join recipe_lab_private.feedback_members m on m.slot <> s.id
    join recipe_lab_private.approved_accounts a using (user_id)
    join recipe_lab_private.feedback_ratings r on r.user_id = m.user_id
    left join recipe_lab_private.feedback_matches f on r.recipe_id = case when s.id = 1 then f.second_recipe else f.first_recipe end
    where f.first_recipe is not null or recipe_lab_private.is_catalog_recipe(r.recipe_id)
  )
  select case when (select id from own_slot) is not null then
    coalesce((select jsonb_object_agg(recipe_id, stars) from (
      select recipe_id, round(avg(stars)) as stars from candidates where stars is not null group by recipe_id
    ) ratings), '{}'::jsonb)
  end;
$$;
