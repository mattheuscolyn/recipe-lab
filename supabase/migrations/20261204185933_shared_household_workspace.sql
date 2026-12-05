-- Empty by default. No member or record is copied from a personal kitchen.
create table recipe_lab_private.operational_workspace (
  singleton boolean primary key default true check (singleton),
  id uuid unique not null default gen_random_uuid(),
  first_member uuid not null,
  second_member uuid not null,
  revision uuid not null default gen_random_uuid(),
  first_active boolean not null default true,
  second_active boolean not null default true,
  enabled boolean not null default false,
  check (first_member <> second_member and id not in (first_member,second_member))
);
-- Activation is an operator action. Require both independently selected UUIDs
-- to be verified members of the existing shared recipe catalog.
create function recipe_lab_private.check_workspace_roster() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='UPDATE' and (new.id,new.first_member,new.second_member)
      is distinct from (old.id,old.first_member,old.second_member) then
    raise exception 'Workspace identity and member bindings are immutable'; end if;
  if tg_op='INSERT' or (new.enabled and not old.enabled) then
    if (select count(*) from recipe_lab_private.feedback_members m
      join recipe_lab_private.approved_accounts a using(user_id)
      join auth.users u on u.id=m.user_id
      where u.id in (new.first_member,new.second_member)
        and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false)) <> 2
      or not exists(select 1 from recipe_lab_private.shared_recipe_catalog) then
      raise exception 'Confirm the two approved, verified catalog participants first'; end if;
  end if;
  if tg_op='UPDATE' and (new.enabled,new.first_active,new.second_active)
      is distinct from (old.enabled,old.first_active,old.second_active) then
    new.revision := gen_random_uuid();
  end if;
  return new;
end;
$$;
revoke all on function recipe_lab_private.check_workspace_roster() from public, anon, authenticated;
create trigger validate_workspace_roster before insert or update of id,first_member,second_member,enabled,first_active,second_active
on recipe_lab_private.operational_workspace for each row execute function recipe_lab_private.check_workspace_roster();

create table recipe_lab_private.operational_records (
  workspace uuid not null references recipe_lab_private.operational_workspace(id),
  record_key text not null,
  -- Shared records use the workspace UUID, private meal feedback uses the actor UUID.
  audience uuid not null,
  payload text not null check (octet_length(payload) <= 12000000 and jsonb_typeof(payload::jsonb) = 'object'),
  primary key(workspace, record_key, audience)
);
alter table recipe_lab_private.operational_workspace enable row level security;
alter table recipe_lab_private.operational_records enable row level security;
revoke all on recipe_lab_private.operational_workspace, recipe_lab_private.operational_records from public, authenticated, anon;

create function recipe_lab_private.operational_keys() returns text[] language sql immutable set search_path='' as $$
  select array['recipe-lab.weekly-operations.v1','recipe-lab.pantry-products.v1',
    'recipe-lab.personal.v3.accepted-week','recipe-lab.personal.v3.accepted-week.pending',
    'recipe-lab.generated-grocery-checks.v1','recipe-lab.workspace-meal-feedback.v1'];
$$;
create function recipe_lab_private.operational_scope() returns uuid language sql stable security definer set search_path='' as $$
  select w.id from recipe_lab_private.operational_workspace w
  where w.enabled and ((w.first_active and auth.uid()=w.first_member) or (w.second_active and auth.uid()=w.second_member))
    and exists(select 1 from auth.users u where u.id=auth.uid() and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false))
    and recipe_lab_private.is_approved()
    and recipe_lab_private.shared_catalog_scope() is not null;
$$;
create function recipe_lab_private.operational_read(target uuid) returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('recipe-lab.workspace-revision.read-only', w.revision::text) || coalesce((
    select jsonb_object_agg(record_key,payload) from recipe_lab_private.operational_records
    where workspace=w.id and audience=case when record_key='recipe-lab.workspace-meal-feedback.v1' then auth.uid() else w.id end
  ),'{}'::jsonb)
  from recipe_lab_private.operational_workspace w where w.id=target and target=recipe_lab_private.operational_scope();
$$;

