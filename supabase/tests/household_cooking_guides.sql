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
insert into public.recipe_revisions(household_id,recipe_id,revision_id,snapshot)
select household_id,'99999999-0000-4000-8000-000000000001','revision-fixture',
'{"recipe":{"source":{"rights":{"factualMetadataUse":"private-household","methodTextUse":"independent-summary-only"}}}}'
from recipe_lab_private.shared_recipe_catalog;
insert into recipe_lab_private.household_cooking_guides
select w.id,c.household_id,'99999999-0000-4000-8000-000000000001','revision-fixture',true,true,
'{"steps":[{"instruction":"Synthetic kitchen test marker"}],"evidence":[],"equipment":[]}'::jsonb
from recipe_lab_private.operational_workspace w cross join recipe_lab_private.shared_recipe_catalog c;
do $$ declare wrapper regprocedure := 'public.recipe_lab_cooking_guide(uuid,text)'::regprocedure;
 helper regprocedure := 'recipe_lab_private.cooking_guide(uuid,text)'::regprocedure;
begin
 if (select prosecdef from pg_proc where oid=wrapper) or not (select prosecdef from pg_proc where oid=helper)
 or has_function_privilege('anon',helper,'execute') or has_function_privilege('anon',wrapper,'execute')
 or not has_function_privilege('authenticated',helper,'execute') or not has_function_privilege('authenticated',wrapper,'execute')
 then raise exception 'guide RPC privilege boundary'; end if;
end $$;
set local role authenticated;
do $$ declare id uuid:='99999999-0000-4000-8000-000000000001'; n int; begin
 for n in 1..2 loop
  perform pg_temp.actor(n);
  if public.recipe_lab_cooking_guide(id,'revision-fixture')#>>'{steps,0,instruction}' is distinct from 'Synthetic kitchen test marker' then raise exception 'member read'; end if;
  if public.recipe_lab_cooking_guide(id,'revision-old') is not null then raise exception 'wrong revision'; end if;
 end loop;
 begin
  insert into recipe_lab_private.household_cooking_guides default values;
  raise exception 'member could write a guide';
 exception when insufficient_privilege then null; end;
 perform pg_temp.actor(3);
 if public.recipe_lab_cooking_guide(id,'revision-fixture') is not null then raise exception 'outsider read'; end if;
 if has_function_privilege('anon','public.recipe_lab_cooking_guide(uuid,text)','execute')
 or has_table_privilege('authenticated','recipe_lab_private.household_cooking_guides','select,insert,update,delete') then raise exception 'unexpected grants'; end if;
end $$;
reset role;
update recipe_lab_private.operational_workspace set second_active=false;
set local role authenticated;
select pg_temp.actor(2);
do $$ begin
 if public.recipe_lab_cooking_guide('99999999-0000-4000-8000-000000000001','revision-fixture') is not null then raise exception 'revocation'; end if;
end $$;
reset role;
set local role anon;
do $$ begin
 begin
  perform public.recipe_lab_cooking_guide('99999999-0000-4000-8000-000000000001','revision-fixture');
  raise exception 'anonymous RPC succeeded';
 exception when insufficient_privilege then null; end;
end $$;
rollback;
