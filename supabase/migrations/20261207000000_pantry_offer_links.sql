-- Optional account-private display links. No business records or existing RPCs change.
create table recipe_lab_private.pantry_offer_links (
  account_id uuid not null,
  workspace_id uuid not null,
  offer_id text not null,
  gtin text not null,
  identity_snapshot jsonb not null,
  revision uuid not null default gen_random_uuid(),
  primary key (account_id, workspace_id, offer_id)
);
alter table recipe_lab_private.pantry_offer_links enable row level security;
revoke all on recipe_lab_private.pantry_offer_links from public, anon, authenticated;

create function recipe_lab_private.pantry_offers(
  barcode text, expected_product jsonb, action text, selected_id text, expected_offer jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid(); scope uuid := recipe_lab_private.operational_scope();
  canonical text; product jsonb; book jsonb; entry record; identity_data jsonb;
  prior_revision uuid;
  result jsonb := '[]'; linked boolean; handled boolean := false;
begin
  if actor is null or scope is null then raise insufficient_privilege; end if;
  if barcode is null or barcode !~ '^([0-9]{8}|[0-9]{12,14})$' then raise invalid_parameter_value; end if;
  canonical := lpad(barcode,14,'0');
  if (select sum(substr(canonical,i,1)::int * case when i%2=1 then 3 else 1 end)
      from generate_series(1,14) i) % 10 <> 0 then raise invalid_parameter_value; end if;
  if action is null or action not in ('list','link','unlink','replace') then raise invalid_parameter_value; end if;

  -- Preserve existing catalog keys. Equivalent duplicate entries are ambiguous.
  select case when count(*)=1 then (jsonb_agg(p.value))->0 end into product
    from recipe_lab_private.operational_records r
    cross join lateral jsonb_each(r.payload::jsonb->'products') p
    where r.workspace=scope and r.audience=scope and r.record_key='recipe-lab.pantry-products.v1'
      and p.key ~ '^([0-9]{8}|[0-9]{12,14})$' and lpad(p.key,14,'0')=canonical;
  if product is null or expected_product is distinct from jsonb_build_object(
    'ingredientId',product->'ingredientId','variantId',product->'variantId','packageSize',product->'packageSize')
    or jsonb_typeof(product#>'{packageSize,amount}') is distinct from 'number'
    or (product#>'{packageSize,amount}') <= '0'::jsonb then
    if action='list' then return result; end if;
    raise serialization_failure;
  end if;

  select r.payload::jsonb into book from public.household_settings r
    join public.households h on h.id=r.scope_id
    where h.owner_id=actor and h.is_personal and r.record_key='recipe-lab.local-prices.v1';
  for entry in
    select row_data from (select v row_data, count(*) over(partition by v->>'id') copies
      from jsonb_array_elements(book) v) saved
    where copies=1 and jsonb_typeof(row_data->'id')='string' and length(row_data->>'id') between 1 and 200
      and row_data->>'id' !~ '^(legacy|sample|reference)-'
      and row_data->>'source' in ('observed','imported') and coalesce(row_data->'available','true')='true'
      and row_data->>'ingredientId'=product->>'ingredientId' and row_data->>'variantId'=product->>'variantId'
      and row_data->'amount'=product#>'{packageSize,amount}' and row_data->>'unit'=product#>>'{packageSize,unit}'
      and coalesce(row_data->'archived','false')='false' and not (row_data ? 'conversionNote') and jsonb_typeof(row_data->'dollars')='number'
      and row_data->'dollars' >= '0'::jsonb
      and nullif(btrim(row_data->>'product'),'') is not null and nullif(btrim(row_data->>'retailer'),'') is not null
    order by row_data->>'retailer',row_data->>'product',row_data->>'id'
  loop
    identity_data := expected_product || jsonb_build_object('product',entry.row_data->'product','retailer',entry.row_data->'retailer');
    if selected_id=entry.row_data->>'id' and action<>'list' then
      if (expected_offer - 'previousRevision') is distinct from identity_data then raise serialization_failure; end if;
      if action='link' then
        insert into recipe_lab_private.pantry_offer_links(account_id,workspace_id,offer_id,gtin,identity_snapshot)
        values(actor,scope,selected_id,canonical,identity_data) on conflict do nothing;
        if not found and not exists(select 1 from recipe_lab_private.pantry_offer_links
          where account_id=actor and workspace_id=scope and offer_id=selected_id
            and gtin=canonical and identity_snapshot=identity_data) then raise serialization_failure; end if;
      elsif action='replace' then
        update recipe_lab_private.pantry_offer_links set gtin=canonical,identity_snapshot=identity_data,revision=gen_random_uuid()
        where account_id=actor and workspace_id=scope and offer_id=selected_id
          and revision::text=expected_offer->>'previousRevision' and (gtin<>canonical or identity_snapshot<>identity_data);
        if not found then raise serialization_failure; end if;
      else
        delete from recipe_lab_private.pantry_offer_links where account_id=actor and workspace_id=scope
          and offer_id=selected_id and gtin=canonical and identity_snapshot=identity_data;
      end if;
      handled := true;
    end if;
    select exists(select 1 from recipe_lab_private.pantry_offer_links where account_id=actor and workspace_id=scope
      and offer_id=entry.row_data->>'id' and gtin=canonical and identity_snapshot=identity_data) into linked;
    select revision into prior_revision from recipe_lab_private.pantry_offer_links
      where account_id=actor and workspace_id=scope and offer_id=entry.row_data->>'id' and not linked;
    result := result || jsonb_build_array(jsonb_build_object('id',entry.row_data->>'id','identity',identity_data,
      'dollars',entry.row_data->'dollars','linked',linked,'previousRevision',prior_revision));
  end loop;
  if action<>'list' and not handled then raise serialization_failure; end if;
  return result;
end $$;
create function public.recipe_lab_pantry_offers(barcode text, expected_product jsonb, action text default 'list',
  selected_id text default null, expected_offer jsonb default null) returns jsonb
language sql security invoker set search_path='' as $$
 select recipe_lab_private.pantry_offers(barcode,expected_product,action,selected_id,expected_offer);
$$;
revoke all on function recipe_lab_private.pantry_offers(text,jsonb,text,text,jsonb),
  public.recipe_lab_pantry_offers(text,jsonb,text,text,jsonb) from public,anon,authenticated;
grant execute on function recipe_lab_private.pantry_offers(text,jsonb,text,text,jsonb),
  public.recipe_lab_pantry_offers(text,jsonb,text,text,jsonb) to authenticated;
