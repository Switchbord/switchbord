begin;

create table if not exists public.workflow_definitions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  description text,
  status text not null default 'draft',
  trigger_type text not null,
  trigger_config jsonb not null default '{}'::jsonb,
  definition jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  published_at timestamptz,
  constraint workflow_definitions_id_workspace_unique
    unique (id, workspace_id),
  constraint workflow_definitions_name_length_check
    check (char_length(btrim(name)) between 1 and 120),
  constraint workflow_definitions_status_check
    check (status in ('draft', 'active', 'paused', 'archived')),
  constraint workflow_definitions_trigger_type_check
    check (trigger_type in ('webhook', 'button', 'message_event', 'schedule', 'manual')),
  constraint workflow_definitions_trigger_config_object_check
    check (jsonb_typeof(trigger_config) = 'object'),
  constraint workflow_definitions_definition_object_check
    check (jsonb_typeof(definition) = 'object')
);

create index if not exists idx_workflow_definitions_workspace_created
  on public.workflow_definitions (workspace_id, created_at desc);

create index if not exists idx_workflow_definitions_workspace_status
  on public.workflow_definitions (workspace_id, status, created_at desc);

create index if not exists idx_workflow_definitions_workspace_trigger
  on public.workflow_definitions (workspace_id, trigger_type, created_at desc);

drop trigger if exists workflow_definitions_set_updated_at on public.workflow_definitions;
create trigger workflow_definitions_set_updated_at
before update on public.workflow_definitions
for each row execute function app.set_updated_at();

create table if not exists public.workflow_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  workflow_id uuid not null,
  trigger_type text not null,
  trigger_ref_id text,
  status text not null default 'received',
  input_summary jsonb not null default '{}'::jsonb,
  output_summary jsonb not null default '{}'::jsonb,
  error_code text,
  error_message text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  constraint workflow_runs_id_workspace_unique
    unique (id, workspace_id),
  constraint workflow_runs_workflow_workspace_fk
    foreign key (workflow_id, workspace_id)
    references public.workflow_definitions(id, workspace_id)
    on delete cascade,
  constraint workflow_runs_trigger_type_check
    check (trigger_type in ('webhook', 'button', 'message_event', 'schedule', 'manual')),
  constraint workflow_runs_status_check
    check (status in ('received', 'running', 'completed', 'failed', 'skipped', 'dry_run')),
  constraint workflow_runs_input_summary_object_check
    check (jsonb_typeof(input_summary) = 'object'),
  constraint workflow_runs_output_summary_object_check
    check (jsonb_typeof(output_summary) = 'object')
);

create index if not exists idx_workflow_runs_workspace_created
  on public.workflow_runs (workspace_id, created_at desc);

create index if not exists idx_workflow_runs_workflow_created
  on public.workflow_runs (workflow_id, created_at desc);

create index if not exists idx_workflow_runs_workspace_status
  on public.workflow_runs (workspace_id, status, created_at desc);

create table if not exists public.workflow_run_steps (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  run_id uuid not null,
  step_key text not null,
  step_type text not null,
  status text not null default 'pending',
  input_summary jsonb not null default '{}'::jsonb,
  output_summary jsonb not null default '{}'::jsonb,
  error_code text,
  error_message text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  constraint workflow_run_steps_run_workspace_fk
    foreign key (run_id, workspace_id)
    references public.workflow_runs(id, workspace_id)
    on delete cascade,
  constraint workflow_run_steps_step_key_length_check
    check (char_length(btrim(step_key)) between 1 and 120),
  constraint workflow_run_steps_step_type_length_check
    check (char_length(btrim(step_type)) between 1 and 120),
  constraint workflow_run_steps_status_check
    check (status in ('pending', 'running', 'completed', 'failed', 'skipped')),
  constraint workflow_run_steps_input_summary_object_check
    check (jsonb_typeof(input_summary) = 'object'),
  constraint workflow_run_steps_output_summary_object_check
    check (jsonb_typeof(output_summary) = 'object')
);

create index if not exists idx_workflow_run_steps_workspace_created
  on public.workflow_run_steps (workspace_id, created_at desc);

create index if not exists idx_workflow_run_steps_run_created
  on public.workflow_run_steps (run_id, created_at asc);

alter table public.workflow_definitions enable row level security;
alter table public.workflow_runs enable row level security;
alter table public.workflow_run_steps enable row level security;

create policy "workflow definition read access"
on public.workflow_definitions
for select
to authenticated
using (app.has_workspace_access(workspace_id));

create policy "workflow definition management"
on public.workflow_definitions
for all
to authenticated
using (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]))
with check (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]));

create policy "workflow run read access"
on public.workflow_runs
for select
to authenticated
using (app.has_workspace_access(workspace_id));

create policy "workflow run management"
on public.workflow_runs
for all
to authenticated
using (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]))
with check (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]));

create policy "workflow run step read access"
on public.workflow_run_steps
for select
to authenticated
using (app.has_workspace_access(workspace_id));

create policy "workflow run step management"
on public.workflow_run_steps
for all
to authenticated
using (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]))
with check (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]));

commit;
