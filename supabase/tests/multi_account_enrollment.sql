\set ON_ERROR_STOP on
begin;

-- Both emails must stay pending independently until their owners verify.
insert into recipe_lab_private.owner_enrollment(email)
values ('first-account@recipe-lab.invalid'), ('second-account@recipe-lab.invalid');
insert into auth.users(id,email)
values ('00000000-0000-4000-8000-000000000101','first-account@recipe-lab.invalid'),
       ('00000000-0000-4000-8000-000000000102','second-account@recipe-lab.invalid');

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000101',true);
do $$
begin
  if public.recipe_lab_access() then raise exception 'First unverified account had access'; end if;
end $$;
reset role;

update auth.users set email_confirmed_at=now()
where id='00000000-0000-4000-8000-000000000101';
do $$
begin
  if not exists (select 1 from recipe_lab_private.approved_accounts
                 where user_id='00000000-0000-4000-8000-000000000101')
    then raise exception 'First verified account was not approved'; end if;
  if not exists (select 1 from recipe_lab_private.owner_enrollment
                 where email='second-account@recipe-lab.invalid')
    then raise exception 'First confirmation consumed second reservation'; end if;
end $$;

update auth.users set email_confirmed_at=now()
where id='00000000-0000-4000-8000-000000000102';
do $$
begin
  if (select count(*) from recipe_lab_private.approved_accounts) <> 2
    then raise exception 'Second verified account was not approved'; end if;
  if exists (select 1 from recipe_lab_private.owner_enrollment)
    then raise exception 'Consumed test reservations still present'; end if;
  begin
    insert into auth.users(id,email,email_confirmed_at)
    values ('00000000-0000-4000-8000-000000000103','unreserved@recipe-lab.invalid',now());
    raise exception 'Unreserved account was allowed to sign up';
  exception when insufficient_privilege then null;
  end;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000101',true);
do $$
begin
  if not public.recipe_lab_access() then raise exception 'First approved account denied'; end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000102',true);
do $$
begin
  if not public.recipe_lab_access() then raise exception 'Second approved account denied'; end if;
end $$;
rollback;
