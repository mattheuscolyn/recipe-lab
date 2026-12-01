\set ON_ERROR_STOP on
begin;

do $$
begin
  begin
    insert into auth.users(id,email,email_confirmed_at) values ('10000000-0000-4000-8000-000000000088', 'public@example.test', now());
    raise exception 'Public signup unexpectedly succeeded';
  exception when insufficient_privilege then null;
  end;
end $$;

insert into recipe_lab_private.owner_enrollment(email) values ('owner@example.test');
insert into auth.users(id,email) values ('10000000-0000-4000-8000-000000000010', 'Owner@example.test');
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000010', true);
do $$
begin
  if public.recipe_lab_access() then raise exception 'Unconfirmed owner unexpectedly approved'; end if;
end $$;
reset role;
update auth.users set email_confirmed_at=now() where id='10000000-0000-4000-8000-000000000010';
do $$
begin
  if exists(select 1 from recipe_lab_private.owner_enrollment) then raise exception 'Enrollment can be reused'; end if;
end $$;

set local role authenticated;
select set_config('test.owner_household', id::text, true) from public.recipe_lab_households();
select set_config('test.recipe_photo_path', current_setting('test.owner_household') || '/10000000-0000-4000-8000-000000000011/10000000-0000-4000-8000-000000000012.jpg', true);
do $$
begin
  if not public.recipe_lab_access() then raise exception 'Verified owner was not approved'; end if;
  if public.recipe_lab_read(auth.uid(),current_setting('test.owner_household')::uuid) ? 'recipe-lab.personal-recipes.v1'
    then raise exception 'New kitchen contains a recipe library'; end if;
  begin
    perform public.recipe_lab_join(gen_random_uuid());
    raise exception 'Household invitations are still callable';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.recipe_lab_commit(auth.uid(),current_setting('test.owner_household')::uuid,'[]',true);
    raise exception 'Legacy migration is still callable';
  exception when insufficient_privilege then null;
  end;
end $$;
insert into storage.objects values ('recipe-photos', current_setting('test.recipe_photo_path'));
select public.recipe_lab_commit(auth.uid(), current_setting('test.owner_household')::uuid,
  jsonb_build_array(jsonb_build_object('key', 'recipe-lab.recipe-photos.v1', 'before', null, 'after',
    jsonb_build_object('10000000-0000-4000-8000-000000000011', jsonb_build_object('path',current_setting('test.recipe_photo_path'),'attribution','Test owner photo'))::text)));

-- A distinct authenticated request with the same Auth subject sees the uploaded object and its metadata.
reset role;
set local role authenticated;
do $$
begin
  if not exists (select 1 from storage.objects where name=current_setting('test.recipe_photo_path')) then raise exception 'Owner could not load photo on a new request'; end if;
  if not (public.recipe_lab_read(auth.uid(),current_setting('test.owner_household')::uuid) ? 'recipe-lab.recipe-photos.v1') then raise exception 'Cloud record omitted primary photo'; end if;
end $$;

-- Give an unapproved account stale membership to prove authorization overrides membership.
reset role;
insert into public.household_members(household_id,user_id) values (current_setting('test.owner_household')::uuid,'10000000-0000-4000-8000-000000000099');
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000099', true);
do $$
begin
  if public.recipe_lab_access() then raise exception 'Unapproved account was authorized'; end if;
  if exists (select 1 from public.recipe_lab_records) or exists (select 1 from storage.objects) then raise exception 'Unapproved account could read data or photos'; end if;
  begin
    perform public.recipe_lab_read(auth.uid(),current_setting('test.owner_household')::uuid);
    raise exception 'Unapproved account called read';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.recipe_lab_households();
    raise exception 'Unapproved account could bootstrap a kitchen';
  exception when insufficient_privilege then null;
  end;
  begin
    perform recipe_lab_private.commit_unchecked(auth.uid(),current_setting('test.owner_household')::uuid,'[]',false);
    raise exception 'Unauthenticated save guard can be bypassed';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into storage.objects values ('recipe-photos',replace(current_setting('test.recipe_photo_path'),'.jpg','.png'));
    raise exception 'Unapproved account uploaded a photo';
  exception when insufficient_privilege then null;
  end;
end $$;
set local role anon;
do $$
begin
  if exists (select 1 from storage.objects) then raise exception 'Anonymous user viewed private photos'; end if;
  begin
    perform public.recipe_lab_access();
    raise exception 'Anonymous user called Auth-only function';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
