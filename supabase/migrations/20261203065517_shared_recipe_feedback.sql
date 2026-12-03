-- Feedback membership is independent of kitchens. Enrollment is configured privately.
create table recipe_lab_private.feedback_members (
  slot smallint primary key check (slot in (1, 2)),
  display_name text not null,
  user_id uuid unique references auth.users(id) on delete cascade,
  reserved_email text unique references recipe_lab_private.owner_enrollment(email) deferrable initially deferred,
  check (num_nonnulls(user_id, reserved_email) = 1)
);

create table recipe_lab_private.feedback_matches (
  first_recipe uuid primary key,
  second_recipe uuid unique not null,
  canonical_source text not null
);

create table recipe_lab_private.feedback_ratings (
  user_id uuid not null references auth.users(id) on delete cascade,
  recipe_id uuid not null,
  stars smallint check (stars between 1 and 5),
  version uuid not null default gen_random_uuid(),
  primary key (user_id, recipe_id)
);

create table recipe_lab_private.feedback_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  recipe_id uuid not null,
  body text not null check (length(btrim(body)) between 1 and 1500),
  created_at timestamptz default now(),
  updated_at timestamptz,
  version uuid not null default gen_random_uuid()
);
create index feedback_notes_recipe on recipe_lab_private.feedback_notes (user_id, recipe_id);

alter table recipe_lab_private.feedback_members enable row level security;
alter table recipe_lab_private.feedback_matches enable row level security;
alter table recipe_lab_private.feedback_ratings enable row level security;
alter table recipe_lab_private.feedback_notes enable row level security;
revoke all on recipe_lab_private.feedback_members, recipe_lab_private.feedback_matches,
  recipe_lab_private.feedback_ratings, recipe_lab_private.feedback_notes from public, anon, authenticated;

create function recipe_lab_private.feedback_source(url text)
returns text language sql immutable set search_path = '' as $$
  select case
    when url ~* '^https?://cooking[.]nytimes[.]com/recipes/[0-9]+([-/?#]|$)'
      then 'nyt:' || substring(lower(url) from '/recipes/([0-9]+)')
    when url ~* '^https?://[a-z0-9.-]+/[^?#]+'
        and lower(split_part(split_part(url, '/', 3), ':', 1)) <> 'local.recipe-lab.invalid'
      then regexp_replace(
        lower(split_part(url, '/', 3)) || '/' ||
        regexp_replace(substring(url from '(?i)^https?://[^/]+/(.*)$'), '#.*$', ''),
        '/+$', '')
  end;
$$;

