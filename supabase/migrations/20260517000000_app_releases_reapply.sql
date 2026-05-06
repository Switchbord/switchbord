-- BORD: Re-apply app_releases migration
--
-- The original migration 20260514000000_app_releases.sql collided on its
-- timestamp prefix with 20260514000000_add_groq_secret_kind.sql. Supabase
-- migration tracking uses the timestamp prefix as the idempotency key, so
-- only the first file applied; app_releases silently never ran in prod.
--
-- This file re-emits the same DDL idempotently under a fresh timestamp so
-- prod (which already has add_groq_secret_kind recorded as 20260514000000)
-- will run it on the next deploy.
--
-- All statements below are idempotent — safe to run in envs where the
-- earlier migration DID apply (e.g. local dev recreated from scratch).

begin;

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
