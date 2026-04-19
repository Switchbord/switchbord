begin;

-- ─── BORD-137: Custom contact fields — define, display, and edit workspace-specific fields ───
-- Per-workspace field definitions (e.g. "Company", "Tier", "Source") that can be
-- attached to contacts. Values are stored in the contacts.custom_fields jsonb column.

create table if not exists public.contact_field_definitions (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null,
  name             text not null,
  field_type       text not null check (field_type in ('text', 'number', 'email', 'url', 'date', 'select')),
  options          jsonb default '{}',
  is_required      boolean not null default false,
  sort_order       integer not null default 0,
  created_at       timestamptz not null default now(),
  constraint contact_field_definitions_workspace_name_unique unique (workspace_id, name)
);

-- Index for listing field definitions by workspace
create index if not exists contact_field_definitions_workspace_id_idx
  on public.contact_field_definitions (workspace_id);

-- RLS policies for contact_field_definitions
alter table public.contact_field_definitions enable row level security;

create policy "Workspace members can read contact field definitions"
  on public.contact_field_definitions for select
  using (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

create policy "Workspace members can insert contact field definitions"
  on public.contact_field_definitions for insert
  with check (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

create policy "Workspace members can update contact field definitions"
  on public.contact_field_definitions for update
  using (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  )
  with check (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

create policy "Workspace members can delete contact field definitions"
  on public.contact_field_definitions for delete
  using (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

comment on table public.contact_field_definitions is 'BORD-137: Custom field definitions for contacts within a workspace';

commit;
