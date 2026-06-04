begin;

-- BORD: App release broadcast — every authenticated client can see the current
-- app version so it can show a "new version available" toast when a deploy
-- publishes a new value. Not workspace-scoped: a release is the same for all
-- workspaces, and suppressing it per-workspace would leave stragglers running
-- outdated bundles.

create table if not exists public.app_releases (
  id uuid primary key default gen_random_uuid(),
  version text not null unique,
  released_at timestamptz not null default now()
);

create index if not exists app_releases_released_at_desc_idx
  on public.app_releases (released_at desc);

alter table public.app_releases enable row level security;
alter table public.app_releases replica identity full;

drop policy if exists "app_releases readable by authenticated users" on public.app_releases;
create policy "app_releases readable by authenticated users"
  on public.app_releases
  for select
  to authenticated
  using (true);

-- Writes are only performed by the service role via the /api/version upsert
-- path (see apps/app/app/api/version/route.ts). No anon or authenticated
-- INSERT/UPDATE/DELETE policies on purpose.

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'app_releases'
  ) then
    alter publication supabase_realtime add table public.app_releases;
  end if;
end;
$$;

commit;
