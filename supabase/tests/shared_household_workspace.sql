begin;
insert into recipe_lab_private.owner_enrollment(email) values ('a@example.test'),('b@example.test'),('c@example.test');
insert into auth.users(id,email,email_confirmed_at)
select ('00000000-0000-4000-8000-00000000000'||n)::uuid,chr(96+n)||'@example.test',now() from generate_series(1,3) n;

create function pg_temp.actor(n int) returns uuid language sql as $$
 select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-00000000000'||n,true)::uuid;
$$;
create function pg_temp.kitchen() returns uuid language sql as $$
 select id from public.recipe_lab_households() where is_personal and owner_id=auth.uid();
$$;
create function pg_temp.workspace() returns jsonb language sql as $$
 select public.recipe_lab_workspace_read(auth.uid(),pg_temp.kitchen());
$$;
set local role authenticated;
select pg_temp.actor(1);
select public.recipe_lab_commit(auth.uid(),pg_temp.kitchen(),'[
 {"key":"recipe-lab.personal-recipes.v1","after":"{\"recipes\":[],\"customIngredients\":[{\"id\":\"ingredient-rye\",\"variant\":\"variant-rye-flour\"}]}"},
 {"key":"recipe-lab.weekly-operations.v1","after":"{\"old\":1,\"pantry\":[{\"canonicalIngredientId\":\"ingredient-rye\",\"variantId\":\"variant-rye-flour\"}]}"},
 {"key":"recipe-lab.recipe-photos.v1","after":"{\"ref\":\"private-photo\"}"}]');
select set_config('test.workspace_photo', pg_temp.kitchen()::text || '/10000000-0000-4000-8000-000000000011/10000000-0000-4000-8000-000000000012.jpg',true);
insert into storage.objects values ('recipe-photos',current_setting('test.workspace_photo'));
select pg_temp.actor(2), pg_temp.kitchen();
reset role;
insert into recipe_lab_private.feedback_members(slot,display_name,user_id)
select n,'Member '||n,('00000000-0000-4000-8000-00000000000'||n)::uuid from generate_series(1,2)n;
insert into recipe_lab_private.shared_recipe_catalog(household_id) select id from public.households where owner_id='00000000-0000-4000-8000-000000000001';
insert into recipe_lab_private.operational_workspace(first_member,second_member,enabled) values
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',true);
set local role authenticated;
select pg_temp.actor(1);
do $$
declare initial jsonb:=pg_temp.workspace(); scope uuid:=(initial->>'recipe-lab.workspace.read-only')::uuid;
declare version uuid:=(initial->>'recipe-lab.workspace-revision.read-only')::uuid;
declare changes jsonb:='[{"key":"recipe-lab.weekly-operations.v1","after":"{\"pantry\":[]}"},{"key":"recipe-lab.personal.v3.accepted-week","after":"{\"week\":1}"},{"key":"recipe-lab.generated-grocery-checks.v1","after":"{\"line\":true}"},{"key":"recipe-lab.workspace-meal-feedback.v1","after":"{\"choice\":1}"}]';
declare next_version uuid; shared jsonb;
begin
 if not exists(select 1 from storage.objects where name=current_setting('test.workspace_photo')) then raise exception 'Owner photo unavailable'; end if;
 if not ((initial->>'recipe-lab.legacy-ingredient-refs.read-only')::jsonb @> '[{"ingredientId":"ingredient-rye","variantId":"variant-rye-flour"}]') then raise exception 'Legacy ingredient reference lost'; end if;
 if scope is null or initial ? 'recipe-lab.weekly-operations.v1' or initial->>'recipe-lab.recipe-photos.v1' <> '{"ref":"private-photo"}' then raise exception 'Initial workspace'; end if;
 if public.recipe_lab_reserve_lookup() is distinct from true then raise exception 'Member reservation failed'; end if;
 next_version:=public.recipe_lab_workspace_commit(auth.uid(),pg_temp.kitchen(),scope,changes,version);
 if public.recipe_lab_workspace_commit(auth.uid(),pg_temp.kitchen(),scope,changes,version) is distinct from next_version then raise exception 'Replay'; end if;
 begin
  perform public.recipe_lab_commit(auth.uid(),pg_temp.kitchen(),changes);
  raise exception 'Legacy client overwrote stock';
 exception when serialization_failure then null; end;
 perform pg_temp.actor(2);
 if public.recipe_lab_reserve_lookup() is distinct from false then raise exception 'Budget not shared'; end if;
 shared:=pg_temp.workspace();
 if exists(select 1 from storage.objects where name=current_setting('test.workspace_photo')) then raise exception 'Photo scope widened'; end if;
 if shared->>'recipe-lab.weekly-operations.v1' is distinct from '{"pantry":[]}'
 or shared->>'recipe-lab.personal.v3.accepted-week' is distinct from '{"week":1}'
 or shared->>'recipe-lab.generated-grocery-checks.v1' is distinct from '{"line":true}'
 or shared->>'recipe-lab.personal-recipes.v1' is distinct from initial->>'recipe-lab.personal-recipes.v1'
 or shared ?| array['recipe-lab.workspace-meal-feedback.v1','recipe-lab.recipe-photos.v1'] then raise exception 'Member visibility'; end if;
 begin
  perform public.recipe_lab_workspace_commit(auth.uid(),pg_temp.kitchen(),scope,'[{"key":"recipe-lab.pantry-products.v1","after":"{}"}]',version);
  raise exception 'Stale cross-document write';
 exception when serialization_failure then null; end;
 perform public.recipe_lab_workspace_commit(auth.uid(),pg_temp.kitchen(),scope,'[{"key":"recipe-lab.pantry-products.v1","after":"{}"}]',next_version);
 -- A catalog-only save is independent of whether any recipe uses the ingredient.
 declare
   catalog_key text := 'recipe-lab.personal-recipes.v1';
   original text := shared->>catalog_key;
   addition text := jsonb_set(original::jsonb, '{customIngredients}',
     (original::jsonb->'customIngredients') || '[{"id":"ingredient-test-blend","baseUnit":"oz_mass","variants":[{"id":"variant-test-blend"}]}]')::text;
 begin
   perform public.recipe_lab_workspace_commit(auth.uid(),pg_temp.kitchen(),scope,
     jsonb_build_array(jsonb_build_object('key',catalog_key,'before',original,'after',addition)),next_version);
   perform pg_temp.actor(1);
   if pg_temp.workspace()->>catalog_key is distinct from addition then raise exception 'Ingredient missing for peer'; end if;
   begin
     perform public.recipe_lab_workspace_commit(auth.uid(),pg_temp.kitchen(),scope,
       jsonb_build_array(jsonb_build_object('key',catalog_key,'before',original,'after',original || ' ')),next_version);
     raise exception 'Stale ingredient catalog overwrite';
   exception when serialization_failure then null; end;
   if pg_temp.workspace()->>catalog_key is distinct from addition then raise exception 'Lost ingredient on conflict'; end if;
 end;
 declare
   product_key text := 'recipe-lab.pantry-products.v1';
   ops_key text := 'recipe-lab.weekly-operations.v1';
   sized text := '{"products":{"0036000291452":{"packageSize":{"amount":20,"unit":"oz_mass"}}}}';
   stripped text := '{"products":{"0036000291452":{}}}';
   revision uuid := (pg_temp.workspace()->>'recipe-lab.workspace-revision.read-only')::uuid;
 begin
   revision := public.recipe_lab_workspace_commit(auth.uid(),pg_temp.kitchen(),scope,jsonb_build_array(
     jsonb_build_object('key',product_key,'before','{}','after',sized)),revision);
   -- Refreshed legacy writer has the correct revision and before value but strips packageSize.
   begin
     perform public.recipe_lab_workspace_commit(auth.uid(),pg_temp.kitchen(),scope,jsonb_build_array(
       jsonb_build_object('key',ops_key,'before','{"pantry":[]}','after','{"pantry":[1]}'),
       jsonb_build_object('key',product_key,'before',sized,'after',stripped)),revision);
     raise exception 'Legacy removal accepted';
   exception when serialization_failure then null; end;
   if pg_temp.workspace()->>product_key is distinct from sized or pg_temp.workspace()->>ops_key is distinct from '{"pantry":[]}' then raise exception 'Partial legacy write'; end if;
   perform public.recipe_lab_workspace_commit(auth.uid(),pg_temp.kitchen(),scope,jsonb_build_array(
     jsonb_build_object('key',product_key,'before',sized,'after','{"products":{"0036000291452":{"packageSize":null}}}')),revision);
 end;
 perform pg_temp.actor(3);
 begin
   perform public.recipe_lab_reserve_lookup(); raise exception 'Outsider reservation';
 exception when insufficient_privilege then null; end;
 if pg_temp.workspace() ? 'recipe-lab.workspace.read-only' or recipe_lab_private.operational_read(scope) is not null then raise exception 'Outsider read'; end if;
 begin
  perform public.recipe_lab_workspace_commit(auth.uid(),pg_temp.kitchen(),scope,changes,next_version);
  raise exception 'Outsider write';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
