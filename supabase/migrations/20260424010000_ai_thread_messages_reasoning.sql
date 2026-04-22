-- BORD-325: Persist OpenRouter reasoning_details on assistant messages.
-- These blocks may contain encrypted/signed payloads (Claude, o-series) that
-- MUST be round-tripped opaquely to preserve tool-call continuity across turns.

alter table public.ai_thread_messages
  add column if not exists reasoning_details jsonb;

comment on column public.ai_thread_messages.reasoning_details is
  'OpenRouter reasoning_details array — preserves encrypted/signed blocks for tool-call continuity across turns.';
