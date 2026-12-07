-- Operator-only content, deliberately outside the synced documents.
create table recipe_lab_private.household_cooking_guides (
  workspace_id uuid not null references recipe_lab_private.operational_workspace(id),
  household_id uuid not null,
  recipe_id uuid not null,
  revision_id text not null,
  independently_written_and_reviewed boolean not null check (independently_written_and_reviewed),
  safety_reviewed boolean not null check (safety_reviewed),
  guide jsonb not null check (jsonb_typeof(guide)='object' and
    guide ?& array['steps','equipment','evidence'] and guide - array['steps','equipment','evidence']='{}'::jsonb
    and jsonb_array_length(guide->'steps') between 1 and 100 and octet_length(guide::text)<=131072),
  primary key (workspace_id,household_id,recipe_id,revision_id),
  foreign key (household_id,recipe_id,revision_id) references public.recipe_revisions
);
alter table recipe_lab_private.household_cooking_guides enable row level security;
revoke all on recipe_lab_private.household_cooking_guides from public, anon, authenticated;

create function recipe_lab_private.cooking_guide(p_recipe uuid,p_revision text)
returns jsonb language sql stable security definer set search_path='' as $$
  select g.guide from recipe_lab_private.household_cooking_guides g
  join public.recipe_revisions r using (household_id,recipe_id,revision_id)
  where (select auth.uid()) is not null
    and g.workspace_id=(select recipe_lab_private.operational_scope())
    and g.household_id=(select recipe_lab_private.shared_catalog_scope())
    and g.recipe_id=p_recipe and g.revision_id=p_revision
    and r.snapshot#>>'{recipe,source,rights,factualMetadataUse}'='private-household'
    and r.snapshot#>>'{recipe,source,rights,methodTextUse}'='independent-summary-only'
$$;
create function public.recipe_lab_cooking_guide(p_recipe uuid,p_revision text)
returns jsonb language sql stable security invoker set search_path='' as $$
  select recipe_lab_private.cooking_guide(p_recipe,p_revision);
$$;
revoke all on function recipe_lab_private.cooking_guide(uuid,text),
  public.recipe_lab_cooking_guide(uuid,text) from public,anon,authenticated;
grant execute on function recipe_lab_private.cooking_guide(uuid,text),
  public.recipe_lab_cooking_guide(uuid,text) to authenticated;
