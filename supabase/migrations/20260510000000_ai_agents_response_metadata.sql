begin;

alter table public.ai_agents
  add column if not exists metadata jsonb not null default '{}'::jsonb;

comment on column public.ai_agents.metadata is
  'Workspace-scoped non-secret agent metadata, including response-agent activation settings. Do not store API keys or bearer tokens here.';

commit;
