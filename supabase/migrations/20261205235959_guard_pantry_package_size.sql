-- A refreshed pre-package-size client strips unknown JSON fields when editing stock.
-- Reject the entire transaction. An explicit JSON null from a newer client clears a size.
create function recipe_lab_private.guard_pantry_package_size() returns trigger
language plpgsql security invoker set search_path='' as $$
declare products jsonb;
begin
  if old.record_key <> 'recipe-lab.pantry-products.v1' then
    if tg_op='DELETE' then return old; end if;
    return new;
  end if;
  if tg_op='UPDATE' then products := new.payload::jsonb->'products'; end if;
  if exists (
    select 1 from jsonb_each(old.payload::jsonb->'products') p
    where jsonb_typeof(p.value->'packageSize')='object'
      and not coalesce((products->p.key) ? 'packageSize',false)
  ) then
    raise exception using errcode='40001',message='Reload the latest Recipe Lab app before editing pantry stock.';
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function recipe_lab_private.guard_pantry_package_size() from public,anon,authenticated;
create trigger guard_pantry_package_size before update or delete on public.pantry_product_metadata
for each row execute function recipe_lab_private.guard_pantry_package_size();
create trigger guard_pantry_package_size before update or delete on recipe_lab_private.operational_records
for each row when (old.record_key='recipe-lab.pantry-products.v1')
execute function recipe_lab_private.guard_pantry_package_size();
