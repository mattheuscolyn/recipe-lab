\set ON_ERROR_STOP on
begin;

insert into recipe_lab_private.owner_enrollment(email)
values ('feedback-first@example.test'), ('feedback-second@example.test'), ('feedback-third@example.test');
insert into auth.users(id,email,email_confirmed_at)
values ('00000000-0000-4000-8000-000000000101','feedback-first@example.test',now()),
       ('00000000-0000-4000-8000-000000000102','feedback-second@example.test',null),
       ('00000000-0000-4000-8000-000000000103','feedback-third@example.test',now());

create function pg_temp.feedback_recipe(id uuid, rev text, source text)
returns jsonb language sql as $$
  select jsonb_build_object('personalRecipeId', id, 'activeRevisionId', rev, 'revisions',
    jsonb_build_array(jsonb_build_object('recipe', jsonb_build_object(
      'identity', jsonb_build_object('recipeId',id,'revisionId',rev,'title','Sample recipe'),
      'source',jsonb_build_object('canonicalUrl',source)))));
$$;

create function pg_temp.save_feedback_library(actor uuid, recipes jsonb)
returns void language plpgsql as $$
declare kitchen uuid;
declare record_name text := 'recipe-lab.personal-recipes.v1';
begin
  select id into strict kitchen from public.recipe_lab_households() where is_personal;
  perform public.recipe_lab_commit(actor, kitchen, jsonb_build_array(jsonb_build_object(
    'key',record_name,'before',public.recipe_lab_read(actor,kitchen)->>record_name,
    'after',jsonb_build_object('recipes',recipes)::text)));
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000101',true);
select pg_temp.save_feedback_library('00000000-0000-4000-8000-000000000101',jsonb_build_array(
  pg_temp.feedback_recipe('00000000-0000-4000-8000-000000000201','first-1','https://cooking.nytimes.com/recipes/12345-first-name?tracking=1'),
  pg_temp.feedback_recipe('00000000-0000-4000-8000-000000000211','private-1','https://example.test/recipe?id=1')));

reset role;
insert into public.recipe_notes (scope_id, record_key, payload) values (
  '00000000-0000-4000-8000-000000000101','recipe-lab.personal-recipe-notes.v1',
  '{"00000000-0000-4000-8000-000000000201":{"rating":5,"reaction":"First account legacy note"}}'
);
insert into recipe_lab_private.feedback_members (slot, display_name, user_id, reserved_email)
values (1,'First','00000000-0000-4000-8000-000000000101',null),
       (2,'Second',null,'feedback-second@example.test');

set local role authenticated;
do $$
declare view jsonb := public.recipe_lab_feedback('00000000-0000-4000-8000-000000000201');
begin
  if (view->>'shared')::boolean or jsonb_array_length(view->'people') <> 1
    or view#>>'{people,0,stars}' is distinct from '5'
    or view#>>'{notes,0,body}' is distinct from 'First account legacy note'
    or view#>>'{notes,0,createdAt}' is not null
    then raise exception 'Legacy ownership, rating, date, or private state was lost'; end if;
end $$;
select public.recipe_lab_save_feedback('00000000-0000-4000-8000-000000000211','add',body => 'Keep this private');

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000102',true);
do $$
begin
  if public.recipe_lab_feedback('00000000-0000-4000-8000-000000000201') is not null
    then raise exception 'An unverified user saw feedback'; end if;
end $$;
reset role;
update auth.users set email_confirmed_at = now() where id='00000000-0000-4000-8000-000000000102';
set local role authenticated;
select pg_temp.save_feedback_library('00000000-0000-4000-8000-000000000102',jsonb_build_array(
  pg_temp.feedback_recipe('00000000-0000-4000-8000-000000000202','second-1','https://cooking.nytimes.com/recipes/12345-other-slug'),
  pg_temp.feedback_recipe('00000000-0000-4000-8000-000000000212','private-2','https://example.test/recipe?id=2')));
select public.recipe_lab_save_feedback('00000000-0000-4000-8000-000000000202','rating',stars => 4::smallint);
select public.recipe_lab_save_feedback('00000000-0000-4000-8000-000000000202','add',body => 'Second account note');

