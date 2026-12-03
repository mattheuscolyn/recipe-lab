\set ON_ERROR_STOP on
begin;

insert into recipe_lab_private.owner_enrollment(email)
values ('catalog-first@example.test'), ('catalog-second@example.test'), ('catalog-third@example.test');
insert into auth.users(id,email,email_confirmed_at)
values ('00000000-0000-4000-8000-000000000101','catalog-first@example.test',now()),
       ('00000000-0000-4000-8000-000000000102','catalog-second@example.test',now()),
       ('00000000-0000-4000-8000-000000000103','catalog-third@example.test',now());

create function pg_temp.catalog_fixture(revision integer)
returns text language sql as $$
  select jsonb_build_object('recipes', jsonb_build_array(jsonb_build_object(
    'personalRecipeId','00000000-0000-4000-8000-000000000201','activeRevisionId','revision-' || revision,
    'revisions', (select jsonb_agg(jsonb_build_object('recipe',jsonb_build_object(
      'identity',jsonb_build_object('recipeId','00000000-0000-4000-8000-000000000201',
        'revisionId','revision-' || v,'title','Shared recipe'),
      'source',jsonb_build_object('canonicalUrl','https://example.com/recipe'),
      'servings',v + 2)) order by v) from generate_series(1, revision) v)
  )), 'customIngredients', jsonb_build_array(jsonb_build_object('name','Shared ingredient')))::text;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000101',true);
do $$
declare actor uuid := auth.uid();
declare kitchen uuid;
begin
  select id into strict kitchen from public.recipe_lab_households() where is_personal;
  perform public.recipe_lab_commit(actor, kitchen, jsonb_build_array(
    jsonb_build_object('key','recipe-lab.personal-recipes.v1','after',pg_temp.catalog_fixture(1)),
    jsonb_build_object('key','recipe-lab.weekly-operations.v1','after','{"privatePantry":"first"}'),
    jsonb_build_object('key','recipe-lab.household-settings.v1','after','{"preferences":"first"}'),
    jsonb_build_object('key','recipe-lab.local-prices.v1','after','{"prices":"first"}'),
    jsonb_build_object('key','recipe-lab.recipe-photos.v1','after','{"photos":"first"}'),
    jsonb_build_object('key','recipe-lab.personal.v3.accepted-week','after','{"plan":"first"}')));
end $$;

reset role;
insert into recipe_lab_private.feedback_members (slot, display_name, user_id)
values (1,'First','00000000-0000-4000-8000-000000000101'),(2,'Second','00000000-0000-4000-8000-000000000102');
insert into recipe_lab_private.shared_recipe_catalog (household_id)
select id from public.households where owner_id='00000000-0000-4000-8000-000000000101' and is_personal;

set local role authenticated;
select public.recipe_lab_save_feedback('00000000-0000-4000-8000-000000000201','rating',stars => 5::smallint);
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000102',true);
do $$
declare actor uuid := auth.uid();
declare kitchen uuid;
declare data jsonb;
declare target constant uuid := '00000000-0000-4000-8000-000000000201';
declare catalog_key constant text := 'recipe-lab.personal-recipes.v1';
begin
  select id into strict kitchen from public.recipe_lab_households() where is_personal;
  data := public.recipe_lab_read(actor,kitchen);
  if data->>catalog_key is distinct from pg_temp.catalog_fixture(1)
    or data->>'recipe-lab.shared-catalog.read-only' is distinct from 'true'
    then raise exception 'Second account did not receive the shared library'; end if;
  if data ?| array['recipe-lab.weekly-operations.v1','recipe-lab.household-settings.v1',
    'recipe-lab.local-prices.v1','recipe-lab.recipe-photos.v1','recipe-lab.personal.v3.accepted-week']
    or exists (select 1 from public.recipe_lab_records where record_key <> catalog_key)
    then raise exception 'Private recipe-related account data leaked'; end if;
  if public.recipe_lab_feedback(target)#>>'{people,0,stars}' is distinct from '5'
    or public.recipe_lab_feedback(target)#>>'{people,1,stars}' is not null
    then raise exception 'Same-ID feedback did not resolve across accounts'; end if;
  perform public.recipe_lab_save_feedback(target,'rating',stars => 3::smallint);
  perform public.recipe_lab_commit(actor,kitchen,jsonb_build_array(
    jsonb_build_object('key',catalog_key,'before',data->>catalog_key,'after',pg_temp.catalog_fixture(2)),
    jsonb_build_object('key','recipe-lab.household-settings.v1','after','{"preferences":"second"}')
  ));
  if public.recipe_lab_feedback_ratings()->>target::text is distinct from '4' then raise exception 'Shared planner rating missing'; end if;
  if not exists (select 1 from public.recipe_revisions where recipe_id=target and revision_id='revision-2')
    then raise exception 'New revision did not land in common history'; end if;
  begin
    perform public.recipe_lab_commit(actor,kitchen,jsonb_build_array(
      jsonb_build_object('key',catalog_key,'before',pg_temp.catalog_fixture(1),'after',pg_temp.catalog_fixture(3))));
    raise exception 'Stale write overwrote the shared library';
  exception when serialization_failure then null;
  end;
  begin
    perform public.recipe_lab_commit(actor,kitchen,jsonb_build_array(jsonb_build_object(
      'key',catalog_key,'before',pg_temp.catalog_fixture(2),'after',
      replace(pg_temp.catalog_fixture(2),'Shared recipe','Changed immutable snapshot'))));
    raise exception 'Rewriting revision history was allowed';
  exception when raise_exception then
    if sqlerrm <> 'An existing recipe revision is immutable' then raise; end if;
  end;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000101',true);
do $$
declare actor uuid := auth.uid();
declare kitchen uuid;
declare data jsonb;
begin
  select id into strict kitchen from public.recipe_lab_households() where is_personal;
  data := public.recipe_lab_read(actor,kitchen);
  if data->>'recipe-lab.personal-recipes.v1' is distinct from pg_temp.catalog_fixture(2)
    or data->>'recipe-lab.household-settings.v1' is distinct from '{"preferences":"first"}'
    or public.recipe_lab_feedback('00000000-0000-4000-8000-000000000201')#>>'{people,1,stars}' is distinct from '3'
    then raise exception 'Shared revision or rating missing, or private settings changed'; end if;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000103',true);
do $$
declare actor uuid := auth.uid();
declare kitchen uuid;
declare target constant uuid := '00000000-0000-4000-8000-000000000201';
begin
  select id into strict kitchen from public.recipe_lab_households() where is_personal;
  if public.recipe_lab_read(actor,kitchen) ? 'recipe-lab.personal-recipes.v1'
    or exists(select 1 from public.recipe_revisions where recipe_id=target)
    or public.recipe_lab_feedback(target) is not null then raise exception 'Third approved account saw the shared catalog'; end if;
  perform public.recipe_lab_commit(actor,kitchen,jsonb_build_array(
    jsonb_build_object('key','recipe-lab.personal-recipes.v1','after','{"recipes":[]}')));
end $$;

reset role;
do $$
begin
  if (select count(*) from public.recipes where record_key='recipe-lab.personal-recipes.v1') <> 2 then
    raise exception 'Shared library was copied to the second account';
  end if;
end $$;
rollback;
