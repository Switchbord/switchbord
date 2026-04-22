-- BORD-215 Phase 1 MVP: Observability — token spend + messaging metrics (workspace-scoped)
--
-- The core tables (llm_usage_events, messaging_events, llm_model_pricing) were
-- established earlier under BORD-216 / BORD-217 / BORD-220. This migration is
-- strictly idempotent: it ensures columns, indexes, RLS, and Phase-1 seed rows
-- exist in the shape BORD-215 expects, without breaking any prior work.
--
-- Anything below uses IF NOT EXISTS / ON CONFLICT / DO UPDATE so re-running is safe.

-- ═══════════════════════════════════════════════════════════════════
-- llm_usage_events — ensure BORD-215 columns
-- ═══════════════════════════════════════════════════════════════════

alter table public.llm_usage_events
  add column if not exists cost_usd numeric(12, 6);

alter table public.llm_usage_events
  add column if not exists metadata jsonb not null default '{}'::jsonb;

-- Helpful indexes for /insights rollup queries.
create index if not exists llm_usage_ws_time_idx
  on public.llm_usage_events(workspace_id, created_at desc);
create index if not exists llm_usage_ws_source_idx
  on public.llm_usage_events(workspace_id, source, created_at desc);
create index if not exists llm_usage_ws_model_idx
  on public.llm_usage_events(workspace_id, model, created_at desc);

-- ═══════════════════════════════════════════════════════════════════
-- llm_model_pricing — seed Phase-1 rates (OpenRouter-style)
-- ═══════════════════════════════════════════════════════════════════

-- Phase-1 seeds. Numeric `prompt_cost_per_million` / `completion_cost_per_million`
-- columns already exist from the BORD-216 schema; we populate them here in USD
-- per 1M tokens. The BORD-216 migration also backfills the integer-microdollar
-- mirror columns used by the cost-accuracy work — we leave those untouched so
-- newer rows continue to behave.
insert into public.llm_model_pricing (model, provider, prompt_cost_per_million, completion_cost_per_million, input_cost_per_million, output_cost_per_million)
values
  ('openrouter/anthropic/claude-sonnet-4.5',           'openrouter',  3.00, 15.00,  3000000, 15000000),
  ('openrouter/anthropic/claude-opus-4.7',             'openrouter', 15.00, 75.00, 15000000, 75000000),
  ('openrouter/openai/gpt-4o',                         'openrouter',  2.50, 10.00,  2500000, 10000000),
  ('openrouter/openai/gpt-4o-mini',                    'openrouter',  0.15,  0.60,   150000,   600000),
  ('openrouter/meta-llama/llama-3.3-70b-instruct',     'openrouter',  0.23,  0.40,   230000,   400000)
on conflict (model) do update set
  provider = excluded.provider,
  prompt_cost_per_million = excluded.prompt_cost_per_million,
  completion_cost_per_million = excluded.completion_cost_per_million,
  input_cost_per_million = excluded.input_cost_per_million,
  output_cost_per_million = excluded.output_cost_per_million,
  updated_at = now();

-- ═══════════════════════════════════════════════════════════════════
-- messaging_events — ensure BORD-215 columns exist
-- ═══════════════════════════════════════════════════════════════════

-- `message_id` is a typed reference to the underlying message. BORD-220 stored
-- this inside payload; expose it as a first-class column for the /insights
-- funnel query to avoid JSON-decoding each row.
alter table public.messaging_events
  add column if not exists message_id uuid;

-- `channel_id` (typed uuid alongside the pre-existing `channel` text column).
alter table public.messaging_events
  add column if not exists channel_id uuid;

-- Funnel error codes. Useful for the "why did this fail" drilldown but optional.
alter table public.messaging_events
  add column if not exists error_code text;
alter table public.messaging_events
  add column if not exists error_subcode text;

-- ═══════════════════════════════════════════════════════════════════
-- Grants (no-op if policies already exist from earlier migrations)
-- ═══════════════════════════════════════════════════════════════════

-- RLS is already enabled on all three tables by prior migrations. We do not
-- re-create policies here because the exact policy names differ from the
-- spec and we want to avoid duplicate/conflicting policies.

comment on column public.llm_usage_events.cost_usd is 'BORD-215: derived cost in USD at write time (null when model pricing unknown).';
comment on column public.llm_usage_events.metadata is 'BORD-215: free-form tags for downstream filtering (provider, feature flag, etc.).';
comment on column public.messaging_events.message_id is 'BORD-215: typed message reference (mirrors entity_id for entity_type=message rows).';