do $$
declare
  target constant uuid := '00000000-0000-4000-8000-000000000202';
  view jsonb := public.recipe_lab_feedback(target);
  other_note jsonb := view#>'{notes,1}';
  own_note jsonb := view#>'{notes,0}';
  own_rating uuid := (view#>>'{people,1,version}')::uuid;
begin
  if not (view->>'shared')::boolean or view#>>'{people,0,stars}' is distinct from '5'
    or view#>>'{people,1,stars}' is distinct from '4'
    or jsonb_array_length(view->'notes') <> 2
    or other_note->>'author' is distinct from 'First'
    or own_note->>'author' is distinct from 'Second'
    or own_note->>'createdAt' is null then raise exception 'Named ratings or combined notes missing'; end if;
  if (public.recipe_lab_feedback('00000000-0000-4000-8000-000000000212')->>'shared')::boolean
    or public.recipe_lab_feedback('00000000-0000-4000-8000-000000000211') is not null
    then raise exception 'Private recipes with equal titles were linked'; end if;
  begin
    perform public.recipe_lab_save_feedback(target,'edit',gen_random_uuid(),note_id => (other_note->>'id')::uuid,body => 'Modified');
    raise exception 'Second user edited First user note';
  exception when serialization_failure then null;
  end;
  begin
    perform public.recipe_lab_save_feedback(target,'delete',gen_random_uuid(),note_id => (other_note->>'id')::uuid);
    raise exception 'Second user deleted First user note';
  exception when serialization_failure then null;
  end;
  begin
    perform public.recipe_lab_save_feedback('00000000-0000-4000-8000-000000000201','rating',stars => 1::smallint);
    raise exception 'Second account wrote against the First account recipe';
  exception when insufficient_privilege then null;
  end;
  perform public.recipe_lab_save_feedback(target,'edit',(own_note->>'version')::uuid,note_id => (own_note->>'id')::uuid,body => 'Second account edited note');
  begin
    perform public.recipe_lab_save_feedback(target,'edit',(own_note->>'version')::uuid,note_id => (own_note->>'id')::uuid,body => 'Stale edit');
    raise exception 'Stale edit overwrote a saved one';
  exception when serialization_failure then null;
  end;
  perform public.recipe_lab_save_feedback(target,'rating',own_rating,3::smallint);
  if public.recipe_lab_feedback_ratings()->>target::text is distinct from '4'
    then raise exception 'Planner did not consider both users equally'; end if;
  view := public.recipe_lab_feedback(target);
  if view#>>'{notes,0,body}' is distinct from 'Second account edited note' then raise exception 'Own note edit missing'; end if;
  perform public.recipe_lab_save_feedback(target,'delete',(view#>>'{notes,0,version}')::uuid,note_id => (own_note->>'id')::uuid);
  perform public.recipe_lab_save_feedback(target,'rating',(view#>>'{people,1,version}')::uuid);
end $$;

select pg_temp.save_feedback_library('00000000-0000-4000-8000-000000000102',jsonb_build_array(
  pg_temp.feedback_recipe('00000000-0000-4000-8000-000000000202','second-2','https://example.test/revised')));

do $$
declare view jsonb := public.recipe_lab_feedback('00000000-0000-4000-8000-000000000202');
begin
  if view#>>'{people,0,stars}' is distinct from '5' or view#>>'{people,1,stars}' is not null
    or jsonb_array_length(view->'notes') <> 1 or view#>>'{notes,0,body}' is distinct from 'First account legacy note'
    then raise exception 'Revision or clearing own feedback affected peer feedback'; end if;
  if exists (select 1 from public.recipe_lab_records where record_key = 'recipe-lab.personal-recipe-notes.v1')
    then raise exception 'First user kitchen data crossed into Second user kitchen'; end if;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000101',true);
do $$
declare view jsonb := public.recipe_lab_feedback('00000000-0000-4000-8000-000000000201');
begin
  if view#>>'{people,0,stars}' is distinct from '5' or view#>>'{people,1,stars}' is not null
    or jsonb_array_length(view->'notes') <> 1 then raise exception 'Both account views disagree'; end if;
  if exists (select 1 from public.recipe_revisions where recipe_id='00000000-0000-4000-8000-000000000202')
    then raise exception 'Peer recipe library became visible'; end if;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000103',true);
do $$
begin
  if not public.recipe_lab_access() or public.recipe_lab_feedback('00000000-0000-4000-8000-000000000201') is not null
    or public.recipe_lab_feedback_ratings() is not null then raise exception 'An unrelated approved account saw feedback'; end if;
  begin
    perform public.recipe_lab_save_feedback('00000000-0000-4000-8000-000000000201','add',body => 'Unrelated');
    raise exception 'An unrelated account wrote feedback';
  exception when insufficient_privilege then null;
  end;
  begin
    perform count(*) from recipe_lab_private.feedback_notes;
    raise exception 'An unrelated account read the backing table';
  exception when insufficient_privilege then null;
  end;
end $$;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000099',true);
do $$
begin
  if public.recipe_lab_feedback_ratings() is not null then raise exception 'An outsider saw ratings'; end if;
end $$;
rollback;
