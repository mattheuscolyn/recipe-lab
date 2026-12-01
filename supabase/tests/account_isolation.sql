\set ON_ERROR_STOP on
begin;
insert into auth.users values
  ('10000000-0000-4000-8000-000000000001'), ('10000000-0000-4000-8000-000000000002'), ('10000000-0000-4000-8000-000000000003');

set local role anon;
do $$
begin
  perform public.recipe_lab_households();
  raise exception 'Anonymous RPC unexpectedly granted';
exception when insufficient_privilege then null;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
select set_config('test.owner_household', id::text, true) from public.recipe_lab_households();
select public.recipe_lab_commit(
  auth.uid(), current_setting('test.owner_household')::uuid,
  jsonb_build_array(
    jsonb_build_object('key', 'recipe-lab.weekly-operations.v1', 'before', null, 'after', '{"pantry":[{"id":"lentils","quantity":8}]}'),
    jsonb_build_object('key', 'recipe-lab.personal.v3.accepted-week', 'before', null, 'after', '{"week":"2026-12-07"}'),
    jsonb_build_object('key', 'recipe-lab.cloud-import.v1', 'before', null, 'after', '{"receipt":true}')
  ), true
);
select public.recipe_lab_commit(
  auth.uid(), current_setting('test.owner_household')::uuid,
  jsonb_build_array(jsonb_build_object('key', 'recipe-lab.personal-recipe-notes.v1', 'before', null, 'after',
    jsonb_build_object('00000000-0000-4000-8000-000000000001', jsonb_build_object(
      'reaction', 'Private preparation note', 'sharedRatings', jsonb_build_object(current_setting('test.owner_household'), 4)
    ))::text))
);
do $$
declare old_library text := '{"recipes":[{"revisions":[{"input":{"title":"Original"},"recipe":{"identity":{"recipeId":"00000000-0000-4000-8000-000000000001","revisionId":"revision-original"}}}]}]}';
begin
  perform public.recipe_lab_commit(auth.uid(), current_setting('test.owner_household')::uuid,
    jsonb_build_array(jsonb_build_object('key', 'recipe-lab.personal-recipes.v1', 'before', null, 'after', old_library)));
  if (select count(*) from public.recipe_revisions where revision_id = 'revision-original') <> 1 then
    raise exception 'The immutable revision was not stored separately';
  end if;
  begin
    perform public.recipe_lab_commit(auth.uid(), current_setting('test.owner_household')::uuid,
      jsonb_build_array(jsonb_build_object('key', 'recipe-lab.personal-recipes.v1', 'before', old_library, 'after', replace(old_library, 'Original', 'Rewritten'))));
    raise check_violation using message = 'Immutable revision was overwritten';
  exception when raise_exception then
    if sqlerrm <> 'An existing recipe revision is immutable' then raise; end if;
  end;
end $$;
select set_config('test.invite', public.recipe_lab_invite(current_setting('test.owner_household')::uuid)::text, true);

do $$
begin
  if not (public.recipe_lab_read(auth.uid(), current_setting('test.owner_household')::uuid) ? 'recipe-lab.cloud-import.v1') then
    raise exception 'Import did not round trip';
  end if;
  begin
    perform public.recipe_lab_commit(auth.uid(), current_setting('test.owner_household')::uuid,
      '[{"key":"recipe-lab.cloud-import.v1","before":"{\"receipt\":true}","after":"{\"receipt\":false}"}]', true);
    raise exception 'Import overwrote existing cloud data';
  exception when serialization_failure then null;
  end;
  begin
    update public.recipe_lab_records set payload = '{}';
    raise exception 'Direct write bypassed the commit function';
  exception when insufficient_privilege then null;
  end;
end $$;

select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002', true);
select set_config('test.other_household', id::text, true) from public.recipe_lab_households();
do $$
begin
  if exists (select 1 from public.recipe_lab_records) then raise exception 'Unrelated account could read workspace records'; end if;
  begin
    perform public.recipe_lab_read(auth.uid(), current_setting('test.owner_household')::uuid);
    raise exception 'Unrelated account read the shared workspace';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.recipe_lab_invite(current_setting('test.owner_household')::uuid);
    raise exception 'Nonowner generated an invitation';
  exception when insufficient_privilege then null;
  end;
end $$;
select public.recipe_lab_join(current_setting('test.invite')::uuid);

do $$
declare records jsonb;
begin
  records := public.recipe_lab_read(auth.uid(), current_setting('test.owner_household')::uuid);
  if not (records ? 'recipe-lab.personal.v3.accepted-week') or not (records ? 'recipe-lab.weekly-operations.v1')
    then raise exception 'Member did not receive shared plan and pantry'; end if;
  if records ? 'recipe-lab.personal-recipe-notes.v1' or records ? 'recipe-lab.cloud-import.v1'
    then raise exception 'Member received another account’s private data'; end if;
  if jsonb_array_length((records->>'recipe-lab.shared-ratings.read-only')::jsonb) <> 1
    then raise exception 'Shared rating was unavailable'; end if;
  begin
    insert into public.recipe_ratings(household_id, recipe_id, user_id, rating)
    values (current_setting('test.owner_household')::uuid, '00000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 1);
    raise exception 'Member impersonated another person’s rating';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.recipe_lab_commit('10000000-0000-4000-8000-000000000001', current_setting('test.owner_household')::uuid, '[]');
    raise exception 'Cross-account writes were not blocked';
  exception when insufficient_privilege then null;
  end;
end $$;
select public.recipe_lab_commit(auth.uid(), current_setting('test.owner_household')::uuid,
  '[{"key":"recipe-lab.personal.v3.accepted-week","before":"{\"week\":\"2026-12-07\"}","after":"{\"week\":\"2026-12-14\"}"}]');

select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000003', true);
do $$
begin
  begin
    perform public.recipe_lab_join(current_setting('test.invite')::uuid);
    raise check_violation using message = 'Invitation was reusable';
  exception when raise_exception then null;
  end;
  if exists(select 1 from public.recipe_lab_records) then raise exception 'Third account saw private data'; end if;
end $$;

select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001', true);
do $$
declare records jsonb;
begin
  records := public.recipe_lab_read(auth.uid(), current_setting('test.owner_household')::uuid);
  if (records->>'recipe-lab.personal.v3.accepted-week')::jsonb->>'week' <> '2026-12-14'
    then raise exception 'A second device did not see the committed shared week'; end if;
  begin
    perform public.recipe_lab_commit(auth.uid(), current_setting('test.owner_household')::uuid,
      '[{"key":"recipe-lab.weekly-operations.v1","before":"{\"pantry\":[{\"id\":\"lentils\",\"quantity\":8}]}","after":"{\"pantry\":[]}"},{"key":"recipe-lab.personal.v3.accepted-week","before":"{\"week\":\"2026-12-07\"}","after":"{\"week\":\"2026-12-21\"}"}]');
    raise exception 'A stale write overwrote the newer saved week';
  exception when serialization_failure then null;
  end;
  if (public.recipe_lab_read(auth.uid(), current_setting('test.owner_household')::uuid)->>'recipe-lab.weekly-operations.v1')::jsonb->'pantry'->0->>'quantity' <> '8'
    then raise exception 'Conflicting batch partially wrote pantry data'; end if;
end $$;
select public.recipe_lab_remove_member(current_setting('test.owner_household')::uuid, '10000000-0000-4000-8000-000000000002');
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002', true);
do $$
begin
  if exists (select 1 from public.recipe_lab_records) then raise exception 'Removed member retained data access'; end if;
end $$;
rollback;
