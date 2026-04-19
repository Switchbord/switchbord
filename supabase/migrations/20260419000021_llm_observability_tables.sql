-- BORD-216: Schema migrations for llm_usage_events, llm_model_pricing
-- Adds new columns, indexes, and constraints to match the observability schema spec.

-- ═══════════════════════════════════════════════════════════════════
-- llm_usage_events enhancements
-- ═══════════════════════════════════════════════════════════════════

-- Add cost_usd_micros column (cost in microdollars)
alter table public.llm_usage_events
  add column if not exists cost_usd_micros integer not null default 0;

-- Add occurred_at column for event-time indexing
alter table public.llm_usage_events
  add column if not exists occurred_at timestamptz not null default now();

-- Backfill occurred_at from created_at where null (should be all rows)
update public.llm_usage_events
  set occurred_at = created_at
  where occurred_at = '1970-01-01 00:00:00+00'
    and created_at is not null;

-- Make input_tokens / output_tokens NOT NULL with default 0
-- (they were created nullable; set default first then alter)
alter table public.llm_usage_events
  alter column input_tokens set default 0;
alter table public.llm_usage_events
  alter column input_tokens set not null;
alter table public.llm_usage_events
  alter column output_tokens set default 0;
alter table public.llm_usage_events
  alter column output_tokens set not null;

-- New indexes per spec
create index if not exists idx_llm_usage_events_workspace_occurred
  on public.llm_usage_events(workspace_id, occurred_at desc);
create index if not exists idx_llm_usage_events_workspace_source
  on public.llm_usage_events(workspace_id, source);
create index if not exists idx_llm_usage_events_workspace_model
  on public.llm_usage_events(workspace_id, model);

comment on column public.llm_usage_events.cost_usd_micros is 'BORD-216: Cost of the LLM call in microdollars (1 microdollar = $0.000001)';
comment on column public.llm_usage_events.occurred_at is 'BORD-216: Timestamp when the LLM call occurred';

-- ═══════════════════════════════════════════════════════════════════
-- llm_model_pricing enhancements
-- ═══════════════════════════════════════════════════════════════════

-- Add provider column (needed for per-provider pricing)
alter table public.llm_model_pricing
  add column if not exists provider text not null default 'openai';

-- Add input_cost_per_million (integer microdollars per 1M input tokens)
alter table public.llm_model_pricing
  add column if not exists input_cost_per_million integer not null default 0;

-- Add output_cost_per_million (integer microdollars per 1M output tokens)
alter table public.llm_model_pricing
  add column if not exists output_cost_per_million integer not null default 0;

-- Add effective_from (timestamptz version of effective_date for finer granularity)
alter table public.llm_model_pricing
  add column if not exists effective_from timestamptz not null default now();

-- Backfill new integer cost columns from existing numeric columns
-- Convert USD per 1M tokens → microdollars per 1M tokens (multiply by 1,000,000)
update public.llm_model_pricing
  set input_cost_per_million = (prompt_cost_per_million * 1000000)::integer
  where input_cost_per_million = 0
    and prompt_cost_per_million is not null
    and prompt_cost_per_million > 0;

update public.llm_model_pricing
  set output_cost_per_million = (completion_cost_per_million * 1000000)::integer
  where output_cost_per_million = 0
    and completion_cost_per_million is not null
    and completion_cost_per_million > 0;

-- Backfill effective_from from effective_date
update public.llm_model_pricing
  set effective_from = effective_date::timestamptz
  where effective_from = '1970-01-01 00:00:00+00'
    and effective_date is not null;

-- Add unique constraint on (provider, model, effective_from)
-- First drop the old model-only unique index if it conflicts
create unique index if not exists idx_llm_model_pricing_provider_model_eff
  on public.llm_model_pricing(provider, model, effective_from);

-- RLS: workspace members can read, service role can insert
alter table public.llm_model_pricing enable row level security;

create policy "Workspace members can read model pricing"
  on public.llm_model_pricing for select
  to authenticated
  using (true);

create policy "Service role can insert model pricing"
  on public.llm_model_pricing for insert
  to service_role
  with check (true);

comment on column public.llm_model_pricing.provider is 'BORD-216: LLM provider name (openai, anthropic, openrouter)';
comment on column public.llm_model_pricing.input_cost_per_million is 'BORD-216: Cost per 1M input tokens in microdollars';
comment on column public.llm_model_pricing.output_cost_per_million is 'BORD-216: Cost per 1M output tokens in microdollars';
comment on column public.llm_model_pricing.effective_from is 'BORD-216: Timestamp from which this pricing is effective';
