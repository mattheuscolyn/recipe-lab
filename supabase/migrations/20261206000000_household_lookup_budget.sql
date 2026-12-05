-- One shared slot per household. No barcode, account, or request history is retained.
create table recipe_lab_private.lookup_budget (
  workspace uuid primary key references recipe_lab_private.operational_workspace(id),
  next_at timestamptz not null
);
alter table recipe_lab_private.lookup_budget enable row level security;
revoke all on recipe_lab_private.lookup_budget from public, anon, authenticated;

create function recipe_lab_private.reserve_lookup() returns boolean
language plpgsql security definer set search_path='' as $$
declare scope uuid := recipe_lab_private.operational_scope();
begin
  if scope is null then raise insufficient_privilege; end if;
  insert into recipe_lab_private.lookup_budget as b(workspace,next_at)
    values(scope,clock_timestamp()+interval '7 seconds')
    on conflict(workspace) do update set next_at=clock_timestamp()+interval '7 seconds'
    where b.next_at <= clock_timestamp();
  return found;
end;
$$;
create function public.recipe_lab_reserve_lookup() returns boolean
language sql security invoker set search_path='' as $$
  select recipe_lab_private.reserve_lookup();
$$;
revoke all on function recipe_lab_private.reserve_lookup(), public.recipe_lab_reserve_lookup() from public,anon,authenticated;
grant execute on function recipe_lab_private.reserve_lookup(), public.recipe_lab_reserve_lookup() to authenticated;
