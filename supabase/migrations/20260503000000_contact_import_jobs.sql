begin;

-- ─── BORD-353: Contact CSV import jobs ───
-- Tracks async CSV imports that are processed by the worker outbox pipeline.
-- The raw CSV file is uploaded to object storage under
--   {bucket}/{workspaceId}/{importId}/{filename}
-- and a `contacts.import.process` outbox job is queued with the importId.

create table if not exists public.contact_import_jobs (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces(id) on delete cascade,
  created_by        uuid references auth.users(id) on delete set null,
  file_bucket       text not null,
  file_key          text not null,
  original_filename text,
  status            text not null default 'pending'
                      check (status in ('pending','processing','completed','failed','canceled')),
  total_rows        integer,
  processed_rows    integer not null default 0,
  successful_rows   integer not null default 0,
  failed_rows       integer not null default 0,
  error_report      jsonb not null default '[]'::jsonb,
  last_error        text,
  created_at        timestamptz not null default now(),
  started_at        timestamptz,
  completed_at      timestamptz,
  updated_at        timestamptz not null default now()
);

create index if not exists idx_contact_import_jobs_workspace
  on public.contact_import_jobs (workspace_id, created_at desc);

create index if not exists idx_contact_import_jobs_status
  on public.contact_import_jobs (status)
  where status in ('pending','processing');

-- RLS: workspace members can read and write their own import jobs.
alter table public.contact_import_jobs enable row level security;

create policy "Workspace members can read contact import jobs"
  on public.contact_import_jobs for select
  using (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

create policy "Workspace members can insert contact import jobs"
  on public.contact_import_jobs for insert
  with check (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

create policy "Workspace members can update contact import jobs"
  on public.contact_import_jobs for update
  using (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  )
  with check (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

comment on table public.contact_import_jobs is
  'BORD-353: Async CSV import jobs for contacts. Processed by worker via contacts.import.process outbox job.';

commit;
