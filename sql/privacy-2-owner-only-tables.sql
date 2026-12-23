-- =====================================================================
-- Privacy fix, phase 2 of 2: owner-only table access
-- ---------------------------------------------------------------------
-- Run this only AFTER the app version that uses the phase 1 functions is
-- deployed. The app that's live before that reads other people's gardens
-- straight from these tables, so its shared pages would stop working.
--
-- Replaces every policy on the five tables below with one rule each:
-- signed-in users can read and change only their own rows; visitors
-- (anon) get nothing directly. Shared views use the phase 1 functions.
-- Runs as one transaction: if anything fails, nothing changes. Safe to
-- re-run.
--
-- Before running, you can save a copy of the policies being replaced:
--   select tablename, policyname, cmd, roles, qual, with_check
--   from pg_policies
--   where schemaname = 'public'
--     and tablename in ('gardens', 'plants', 'profiles', 'saved_gardens', 'recently_viewed_gardens');
--
-- Emergency rollback (re-opens reads to everyone, as before this fix):
--   create policy "Temporary public read" on public.gardens for select using (true);
--   -- ...and the same for plants, profiles, saved_gardens, recently_viewed_gardens
-- =====================================================================

begin;

-- Drop the existing policies on these tables, whatever they're named.
do $$
declare
  pol record;
begin
  for pol in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in ('gardens', 'plants', 'profiles', 'saved_gardens', 'recently_viewed_gardens')
  loop
    execute format('drop policy %I on %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  end loop;
end
$$;

alter table public.gardens enable row level security;
alter table public.plants enable row level security;
alter table public.profiles enable row level security;
alter table public.saved_gardens enable row level security;
alter table public.recently_viewed_gardens enable row level security;

create policy "Owners manage their gardens"
  on public.gardens for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- New or edited plants must also belong to one of the user's own gardens.
create policy "Owners manage their plants"
  on public.plants for all to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.gardens g
      where g.id = plants.garden_id and g.user_id = (select auth.uid())
    )
  );

create policy "Users manage their own profile"
  on public.profiles for all to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

create policy "Users manage their saved gardens"
  on public.saved_gardens for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "Users manage their recently viewed gardens"
  on public.recently_viewed_gardens for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

commit;
