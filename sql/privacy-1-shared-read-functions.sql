-- =====================================================================
-- Privacy fix, phase 1 of 2: read functions for shared views
-- ---------------------------------------------------------------------
-- Run this BEFORE deploying the app version that calls these functions.
-- It only adds functions: no table, policy or row changes, so the app
-- that's live now keeps working. Safe to re-run.
--
-- Everything a visitor sees (shared gardens, plants, profiles, plant
-- counts) comes through these functions, which apply the owner's privacy
-- settings on the server:
--   * gardens: hidden About blocks removed; the to-do list only when the
--     owner made it public; the hidden-id lists themselves dropped
--   * plants: plants hidden in their garden are unlisted, like an unlisted
--     video: left out of the garden's plant list, counts and plant order,
--     but their own page still opens from an exact link (e.g. a QR code
--     label); hidden fields and photos removed (names stay, as the shared
--     pages show them as titles)
--   * profiles: name, avatar and email only (the shared-garden badge shows
--     the owner's email; delete 'email' below to stop that); hidden About
--     blocks removed; only the gardens the owner chose to show
-- They take ids rather than being tables or views, so nobody can list
-- every garden or profile, only open the ones they have a link to.
-- Phase 2 (privacy-2-owner-only-tables.sql) then closes direct table
-- access to everyone but the owner.
-- =====================================================================

-- Helpers live in a schema the API doesn't expose.
create schema if not exists private;
revoke all on schema private from public;

-- A jsonb value if it's an array, otherwise an empty one.
create or replace function private.json_array(value jsonb)
returns jsonb
language sql immutable
set search_path = ''
as $$
  select case when jsonb_typeof(value) = 'array' then value else '[]'::jsonb end
$$;

-- A jsonb array without the elements found in another array.
create or replace function private.without(list jsonb, removed jsonb)
returns jsonb
language sql immutable
set search_path = ''
as $$
  select coalesce(jsonb_agg(e.value order by e.ord), '[]'::jsonb)
  from jsonb_array_elements(private.json_array(list)) with ordinality as e(value, ord)
  where not private.json_array(removed) @> jsonb_build_array(e.value)
$$;

-- A garden as visitors may see it.
create or replace function private.public_garden(g public.gardens)
returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', g.id,
    'user_id', g.user_id,
    'name', g.name,
    'image', g.image,
    'created_at', g.created_at,
    'about_blocks', (
      select coalesce(jsonb_agg(b.block order by b.ord), '[]'::jsonb)
      from jsonb_array_elements(private.json_array(to_jsonb(g.about_blocks))) with ordinality as b(block, ord)
      where not private.json_array(to_jsonb(g.customization) -> 'hiddenAboutBlockIds')
                @> jsonb_build_array(b.block -> 'id')
    ),
    -- The to-do list is private unless its owner switched it to public
    'todo_content', case when to_jsonb(g.customization) ->> 'todoPrivate' = 'false' then g.todo_content end,
    -- Hidden plants are unlisted: their ids are also taken out of the
    -- manual plant order, so visitors can't find their links there
    'customization', (
      select c - 'hiddenPlantIds' - 'hiddenAboutBlockIds'
        || jsonb_strip_nulls(jsonb_build_object(
             'plantOrder', case when c ? 'plantOrder'
               then private.without(c -> 'plantOrder', c -> 'hiddenPlantIds') end,
             'wildlifeOrder', case when c ? 'wildlifeOrder'
               then private.without(c -> 'wildlifeOrder', c -> 'hiddenPlantIds') end
           ))
      from (select coalesce(to_jsonb(g.customization), '{}'::jsonb) as c) as x
    )
  )
$$;

-- A garden as a tile needs it (lists of gardens).
create or replace function private.garden_summary(g public.gardens)
returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', g.id, 'user_id', g.user_id, 'name', g.name, 'image', g.image, 'created_at', g.created_at
  )
$$;

-- Whether a plant is listed for visitors: it isn't in its garden's hidden
-- list. (Hidden plants still open from a direct link: get_shared_plant.)
create or replace function private.is_plant_public(p public.plants, g public.gardens)
returns boolean
language sql stable
set search_path = ''
as $$
  select not private.json_array(to_jsonb(g.customization) -> 'hiddenPlantIds')
             @> jsonb_build_array(p.id::text)
$$;

