begin;

-- BORD-645: First-class responder run/eval loop.
-- One row tracks the lifecycle of a Response AI/campaign responder proposal:
-- model proposal -> draft/no-draft -> operator review -> outbound dispatch.

create table if not exists public.responder_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  inbound_message_id uuid not null references public.messages(id) on delete cascade,
  agent_id uuid references public.ai_agents(id) on delete set null,
  agent_execution_id uuid references public.ai_agent_executions(id) on delete set null,
  draft_id uuid references public.message_drafts(id) on delete set null,
  outbound_message_id uuid references public.messages(id) on delete set null,
  outbox_job_id uuid references public.outbox_jobs(id) on delete set null,
  idempotency_key text not null,
  responder_type text not null check (responder_type in ('campaign', 'response_ai')),
  trigger_source text,
  finalizer_version text not null,
  responder_output_version text,
  agent_version text,
  provider text,
  model text,
  config_fingerprint text,
  config_snapshot jsonb not null default '{}'::jsonb,
  run_status text not null default 'completed'
    check (run_status in ('started', 'completed', 'failed')),
  finalizer_action text not null
    check (finalizer_action in ('created_draft', 'duplicate_skipped', 'skipped_no_draft')),
  route text check (route is null or route in ('draft_reply', 'human_review', 'no_reply', 'opt_out')),
  intent text,
  confidence numeric(5, 4) check (confidence is null or (confidence >= 0 and confidence <= 1)),
  qualification jsonb not null default '{}'::jsonb,
  attribution jsonb not null default '{}'::jsonb,
  policy_decisions jsonb not null default '{}'::jsonb,
  blocked_reasons text[] not null default '{}'::text[],
  handoff_required boolean not null default false,
  handoff_reason text,
  safety_reasons text[] not null default '{}'::text[],
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  total_tokens integer not null default 0 check (total_tokens >= 0),
  cost_usd_micros bigint not null default 0 check (cost_usd_micros >= 0),
  latency_ms integer check (latency_ms is null or latency_ms >= 0),
  review_outcome text not null default 'not_reviewable'
    check (review_outcome in ('not_reviewable', 'pending', 'accepted', 'accepted_edited', 'rejected', 'expired', 'blocked', 'handoff')),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  accepted_at timestamptz,
  rejected_reason text,
  edited boolean not null default false,
  edit_distance integer check (edit_distance is null or edit_distance >= 0),
  edit_distance_ratio numeric(7, 6) check (edit_distance_ratio is null or (edit_distance_ratio >= 0 and edit_distance_ratio <= 1)),
  draft_content_sha256 text,
  accepted_content_sha256 text,
  draft_content_chars integer check (draft_content_chars is null or draft_content_chars >= 0),
  accepted_content_chars integer check (accepted_content_chars is null or accepted_content_chars >= 0),
  error_type text,
  error_message text,
  metadata jsonb not null default '{}'::jsonb,
  started_at timestamptz not null default timezone('utc', now()),
  completed_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, idempotency_key)
);

create index if not exists idx_responder_runs_workspace_started
  on public.responder_runs (workspace_id, started_at desc);
create index if not exists idx_responder_runs_workspace_inbound
  on public.responder_runs (workspace_id, inbound_message_id);
create unique index if not exists idx_responder_runs_workspace_draft_unique
  on public.responder_runs (workspace_id, draft_id)
  where draft_id is not null;
create index if not exists idx_responder_runs_workspace_outbound
  on public.responder_runs (workspace_id, outbound_message_id)
  where outbound_message_id is not null;
create index if not exists idx_responder_runs_workspace_review
  on public.responder_runs (workspace_id, review_outcome, reviewed_at desc);
create index if not exists idx_responder_runs_workspace_route
  on public.responder_runs (workspace_id, route, started_at desc)
  where route is not null;
create index if not exists idx_responder_runs_agent_execution
  on public.responder_runs (agent_execution_id)
  where agent_execution_id is not null;
create index if not exists idx_responder_runs_blocked_reasons_gin
  on public.responder_runs using gin (blocked_reasons);
create index if not exists idx_responder_runs_safety_reasons_gin
  on public.responder_runs using gin (safety_reasons);

alter table public.responder_runs enable row level security;

create policy "service role can insert responder runs"
  on public.responder_runs for insert
  to service_role
  with check (true);

create policy "service role can update responder runs"
  on public.responder_runs for update
  to service_role
  using (true)
  with check (true);

create trigger trg_responder_runs_updated_at
  before update on public.responder_runs
  for each row
  execute function app.set_updated_at();

