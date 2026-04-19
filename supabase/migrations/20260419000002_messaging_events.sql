-- BORD-220: Messaging event emitters
-- Stores lifecycle events for the messaging pipeline (sent, status updated, inbound, conversation state change).

create table if not exists public.messaging_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  event_type text not null,
  entity_id text not null,
  entity_type text not null check (entity_type in ('message', 'conversation')),
  payload jsonb not null default '{}',
  trace_id uuid,
  created_at timestamptz not null default now()
);

-- Index for workspace-scoped queries
create index if not exists idx_messaging_events_workspace_id on public.messaging_events(workspace_id);
-- Index for event type filtering
create index if not exists idx_messaging_events_event_type on public.messaging_events(event_type);
-- Index for trace_id lookups
create index if not exists idx_messaging_events_trace_id on public.messaging_events(trace_id) where trace_id is not null;
-- Index for entity lookups
create index if not exists idx_messaging_events_entity on public.messaging_events(entity_type, entity_id);

comment on table public.messaging_events is 'BORD-220: Messaging lifecycle event log for observability and analytics';
comment on column public.messaging_events.trace_id is 'BORD-220: Correlation ID propagated from ingress through the pipeline';