-- A plant as visitors may see it: fields and photos its owner hid are
-- removed. The list of hidden field keys stays, so the shared page keeps
-- hiding those rows (e.g. a hidden common name, which still titles the page).
create or replace function private.public_plant(p public.plants)
returns jsonb
language sql stable
set search_path = ''
as $$
  with privacy as (
    select private.json_array(to_jsonb(p.plant_privacy) -> 'hiddenFields') as hidden_fields,
           private.json_array(to_jsonb(p.plant_privacy) -> 'hiddenImages') as hidden_images
  )
  select jsonb_build_object(
      'id', p.id,
      'garden_id', p.garden_id,
      'user_id', p.user_id,
      'type', p.type,
      'common_name', p.common_name,
      'scientific_name', p.scientific_name,
      'main_image', p.main_image,
      'date_planted', p.date_planted,
      'bloom_time', p.bloom_time,
      'height', p.height,
      'sunlight', p.sunlight,
      'moisture', p.moisture,
      'native_range', p.native_range,
      'plant_type', p.plant_type,
      'hosted_insects', p.hosted_insects,
      'notes', p.notes,
      'has_autofilled', p.has_autofilled,
      'autofill_sig', p.autofill_sig,
      'created_at', p.created_at,
      'plant_privacy', jsonb_build_object('hiddenFields', privacy.hidden_fields),
      'images', (
        select coalesce(jsonb_agg(i.image order by i.ord), '[]'::jsonb)
        from jsonb_array_elements(private.json_array(to_jsonb(p.images))) with ordinality as i(image, ord)
        where not privacy.hidden_images @> jsonb_build_array(i.image)
      )
    )
    -- Remove each hidden field: the app's field key -> its column
    - array(
        select m.col
        from jsonb_array_elements_text(privacy.hidden_fields) as f(key)
        join (values
          ('datePlanted', 'date_planted'), ('bloomTime', 'bloom_time'), ('height', 'height'),
          ('sunlight', 'sunlight'), ('moisture', 'moisture'), ('plantType', 'plant_type'),
          ('nativeRange', 'native_range'), ('hostedInsects', 'hosted_insects'), ('notes', 'notes')
        ) as m(key, col) using (key)
      )
  from privacy
$$;

-- How many plants visitors see in a garden.
create or replace function private.public_plant_count(g public.gardens)
returns bigint
language sql stable
set search_path = ''
as $$
  select count(*)
  from public.plants p
  where p.garden_id = g.id and private.is_plant_public(p, g)
$$;

-- A profile as visitors may see it.
create or replace function private.public_profile(pr public.profiles)
returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', pr.id,
    'display_name', pr.display_name,
    'avatar_url', pr.avatar_url,
    'email', pr.email
  )
$$;

-- ---------------------------------------------------------------------
-- Functions the app calls
-- ---------------------------------------------------------------------

-- Shared gardens by id.
create or replace function public.get_shared_gardens(garden_ids uuid[])
returns setof jsonb
language sql stable security definer
set search_path = ''
as $$
  select private.public_garden(g)
  from public.gardens g
  where g.id = any(get_shared_gardens.garden_ids)
$$;

-- The plants visitors see in a garden, oldest first.
create or replace function public.get_shared_plants(garden_id uuid)
returns setof jsonb
language sql stable security definer
set search_path = ''
as $$
  select private.public_plant(p)
  from public.plants p
  join public.gardens g on g.id = p.garden_id
  where p.garden_id = get_shared_plants.garden_id
    and private.is_plant_public(p, g)
  order by p.created_at
$$;

-- One plant by its exact id, or null if it doesn't exist. Plants hidden in
-- their garden are unlisted, not private, so they open here too (QR code
-- labels link to them); their hidden fields and photos are still removed.
create or replace function public.get_shared_plant(plant_id uuid)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select private.public_plant(p)
  from public.plants p
  where p.id = get_shared_plant.plant_id
$$;

-- Visible plant counts as { "<garden id>": count }.
create or replace function public.get_shared_plant_counts(garden_ids uuid[])
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(g.id::text, private.public_plant_count(g)), '{}'::jsonb)
  from public.gardens g
  where g.id = any(get_shared_plant_counts.garden_ids)
$$;

-- Garden owners' public profiles by id.
create or replace function public.get_public_profiles(user_ids uuid[])
returns setof jsonb
language sql stable security definer
set search_path = ''
as $$
  select private.public_profile(pr)
  from public.profiles pr
  where pr.id = any(get_public_profiles.user_ids)
$$;

