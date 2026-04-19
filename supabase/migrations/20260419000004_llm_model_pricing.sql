-- BORD-225: LLM model pricing table for cost derivation
-- Stores per-model pricing used to calculate estimated costs from token usage.
-- Replaces the hardcoded MODEL_PRICING maps in rollup.ts and ai-insights.ts.

create table if not exists public.llm_model_pricing (
  id uuid primary key default gen_random_uuid(),
  model text unique not null,                  -- e.g. "gpt-4o", "claude-sonnet-4"
  prompt_cost_per_million numeric not null,     -- cost per 1M input tokens (USD)
  completion_cost_per_million numeric not null, -- cost per 1M output tokens (USD)
  effective_date date not null default current_date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Fast lookup by model name
create unique index if not exists idx_llm_model_pricing_model
  on public.llm_model_pricing(model);

comment on table public.llm_model_pricing is
  'BORD-225: Per-model LLM pricing for cost derivation from token counts';

-- ─── Seed data ───

insert into public.llm_model_pricing (model, prompt_cost_per_million, completion_cost_per_million) values
  ('gpt-4o',           2.50, 10.00),
  ('gpt-4o-mini',      0.15,  0.60),
  ('claude-sonnet-4',  3.00, 15.00),
  ('claude-haiku-3.5', 0.80,  4.00),
  ('llama-3.1-70b',    0.60,  0.80)
on conflict (model) do nothing;