update recipe_lab_private.operational_workspace set second_active=false;
set local role authenticated;
select pg_temp.actor(2);
do $$ begin
 begin
   perform public.recipe_lab_reserve_lookup(); raise exception 'Revoked member reservation';
 exception when insufficient_privilege then null; end;
 if has_function_privilege('anon','public.recipe_lab_reserve_lookup()','execute') then raise exception 'Anonymous reservation'; end if;
 if not recipe_lab_private.is_approved() or recipe_lab_private.operational_scope() is not null then raise exception 'Workspace-only revocation'; end if;
end $$;
reset role;
update recipe_lab_private.operational_workspace set second_active=true;
delete from recipe_lab_private.approved_accounts where user_id='00000000-0000-4000-8000-000000000002';
set local role authenticated;
select pg_temp.actor(2);
do $$ begin
 if recipe_lab_private.operational_scope() is not null then raise exception 'Revoked member'; end if;
 if has_function_privilege('anon','public.recipe_lab_workspace_read(uuid,uuid)','execute')
 or has_table_privilege('authenticated','recipe_lab_private.operational_records','select') then raise exception 'Direct access'; end if;
end $$;
reset role;
update recipe_lab_private.operational_workspace set enabled=false;
set local role authenticated;
select pg_temp.actor(1);
do $$ begin
 if pg_temp.workspace()->>'recipe-lab.weekly-operations.v1' is distinct from '{"old":1,"pantry":[{"canonicalIngredientId":"ingredient-rye","variantId":"variant-rye-flour"}]}' then raise exception 'Rollback lost original stock'; end if;
end $$;
rollback;