-- Everything a shared profile page shows, or null if there's no such
-- profile: { profile, created, saved, recent }. Each list holds only the
-- gardens the owner chose to show, in their chosen order, with the number
-- of plants visitors will see.
create or replace function public.get_shared_profile(profile_id uuid)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'profile', private.public_profile(pr) || jsonb_build_object('about_blocks', (
      select coalesce(jsonb_agg(b.block order by b.ord), '[]'::jsonb)
      from jsonb_array_elements(private.json_array(to_jsonb(pr.about_blocks))) with ordinality as b(block, ord)
      where not private.json_array(v.vis -> 'hiddenAboutBlockIds') @> jsonb_build_array(b.block -> 'id')
    )),
    'created', (
      select coalesce(jsonb_agg(
        private.garden_summary(g) || jsonb_build_object('plant_count', private.public_plant_count(g))
        order by o.ord nulls last, g.created_at
      ), '[]'::jsonb)
      from public.gardens g
      left join lateral (
        select t.ord
        from jsonb_array_elements_text(private.json_array(v.vis -> 'createdOrder')) with ordinality as t(id, ord)
        where t.id = g.id::text
        limit 1
      ) o on true
      where g.user_id = pr.id
        and not private.json_array(v.vis -> 'hiddenCreatedIds') @> jsonb_build_array(g.id::text)
    ),
    'saved', (
      select coalesce(jsonb_agg(
        private.garden_summary(g)
          || jsonb_build_object('plant_count', private.public_plant_count(g), 'saved_at', s.saved_at)
        order by o.ord nulls last, s.saved_at desc
      ), '[]'::jsonb)
      from public.saved_gardens s
      join public.gardens g on g.id = s.garden_id
      left join lateral (
        select t.ord
        from jsonb_array_elements_text(private.json_array(v.vis -> 'savedOrder')) with ordinality as t(id, ord)
        where t.id = s.garden_id::text
        limit 1
      ) o on true
      where s.user_id = pr.id
        and private.json_array(v.vis -> 'visibleSavedIds') @> jsonb_build_array(s.garden_id::text)
    ),
    'recent', (
      select coalesce(jsonb_agg(
        private.garden_summary(g)
          || jsonb_build_object('plant_count', private.public_plant_count(g), 'viewed_at', r.viewed_at)
        order by o.ord nulls last, r.viewed_at desc
      ), '[]'::jsonb)
      from public.recently_viewed_gardens r
      join public.gardens g on g.id = r.garden_id
      left join lateral (
        select t.ord
        from jsonb_array_elements_text(private.json_array(v.vis -> 'recentOrder')) with ordinality as t(id, ord)
        where t.id = r.garden_id::text
        limit 1
      ) o on true
      where r.user_id = pr.id
        and private.json_array(v.vis -> 'visibleRecentIds') @> jsonb_build_array(r.garden_id::text)
    )
  )
  from public.profiles pr
  cross join lateral (select coalesce(to_jsonb(pr.profile_visibility), '{}'::jsonb) as vis) v
  where pr.id = get_shared_profile.profile_id
$$;

-- The signed-in user's saved gardens as tile summaries, newest first.
-- (Saved gardens are usually other people's, which phase 2 stops them
-- reading from the gardens table directly.)
create or replace function public.get_my_saved_gardens()
returns setof jsonb
language sql stable security definer
set search_path = ''
as $$
  select private.garden_summary(g) || jsonb_build_object('saved_at', s.saved_at)
  from public.saved_gardens s
  join public.gardens g on g.id = s.garden_id
  where s.user_id = (select auth.uid())
  order by s.saved_at desc
$$;

-- The signed-in user's recently viewed gardens as tile summaries, newest first.
create or replace function public.get_my_recent_gardens(max_rows integer default 20)
returns setof jsonb
language sql stable security definer
set search_path = ''
as $$
  select private.garden_summary(g) || jsonb_build_object('viewed_at', r.viewed_at)
  from public.recently_viewed_gardens r
  join public.gardens g on g.id = r.garden_id
  where r.user_id = (select auth.uid())
  order by r.viewed_at desc
  limit least(greatest(coalesce(get_my_recent_gardens.max_rows, 20), 0), 100)
$$;

-- ---------------------------------------------------------------------
-- Who may call what
-- ---------------------------------------------------------------------
revoke all on all functions in schema private from public;

revoke all on function
  public.get_shared_gardens(uuid[]),
  public.get_shared_plants(uuid),
  public.get_shared_plant(uuid),
  public.get_shared_plant_counts(uuid[]),
  public.get_public_profiles(uuid[]),
  public.get_shared_profile(uuid),
  public.get_my_saved_gardens(),
  public.get_my_recent_gardens(integer)
from public, anon, authenticated;

grant execute on function
  public.get_shared_gardens(uuid[]),
  public.get_shared_plants(uuid),
  public.get_shared_plant(uuid),
  public.get_shared_plant_counts(uuid[]),
  public.get_public_profiles(uuid[]),
  public.get_shared_profile(uuid)
to anon, authenticated;

grant execute on function
  public.get_my_saved_gardens(),
  public.get_my_recent_gardens(integer)
to authenticated;
