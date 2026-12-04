-- Keep scanner metadata outside the document rewritten by older pantry clients.
create table public.pantry_product_metadata partition of public.recipe_lab_records
  for values in ('recipe-lab.pantry-products.v1');
alter table public.pantry_product_metadata enable row level security;
revoke all on public.pantry_product_metadata from public, anon, authenticated;

-- An inactive account can retain a household membership. Do not expose this key to it.
create policy active_pantry_product_reader on public.recipe_lab_records as restrictive
for select to authenticated using (
  record_key <> 'recipe-lab.pantry-products.v1' or (select recipe_lab_private.is_approved())
);
