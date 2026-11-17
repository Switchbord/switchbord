-- Minimal stand-in for the parts of the production schema that the outbox
-- lease migrations touch. Used only by run-outbox-fenced-leases.sh against a
-- THROWAWAY local Postgres. Mirrors 20260322120000_initial_schema.sql (table,
-- enum, updated_at trigger) plus the columns added later by
-- 20260417000003_outbox_retry.sql, channel_type and trace_id propagation.

-- Roles are cluster-wide, so create them only once.
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if not exists (select 1 from pg_roles where rolname = r) then
      execute format('create role %I nologin', r);
    end if;
  end loop;
end $$;

create schema if not exists app;

-- Mimic Supabase's default privileges (per database): functions and tables
-- created in public are granted to anon/authenticated. Without this, a grant
-- test on vanilla Postgres would pass without proving anything.
alter default privileges in schema public
  grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public
  grant all on tables to anon, authenticated, service_role;

create or replace function app.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = timezone('utc', now());
  return new;
end;
$$;

create type public.outbox_job_status as enum ('pending', 'running', 'completed', 'failed', 'cancelled');
alter type public.outbox_job_status add value 'rate_limited';

create table public.workspaces (
  id uuid primary key default gen_random_uuid()
);

create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  status text not null
);

create table public.outbox_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel_id uuid,
  job_type text not null,
  status public.outbox_job_status not null default 'pending',
  priority smallint not null default 100 check (priority >= 0),
  scheduled_at timestamptz not null default timezone('utc', now()),
  started_at timestamptz,
  finished_at timestamptz,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 10 check (max_attempts > 0),
  dedupe_key text,
  payload jsonb not null default '{}'::jsonb,
  result jsonb not null default '{}'::jsonb,
  last_error text,
  trace_id text,
  retry_after timestamptz default null,
  attempts integer default 0 not null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, dedupe_key)
);

create index idx_outbox_jobs_status_schedule on public.outbox_jobs(status, scheduled_at, priority);

create trigger trg_outbox_jobs_updated_at
before update on public.outbox_jobs
for each row execute function app.set_updated_at();