create function recipe_lab_private.refresh_feedback_matches()
returns void language sql set search_path = '' as $$
  with recipes as (
    select m.slot, (entry->>'personalRecipeId')::uuid as id,
      recipe_lab_private.feedback_source(coalesce(revision#>>'{recipe,source,canonicalUrl}', revision#>>'{input,sourceUrl}')) as source
    from recipe_lab_private.feedback_members m
    join recipe_lab_private.approved_accounts a on a.user_id = m.user_id
    join public.households h on h.owner_id = m.user_id and h.is_personal
    join public.recipe_lab_records r on r.scope_id = h.id and r.record_key = 'recipe-lab.personal-recipes.v1'
    cross join lateral jsonb_array_elements(r.payload::jsonb->'recipes') entry
    cross join lateral jsonb_array_elements(entry->'revisions') revision
    where revision#>>'{recipe,identity,revisionId}' = entry->>'activeRevisionId'
  ), unique_recipes as (
    select slot, source, (array_agg(id))[1] as id from recipes
    where source is not null
    group by slot, source having count(*) = 1
  )
  insert into recipe_lab_private.feedback_matches (first_recipe, second_recipe, canonical_source)
  select first.id, second.id, first.source
  from unique_recipes first join unique_recipes second on second.source = first.source
  where first.slot = 1 and second.slot = 2
  on conflict do nothing;
$$;

create function recipe_lab_private.feedback_library_changed()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    select 1 from public.households h join recipe_lab_private.feedback_members m on m.user_id = h.owner_id
    where h.id = new.scope_id and h.is_personal
  ) then
    perform pg_advisory_xact_lock(hashtextextended('recipe-lab feedback matches', 0));
    perform recipe_lab_private.refresh_feedback_matches();
  end if;
  return new;
end;
$$;

create trigger refresh_feedback_after_library_write
after insert or update on public.recipes
for each row when (new.record_key = 'recipe-lab.personal-recipes.v1')
execute function recipe_lab_private.feedback_library_changed();

create function recipe_lab_private.migrate_feedback_for(author uuid)
returns void language plpgsql set search_path = '' as $$
begin
  insert into recipe_lab_private.feedback_ratings (user_id, recipe_id, stars)
  select author, key::uuid, (value->>'rating')::smallint
  from public.recipe_notes n cross join lateral jsonb_each(n.payload::jsonb)
  where n.scope_id = author and value->>'rating' ~ '^[1-5]$'
  on conflict do nothing;

  insert into recipe_lab_private.feedback_ratings (user_id, recipe_id, stars)
  select author, r.recipe_id, r.rating from public.recipe_ratings r
  join public.households h on h.id = r.household_id and h.owner_id = author and h.is_personal
  where r.user_id = author on conflict do nothing;

  -- The legacy note format has no authored timestamp. Leave dates unknown.
  insert into recipe_lab_private.feedback_notes (id, user_id, recipe_id, body, created_at)
  select md5(author::text || key || field)::uuid, author, key::uuid, value->>field, null
  from public.recipe_notes n cross join lateral jsonb_each(n.payload::jsonb)
  cross join unnest(array['reaction', 'substitutions', 'preparation', 'handling']) f(field)
  where n.scope_id = author and length(btrim(value->>field)) between 1 and 1500
  on conflict do nothing;
end;
$$;

create function recipe_lab_private.feedback_member_bound()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.user_id is not null then
    if not exists (select 1 from recipe_lab_private.approved_accounts a where a.user_id = new.user_id)
      then raise insufficient_privilege; end if;
    perform recipe_lab_private.migrate_feedback_for(new.user_id);
    perform pg_advisory_xact_lock(hashtextextended('recipe-lab feedback matches', 0));
    perform recipe_lab_private.refresh_feedback_matches();
  end if;
  return new;
end;
$$;

create trigger import_feedback_after_member_binding
after insert or update of user_id on recipe_lab_private.feedback_members
for each row execute function recipe_lab_private.feedback_member_bound();

create function recipe_lab_private.bind_approved_feedback_member()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update recipe_lab_private.feedback_members m set user_id = new.user_id, reserved_email = null
  from auth.users u where u.id = new.user_id and u.email_confirmed_at is not null
    and m.reserved_email = lower(btrim(u.email));
  return new;
end;
$$;

create trigger bind_feedback_after_approval after insert on recipe_lab_private.approved_accounts
for each row execute function recipe_lab_private.bind_approved_feedback_member();

create function recipe_lab_private.feedback_actor_slot()
returns smallint language sql stable set search_path = '' as $$
  select m.slot from recipe_lab_private.feedback_members m
  join recipe_lab_private.approved_accounts a using (user_id)
  where m.user_id = auth.uid();
$$;

create function recipe_lab_private.feedback_owns_recipe(actor uuid, target uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.recipe_revisions r
    join public.households h on h.id = r.household_id
    where h.owner_id = actor and h.is_personal and r.recipe_id = target
  );
$$;

create function recipe_lab_private.feedback_read(target uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  actor_slot smallint := recipe_lab_private.feedback_actor_slot();
  peer_recipe uuid;
  peer_id uuid;
begin
  if actor_slot is null then return null; end if;
  if not recipe_lab_private.feedback_owns_recipe(actor, target) then return null; end if;
  select m.user_id into peer_id from recipe_lab_private.feedback_members m
    join recipe_lab_private.approved_accounts a using (user_id) where m.slot <> actor_slot;
  if peer_id is not null then
    if actor_slot = 1 then
      select second_recipe into peer_recipe from recipe_lab_private.feedback_matches where first_recipe = target;
    else
      select first_recipe into peer_recipe from recipe_lab_private.feedback_matches where second_recipe = target;
    end if;
  end if;
  return jsonb_build_object(
    'shared', peer_recipe is not null,
    'actor', actor,
    'people', (
      select jsonb_agg(jsonb_build_object('id', m.user_id, 'name', m.display_name, 'stars', r.stars,
        'version', case when m.user_id = actor then r.version end) order by m.slot)
      from recipe_lab_private.feedback_members m
      left join recipe_lab_private.feedback_ratings r
        on r.user_id = m.user_id and r.recipe_id = case when m.user_id = actor then target else peer_recipe end
      where m.user_id = actor or (peer_recipe is not null and m.user_id = peer_id)
    ),
    'notes', (
      select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'authorId', n.user_id, 'author', m.display_name,
        'body', n.body, 'createdAt', n.created_at, 'updatedAt', n.updated_at,
        'version', case when n.user_id = actor then n.version end) order by n.created_at desc nulls last, n.id), '[]'::jsonb)
      from recipe_lab_private.feedback_notes n
      join recipe_lab_private.feedback_members m on m.user_id = n.user_id
      where (n.user_id = actor and n.recipe_id = target) or (n.user_id = peer_id and n.recipe_id = peer_recipe)
    )
  );
