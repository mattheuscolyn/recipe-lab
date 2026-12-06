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
set local role authenticated;
select pg_temp.actor(1);
select pg_temp.kitchen();
select pg_temp.actor(2);
select pg_temp.kitchen();
reset role;
insert into recipe_lab_private.feedback_members(slot,display_name,user_id)
select n,'Member '||n,('00000000-0000-4000-8000-00000000000'||n)::uuid from generate_series(1,2)n;
insert into recipe_lab_private.shared_recipe_catalog(household_id) select id from public.households where owner_id='00000000-0000-4000-8000-000000000001';
insert into recipe_lab_private.operational_workspace(first_member,second_member,enabled) values
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',true);
insert into recipe_lab_private.operational_records(workspace,audience,record_key,payload)
select id,id,'recipe-lab.pantry-products.v1','{"products":{"0041192103810":{"ingredientId":"cereal","variantId":"dry","packageSize":{"amount":20.9,"unit":"oz_mass"}}}}'
from recipe_lab_private.operational_workspace;
create function pg_temp.pack() returns jsonb language sql as $$select '{"ingredientId":"cereal","variantId":"dry","packageSize":{"amount":20.9,"unit":"oz_mass"}}'::jsonb$$;
create function pg_temp.offer() returns jsonb language sql as $$select '{"id":"price-a","ingredientId":"cereal","variantId":"dry","product":"Box","retailer":"A","amount":20.9,"unit":"oz_mass","dollars":3,"source":"observed"}'::jsonb$$;
insert into public.household_settings(scope_id,record_key,payload)
select id,'recipe-lab.local-prices.v1', jsonb_build_array(pg_temp.offer(),
 pg_temp.offer() || '{"id":"price-b","retailer":"B","dollars":4}',
 pg_temp.offer() || '{"id":"dupe"}',pg_temp.offer() || '{"id":"dupe"}',
 pg_temp.offer() || '{"id":"rounded","amount":20.89}',pg_temp.offer() || '{"id":"rounded-metric","amount":593,"unit":"g"}',
 pg_temp.offer() || '{"id":"wrong-size","amount":32,"usableYield":{"amount":20.9,"unit":"oz_mass"}}',
 pg_temp.offer() || '{"id":"wrong-unit","unit":"fl_oz"}',pg_temp.offer() || '{"id":"wrong-variant","variantId":"wet"}',
 pg_temp.offer() || '{"id":"sample-a","source":"sample"}',pg_temp.offer() || '{"id":"archived","available":false}',
 pg_temp.offer() - 'id')::text from public.households where owner_id='00000000-0000-4000-8000-000000000001' and is_personal;
set local role authenticated;
select pg_temp.actor(1);
do $$ declare r jsonb; begin
 r:=public.recipe_lab_pantry_offers('041192103810',pg_temp.pack());
 if jsonb_array_length(r)<>2 or r @> '[{"linked":true}]' then raise exception 'candidate selection'; end if;
 r:=public.recipe_lab_pantry_offers('0041192103810',pg_temp.pack(),'link','price-a',r->0->'identity');
 r:=public.recipe_lab_pantry_offers('00041192103810',pg_temp.pack(),'link','price-b',r->1->'identity');
 if not r @> '[{"id":"price-a","linked":true},{"id":"price-b","linked":true}]' then raise exception 'explicit links'; end if;
 r:=public.recipe_lab_pantry_offers('0041192103810',pg_temp.pack(),'unlink','price-a',r->0->'identity');
 if not r @> '[{"id":"price-a","linked":false}]' then raise exception 'unlink'; end if;
 perform pg_temp.actor(2);
 if public.recipe_lab_pantry_offers('0041192103810',pg_temp.pack()) <> '[]' then raise exception 'private price leak'; end if;
 perform pg_temp.actor(3);
 begin perform public.recipe_lab_pantry_offers('0041192103810',pg_temp.pack()); raise exception 'outside workspace'; exception when insufficient_privilege then null; end;
 if has_table_privilege('authenticated','recipe_lab_private.pantry_offer_links','select')
 or has_function_privilege('anon','public.recipe_lab_pantry_offers(text,jsonb,text,text,jsonb)','execute') then raise exception 'direct access'; end if;
