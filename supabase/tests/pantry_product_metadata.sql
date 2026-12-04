begin;
insert into recipe_lab_private.owner_enrollment(email) values ('pantry-a@example.test'),('pantry-b@example.test');
insert into auth.users(id,email,email_confirmed_at) values
('00000000-0000-4000-8000-000000000101','pantry-a@example.test',now()),
('00000000-0000-4000-8000-000000000102','pantry-b@example.test',now());
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000101',true);
do $$
declare kitchen uuid;
declare meta constant text := 'recipe-lab.pantry-products.v1';
declare stock constant text := 'recipe-lab.weekly-operations.v1';
declare fixture constant text := '{"version":1,"products":{},"lotBarcodes":{"lot":"0036000291452"}}';
begin
  select id into strict kitchen from public.recipe_lab_households() where is_personal;
  perform public.recipe_lab_commit(auth.uid(),kitchen,jsonb_build_array(
    jsonb_build_object('key',stock,'after','{"pantry":[]}'),
    jsonb_build_object('key',meta,'after',fixture)));
  perform public.recipe_lab_commit(auth.uid(),kitchen,jsonb_build_array(
    jsonb_build_object('key',stock,'before','{"pantry":[]}','after','{"pantry":null}')));
  if public.recipe_lab_read(auth.uid(),kitchen)->>meta is distinct from fixture then
    raise exception 'Personal metadata lost after legacy write'; end if;
  if has_table_privilege('anon','public.pantry_product_metadata','select')
    or has_table_privilege('authenticated','public.pantry_product_metadata','select') then
    raise exception 'Direct partition access granted'; end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000102',true);
do $$
declare kitchen uuid;
begin
  select id into strict kitchen from public.recipe_lab_households() where is_personal;
  if public.recipe_lab_read(auth.uid(),kitchen) ? 'recipe-lab.pantry-products.v1'
    or exists(select 1 from public.recipe_lab_records where record_key='recipe-lab.pantry-products.v1') then
    raise exception 'Another account read personal barcode data'; end if;
end $$;
reset role;
delete from recipe_lab_private.approved_accounts where user_id='00000000-0000-4000-8000-000000000101';
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000101',true);
do $$ begin
  if exists(select 1 from public.recipe_lab_records where record_key='recipe-lab.pantry-products.v1') then
    raise exception 'Revoked account read personal barcode data'; end if;
end $$;
rollback;