create function public.recipe_lab_workspace_read(actor uuid, household uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare scope uuid := recipe_lab_private.operational_scope();
declare personal jsonb;
declare legacy_refs jsonb;
begin
  if actor is distinct from auth.uid() or not recipe_lab_private.is_approved() then raise insufficient_privilege; end if;
  personal := public.recipe_lab_read(actor,household);
  if scope is null then return personal; end if;
  -- Preserve the ingredient editor's reference checks for this caller's inactive
  -- documents. Only ingredient/variant identifiers enter the active view.
  select coalesce(jsonb_agg(distinct jsonb_build_object(
    'ingredientId', coalesce(obj->>'ingredientId',obj->>'canonicalIngredientId'),
    'variantId',obj->>'variantId')), '[]'::jsonb) into legacy_refs
  from jsonb_each_text(personal) entry
  cross join lateral jsonb_path_query(
    case when entry.key=any(recipe_lab_private.operational_keys() || array['recipe-lab.personal.v1','recipe-lab.personal.v3'])
      then entry.value::jsonb else '{}'::jsonb end,
    'strict $.** ? (@.type() == "object" && (exists(@.ingredientId) || exists(@.canonicalIngredientId)))'
  ) obj;
  return (personal - recipe_lab_private.operational_keys() - 'recipe-lab.personal.v1' - 'recipe-lab.personal.v3')
    || recipe_lab_private.operational_read(scope)
    || jsonb_build_object('recipe-lab.workspace.read-only',scope::text,'recipe-lab.legacy-ingredient-refs.read-only',legacy_refs::text);
end;
$$;

-- Old clients can read their original records, but cannot create a second active stock/plan/list.
create or replace function recipe_lab_private.commit(actor uuid, household uuid, changes jsonb, initial_import boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
  if not recipe_lab_private.is_approved() or initial_import or exists (
    select 1 from jsonb_array_elements(changes) item where item->>'key'='recipe-lab.cloud-import.v1'
  ) then raise insufficient_privilege; end if;
  perform 1 from recipe_lab_private.operational_workspace for share;
  if recipe_lab_private.operational_scope() is not null and exists (
    select 1 from jsonb_array_elements(changes) item where item->>'key'=any(
      recipe_lab_private.operational_keys() || array['recipe-lab.personal.v1','recipe-lab.personal.v3'])
  ) then raise exception using errcode='40001',message='Reload Recipe Lab to use the household workspace.'; end if;
  perform recipe_lab_private.commit_unchecked(actor,household,changes,false);
end;
$$;

create function recipe_lab_private.operational_commit(actor uuid, household uuid, expected_scope uuid, changes jsonb, expected_revision uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare current_revision uuid; next_revision uuid;
declare item jsonb; name text; recipient uuid; previous text; next_value text; personal jsonb := '[]';
begin
  if auth.uid() is null or auth.uid() is distinct from actor or not recipe_lab_private.is_approved()
    or not exists(select 1 from public.households h where h.id=household and h.owner_id=actor and h.is_personal)
    then raise insufficient_privilege; end if;
  select revision into current_revision from recipe_lab_private.operational_workspace where id=expected_scope for update;
  if expected_scope is distinct from recipe_lab_private.operational_scope() then raise insufficient_privilege; end if;
  if jsonb_typeof(changes) is distinct from 'array' or jsonb_array_length(changes)>32 or exists(
    select 1 from jsonb_array_elements(changes) x group by x->>'key' having count(*)>1
  ) then raise exception 'Invalid workspace changes'; end if;
  if expected_scope is null then
    perform recipe_lab_private.commit(actor,household,changes,false); return null;
  end if;
  if exists(select 1 from jsonb_array_elements(changes) c where c->>'key'=any(recipe_lab_private.operational_keys())) then
    if expected_revision is null then raise insufficient_privilege; end if;
    next_revision := substr(encode(sha256(convert_to(expected_revision::text || actor::text || changes::text,'UTF8')),'hex'),1,32)::uuid;
    if next_revision=current_revision then return next_revision; end if;
    if current_revision is distinct from expected_revision then
      raise exception using errcode='40001',message='Another device changed household stock or planning progress.'; end if;
    update recipe_lab_private.operational_workspace set revision=next_revision where id=expected_scope;
  end if;
  for item in select value from jsonb_array_elements(changes) loop
    name := item->>'key';
    if name is null then raise exception 'Missing workspace key'; end if;
    if not name=any(recipe_lab_private.operational_keys()) then
      personal := personal || jsonb_build_array(item);
      continue;
    end if;
    recipient := case when name='recipe-lab.workspace-meal-feedback.v1' then actor else expected_scope end;
    select payload into previous from recipe_lab_private.operational_records
      where workspace=expected_scope and record_key=name and audience=recipient;
    next_value := item->>'after';
    if previous is not distinct from next_value then continue; end if;
    if previous is distinct from item->>'before' then
      raise exception using errcode='40001',message='Household data changed. Refresh before editing.'; end if;
    if next_value is null then
      delete from recipe_lab_private.operational_records where workspace=expected_scope and record_key=name and audience=recipient;
    else
      insert into recipe_lab_private.operational_records values(expected_scope,name,recipient,next_value)
      on conflict(workspace,record_key,audience) do update set payload=excluded.payload;
    end if;
  end loop;
  if jsonb_array_length(personal)>0 then perform recipe_lab_private.commit(actor,household,personal,false); end if;
  return next_revision;
end;
$$;
create function public.recipe_lab_workspace_commit(actor uuid, household uuid, expected_scope uuid, changes jsonb, expected_revision uuid)
returns uuid language sql security invoker set search_path='' as $$
  select recipe_lab_private.operational_commit(actor,household,expected_scope,changes,expected_revision);
$$;
revoke all on function recipe_lab_private.operational_keys(), recipe_lab_private.operational_scope(),
 recipe_lab_private.operational_read(uuid), recipe_lab_private.operational_commit(uuid,uuid,uuid,jsonb,uuid),
 public.recipe_lab_workspace_read(uuid,uuid), public.recipe_lab_workspace_commit(uuid,uuid,uuid,jsonb,uuid) from public,anon,authenticated;
grant execute on function recipe_lab_private.operational_keys(), recipe_lab_private.operational_scope(),
 recipe_lab_private.operational_read(uuid), recipe_lab_private.operational_commit(uuid,uuid,uuid,jsonb,uuid),
 public.recipe_lab_workspace_read(uuid,uuid), public.recipe_lab_workspace_commit(uuid,uuid,uuid,jsonb,uuid) to authenticated;
