-- Allow multiple individually verified accounts to join the private Recipe Lab.
-- Existing approvals remain tied to immutable Supabase Auth user IDs.
alter table recipe_lab_private.owner_enrollment
  drop constraint owner_enrollment_pkey;
alter table recipe_lab_private.owner_enrollment
  drop constraint owner_enrollment_singleton_check;
alter table recipe_lab_private.owner_enrollment
  drop column singleton;
alter table recipe_lab_private.owner_enrollment
  add constraint owner_enrollment_pkey primary key (email);

-- Each reserved email can be consumed independently after verification.
create or replace function recipe_lab_private.confirm_owner()
returns trigger language plpgsql security definer set search_path = '' as $$
declare reserved_email text;
begin
  if new.email_confirmed_at is null or coalesce(new.is_anonymous, false) then
    return new;
  end if;
  delete from recipe_lab_private.owner_enrollment
  where email = lower(btrim(new.email))
  returning email into reserved_email;
  if reserved_email is not null then
    insert into recipe_lab_private.approved_accounts(user_id)
    values (new.id) on conflict do nothing;
  end if;
  return new;
end;
$$;

revoke all on function recipe_lab_private.confirm_owner() from public, anon, authenticated;