create or replace view public.responder_run_metrics_daily
with (security_invoker = true)
as
select
  workspace_id,
  date_trunc('day', started_at)::date as day,
  count(*) as run_count,
  count(*) filter (where run_status = 'failed') as failed_count,
  count(*) filter (where draft_id is not null) as draft_count,
  count(*) filter (where review_outcome in ('accepted', 'accepted_edited')) as accepted_count,
  count(*) filter (where review_outcome = 'accepted_edited') as edited_accept_count,
  count(*) filter (where review_outcome = 'rejected') as rejected_count,
  count(*) filter (where review_outcome in ('accepted', 'accepted_edited', 'rejected')) as reviewed_count,
  count(*) filter (where handoff_required) as handoff_count,
  count(*) filter (where cardinality(blocked_reasons) > 0) as blocked_count,
  avg(confidence) filter (where confidence is not null) as avg_confidence,
  avg(latency_ms) filter (where latency_ms is not null) as avg_latency_ms,
  sum(input_tokens) as input_tokens,
  sum(output_tokens) as output_tokens,
  sum(total_tokens) as total_tokens,
  sum(cost_usd_micros)::numeric / 1000000 as cost_usd,
  avg(edit_distance_ratio) filter (where edit_distance_ratio is not null) as avg_edit_distance_ratio
from public.responder_runs
group by workspace_id, date_trunc('day', started_at)::date;

-- The raw table intentionally has no authenticated SELECT policy; the app
-- exposes operations-gated metrics through /api/insights/responder.
revoke all on public.responder_run_metrics_daily from public;
revoke all on public.responder_run_metrics_daily from anon;
revoke all on public.responder_run_metrics_daily from authenticated;


create or replace function public.sync_responder_run_review_from_draft()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  accepted_message_id uuid;
begin
  if new.metadata ? 'acceptedMessageId'
     and (new.metadata ->> 'acceptedMessageId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    accepted_message_id := (new.metadata ->> 'acceptedMessageId')::uuid;
  end if;

  update public.responder_runs
  set review_outcome = case
        when new.status = 'accepted' then 'accepted'
        when new.status = 'rejected' then 'rejected'
        when new.status = 'expired' then 'expired'
        else review_outcome
      end,
      reviewed_by = coalesce(new.reviewed_by, new.accepted_by, reviewed_by),
      reviewed_at = case
        when new.status = 'accepted' then coalesce(new.accepted_at, reviewed_at)
        when new.status = 'rejected' then coalesce(new.rejected_at, reviewed_at)
        else reviewed_at
      end,
      accepted_at = case when new.status = 'accepted' then new.accepted_at else accepted_at end,
      rejected_reason = case when new.status = 'rejected' then new.rejected_reason else rejected_reason end,
      outbound_message_id = coalesce(accepted_message_id, outbound_message_id),
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
        'draftStatus', new.status,
        'draftReviewedAt', coalesce(new.accepted_at, new.rejected_at)
      )
  where workspace_id = new.workspace_id
    and draft_id = new.id;

  return new;
end;
$$;

create trigger trg_responder_runs_draft_review
  after update of status, accepted_at, accepted_by, reviewed_by, rejected_at, rejected_reason, metadata
  on public.message_drafts
  for each row
  when (old.status is distinct from new.status or old.metadata is distinct from new.metadata)
  execute function public.sync_responder_run_review_from_draft();

create or replace function public.sync_responder_run_outbox_from_job()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  source_draft_id uuid;
begin
  if new.payload ? 'sourceDraftId'
     and (new.payload ->> 'sourceDraftId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    source_draft_id := (new.payload ->> 'sourceDraftId')::uuid;
  else
    return new;
  end if;

  update public.responder_runs
  set outbox_job_id = new.id,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
        'outboxDedupeKey', new.dedupe_key,
        'outboxStatus', new.status
      )
  where workspace_id = new.workspace_id
    and draft_id = source_draft_id;

  return new;
end;
$$;

create trigger trg_responder_runs_outbox_job
  after insert or update of status, payload
  on public.outbox_jobs
  for each row
  when (new.job_type = 'message.dispatch' and new.payload ? 'sourceDraftId')
  execute function public.sync_responder_run_outbox_from_job();

revoke all on function public.sync_responder_run_review_from_draft() from public;
revoke all on function public.sync_responder_run_review_from_draft() from anon;
revoke all on function public.sync_responder_run_review_from_draft() from authenticated;
revoke all on function public.sync_responder_run_outbox_from_job() from public;
revoke all on function public.sync_responder_run_outbox_from_job() from anon;
revoke all on function public.sync_responder_run_outbox_from_job() from authenticated;

commit;