end;
$$;

create function recipe_lab_private.feedback_write(
  target uuid, action text, expected uuid, stars smallint, note_id uuid, body text
)
returns void language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
begin
  if recipe_lab_private.feedback_actor_slot() is null or not recipe_lab_private.feedback_owns_recipe(actor, target)
    then raise insufficient_privilege; end if;

  case action
    when 'rating' then
      if expected is null then
        insert into recipe_lab_private.feedback_ratings (user_id, recipe_id, stars)
        values (actor, target, stars) on conflict do nothing;
      else
        update recipe_lab_private.feedback_ratings r set stars = feedback_write.stars, version = gen_random_uuid()
        where r.user_id = actor and r.recipe_id = target and r.version = expected;
      end if;
    when 'add' then
      insert into recipe_lab_private.feedback_notes (user_id, recipe_id, body) values (actor, target, btrim(body));
    when 'edit' then
      update recipe_lab_private.feedback_notes n set body = btrim(feedback_write.body), updated_at = now(), version = gen_random_uuid()
      where n.id = note_id and n.user_id = actor and n.recipe_id = target and n.version = expected;
    when 'delete' then
      delete from recipe_lab_private.feedback_notes n
      where n.id = note_id and n.user_id = actor and n.recipe_id = target and n.version = expected;
    else raise exception 'Invalid feedback action';
  end case;

  if not found then
    raise exception using errcode = '40001', message = 'Feedback changed or is unavailable. Refresh before trying again.';
  end if;
end;
$$;

create function recipe_lab_private.feedback_planner_ratings()
returns jsonb language sql stable security definer set search_path = '' as $$
  with own_slot as (select recipe_lab_private.feedback_actor_slot() as id),
  candidates as (
    select r.recipe_id, r.stars
    from recipe_lab_private.feedback_ratings r
    where r.user_id = auth.uid()
    union all
    select case when s.id = 1 then f.first_recipe else f.second_recipe end, r.stars
    from own_slot s
    join recipe_lab_private.feedback_members m on m.slot <> s.id
    join recipe_lab_private.approved_accounts a using (user_id)
    join recipe_lab_private.feedback_ratings r on r.user_id = m.user_id
    join recipe_lab_private.feedback_matches f on r.recipe_id = case when s.id = 1 then f.second_recipe else f.first_recipe end
  )
  select case when (select id from own_slot) is not null then
    coalesce((select jsonb_object_agg(recipe_id, stars) from (
      select recipe_id, round(avg(stars)) as stars from candidates where stars is not null group by recipe_id
    ) ratings), '{}'::jsonb)
  end;
$$;

create function public.recipe_lab_feedback(target uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select recipe_lab_private.feedback_read(target);
$$;

create function public.recipe_lab_save_feedback(
  target uuid, action text, expected uuid default null, stars smallint default null, note_id uuid default null, body text default null
)
returns void language sql security invoker set search_path = '' as $$
  select recipe_lab_private.feedback_write(target, action, expected, stars, note_id, body);
$$;

create function public.recipe_lab_feedback_ratings()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select recipe_lab_private.feedback_planner_ratings();
$$;

revoke all on function recipe_lab_private.feedback_source(text), recipe_lab_private.refresh_feedback_matches(),
  recipe_lab_private.feedback_library_changed(), recipe_lab_private.migrate_feedback_for(uuid),
  recipe_lab_private.feedback_member_bound(), recipe_lab_private.bind_approved_feedback_member(),
  recipe_lab_private.feedback_actor_slot(), recipe_lab_private.feedback_owns_recipe(uuid, uuid)
from public, anon, authenticated;

revoke all on function recipe_lab_private.feedback_read(uuid),
  recipe_lab_private.feedback_write(uuid,text,uuid,smallint,uuid,text), recipe_lab_private.feedback_planner_ratings(),
  public.recipe_lab_feedback(uuid), public.recipe_lab_save_feedback(uuid,text,uuid,smallint,uuid,text),
  public.recipe_lab_feedback_ratings() from public, anon, authenticated;

grant execute on function recipe_lab_private.feedback_read(uuid),
  recipe_lab_private.feedback_write(uuid,text,uuid,smallint,uuid,text), recipe_lab_private.feedback_planner_ratings(),
  public.recipe_lab_feedback(uuid), public.recipe_lab_save_feedback(uuid,text,uuid,smallint,uuid,text),
  public.recipe_lab_feedback_ratings() to authenticated;
