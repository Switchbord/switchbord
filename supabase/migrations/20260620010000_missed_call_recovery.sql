begin;

create table if not exists public.call_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  call_id text not null,
  caller_phone text not null,
  missed_at timestamptz not null,
  agent_name text not null,
  voicemail_transcript text,
  customer_name text,
  is_known_contact boolean not null default false,
  pathway_id text not null,
  repeat_attempt_count integer not null default 0,
  urgency_flag boolean not null default false,
  recovery_status text not null default 'received',
  recovery_sent_at timestamptz,
  recovery_message_id uuid references public.messages(id) on delete set null,
  recovery_outbox_job_id uuid references public.outbox_jobs(id) on delete set null,
  contact_id uuid references public.contacts(id) on delete set null,
  raw_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint call_events_workspace_call_id_unique unique (workspace_id, call_id),
  constraint call_events_repeat_attempt_count_check check (repeat_attempt_count >= 0),
  constraint call_events_raw_payload_object_check check (jsonb_typeof(raw_payload) = 'object'),
  constraint call_events_recovery_status_check
    check (recovery_status in ('received', 'queued', 'sent', 'skipped_duplicate', 'skipped_no_route', 'failed'))
);

create index if not exists idx_call_events_workspace_caller_phone
  on public.call_events (workspace_id, caller_phone);

create index if not exists idx_call_events_call_id
  on public.call_events (call_id);

create index if not exists idx_call_events_workspace_pathway
  on public.call_events (workspace_id, pathway_id, created_at desc);

create index if not exists idx_call_events_workspace_recovery_status
  on public.call_events (workspace_id, recovery_status, created_at desc);

drop trigger if exists call_events_set_updated_at on public.call_events;
create trigger call_events_set_updated_at
before update on public.call_events
for each row execute function app.set_updated_at();

alter table public.call_events enable row level security;

drop policy if exists "call events read access" on public.call_events;
create policy "call events read access"
on public.call_events
for select
to authenticated
using (app.has_workspace_access(workspace_id));

drop policy if exists "call events management" on public.call_events;
create policy "call events management"
on public.call_events
for all
to authenticated
using (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]))
with check (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]));

alter table public.inbound_webhook_configs
  drop constraint if exists inbound_webhook_configs_action_type_check;

alter table public.inbound_webhook_configs
  add constraint inbound_webhook_configs_action_type_check
    check (action_type in ('transactional_template_send', 'missed_call_recovery'));

commit;
