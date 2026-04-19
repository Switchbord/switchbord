-- BORD-207: Trace-id propagation
alter table public.webhook_events add column if not exists trace_id uuid;
alter table public.outbox_jobs add column if not exists trace_id uuid;
alter table public.messages add column if not exists trace_id uuid;
alter table public.audit_logs add column if not exists trace_id uuid;

-- Index for trace lookup
create index if not exists idx_webhook_events_trace_id on public.webhook_events(trace_id) where trace_id is not null;
create index if not exists idx_outbox_jobs_trace_id on public.outbox_jobs(trace_id) where trace_id is not null;
create index if not exists idx_messages_trace_id on public.messages(trace_id) where trace_id is not null;
create index if not exists idx_audit_logs_trace_id on public.audit_logs(trace_id) where trace_id is not null;

comment on column public.webhook_events.trace_id is 'BORD-207: Correlation ID propagated from ingress through the entire pipeline';
