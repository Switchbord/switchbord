begin;

-- BORD-564: Add first-class columns to message_drafts for campaign responder
-- idempotency and atomic review state (reviewed_by, rejected_at, rejected_reason).
--
-- These supplement (not replace) the existing metadata jsonb column so that
-- the DB can enforce uniqueness and support atomic claim-safe accept/reject.

alter table public.message_drafts
  add column if not exists inbound_message_id uuid references public.messages(id) on delete set null,
  add column if not exists agent_execution_id uuid references public.ai_agent_executions(id) on delete set null,
  add column if not exists idempotency_key text,
  add column if not exists route text,
  add column if not exists intent text,
  add column if not exists confidence numeric,
  add column if not exists handoff_reason text,
  add column if not exists reviewed_by uuid references auth.users(id) on delete set null,
  add column if not exists rejected_at timestamptz,
  add column if not exists rejected_reason text,
  add column if not exists expires_at timestamptz;

-- Partial unique index: one draft per (workspace, idempotency_key) when key is set.
-- WHERE predicate cannot use now() (must be immutable); plain IS NOT NULL is fine.
create unique index if not exists idx_message_drafts_workspace_idempotency
  on public.message_drafts (workspace_id, idempotency_key)
  where idempotency_key is not null;

create index if not exists idx_message_drafts_workspace_inbound
  on public.message_drafts (workspace_id, inbound_message_id);

commit;
