begin;

-- BORD-229: Add implementer mode toggle to ai_agents.
-- When implementer_enabled is true, the agent can create operational artifacts
-- (templates, campaigns, journeys) from natural language descriptions.

alter table public.ai_agents
  add column if not exists implementer_enabled boolean not null default false;

comment on column public.ai_agents.implementer_enabled is 'When true, the agent can use the Implementer mode to create templates, campaigns, and journeys from natural language.';

commit;