end $$;
reset role;
-- Simulate old clients replacing the entire price array. Sidecar rows survive.
update public.household_settings set payload=jsonb_build_array(pg_temp.offer() || '{"id":"price-b","retailer":"B","dollars":5}',pg_temp.offer())::text
 where record_key='recipe-lab.local-prices.v1';
set local role authenticated;
select pg_temp.actor(1);
do $$ begin
 if not public.recipe_lab_pantry_offers('0041192103810',pg_temp.pack()) @> '[{"id":"price-b","linked":true,"dollars":5}]' then raise exception 'reorder or price refresh'; end if;
end $$;
reset role;
-- A second confirmed package is eligible for the same saved offer.
update recipe_lab_private.operational_records set payload=jsonb_set(payload::jsonb,'{products,0021130008155}',
  payload::jsonb#>'{products,0041192103810}')::text where record_key='recipe-lab.pantry-products.v1';
insert into public.household_settings(scope_id,record_key,payload)
select h.id,r.record_key,r.payload from public.households h cross join public.household_settings r
where h.owner_id='00000000-0000-4000-8000-000000000002' and h.is_personal and r.record_key='recipe-lab.local-prices.v1';
set local role authenticated;
do $$ declare candidate jsonb; prior jsonb; response jsonb; begin
  candidate:=public.recipe_lab_pantry_offers('0021130008155',pg_temp.pack())->1;
  if candidate->>'previousRevision' is null or candidate->>'linked'<>'false' then raise exception 'Missing explicit replacement'; end if;
  prior:=candidate->'identity' || jsonb_build_object('previousRevision',candidate->'previousRevision');
  begin perform public.recipe_lab_pantry_offers('0021130008155',pg_temp.pack(),'link','price-b',candidate->'identity');
    raise exception 'silent rebind'; exception when serialization_failure then null; end;
  perform pg_temp.actor(2);
  begin perform public.recipe_lab_pantry_offers('0021130008155',pg_temp.pack(),'replace','price-b',prior);
    raise exception 'foreign account'; exception when serialization_failure then null; end;
  perform pg_temp.actor(1);
  response:=public.recipe_lab_pantry_offers('0021130008155',pg_temp.pack(),'replace','price-b',prior);
  if not response @> '[{"id":"price-b","linked":true}]' then raise exception 'replacement failed'; end if;
  begin perform public.recipe_lab_pantry_offers('0041192103810',pg_temp.pack(),'replace','price-b',prior);
    raise exception 'stale confirmation'; exception when serialization_failure then null; end;
  perform set_config('test.linkrevision',(public.recipe_lab_pantry_offers('0041192103810',pg_temp.pack())->1->>'previousRevision'),true);
end $$;
reset role;
-- A link in a different workspace cannot be discovered or moved even with its token.
update recipe_lab_private.pantry_offer_links set workspace_id=gen_random_uuid();
set local role authenticated;
do $$ declare candidate jsonb:=public.recipe_lab_pantry_offers('0041192103810',pg_temp.pack())->1; begin
 if candidate->>'previousRevision' is not null then raise exception 'foreign workspace exposed'; end if;
 begin perform public.recipe_lab_pantry_offers('0041192103810',pg_temp.pack(),'replace','price-b',
   candidate->'identity' || jsonb_build_object('previousRevision',current_setting('test.linkrevision')));
   raise exception 'foreign workspace replacement'; exception when serialization_failure then null; end;
end $$;
reset role;
update public.household_settings set payload='[]' where record_key='recipe-lab.local-prices.v1';
set local role authenticated;
do $$ begin
 if public.recipe_lab_pantry_offers('0041192103810',pg_temp.pack()) <> '[]' then raise exception 'missing price'; end if;
end $$;
reset role;
update recipe_lab_private.operational_workspace set first_active=false;
set local role authenticated;
do $$ begin
 begin perform public.recipe_lab_pantry_offers('0041192103810',pg_temp.pack()); raise exception 'revoked'; exception when insufficient_privilege then null; end;
end $$;
rollback;
