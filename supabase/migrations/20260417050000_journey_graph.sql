-- BORD journey graph editor
-- 1. Add 'published' to journey_status enum (safe no-op if already present).
do $$
begin
  alter type public.journey_status add value if not exists 'published';
exception
  when duplicate_object then null;
end$$;

-- 2. Optional description column so the editor can show / edit summaries.
alter table public.journeys
  add column if not exists description text;

-- 3. Immutable publish snapshots. Each row captures the graph at the moment
--    an operator clicked "Publish".
create table if not exists public.journey_versions (
  id uuid primary key default gen_random_uuid(),
  journey_id uuid not null references public.journeys(id) on delete cascade,
  version_number integer not null check (version_number > 0),
  graph jsonb not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  unique (journey_id, version_number)
);

create index if not exists journey_versions_journey_id_idx
  on public.journey_versions (journey_id, version_number desc);

-- 4. RLS: same workspace visibility rules as the parent journey.
alter table public.journey_versions enable row level security;

drop policy if exists journey_versions_workspace_select on public.journey_versions;
create policy journey_versions_workspace_select
  on public.journey_versions
  for select
  using (
    exists (
      select 1
      from public.journeys j
      join public.workspace_members wm on wm.workspace_id = j.workspace_id
      where j.id = journey_versions.journey_id
        and wm.user_id = auth.uid()
    )
  );

drop policy if exists journey_versions_workspace_insert on public.journey_versions;
create policy journey_versions_workspace_insert
  on public.journey_versions
  for insert
  with check (
    exists (
      select 1
      from public.journeys j
      join public.workspace_members wm on wm.workspace_id = j.workspace_id
      where j.id = journey_versions.journey_id
        and wm.user_id = auth.uid()
    )
  );
