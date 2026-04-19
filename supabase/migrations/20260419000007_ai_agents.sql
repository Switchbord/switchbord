begin;

-- Add index on workspace_id for ai_agents (for agent builder queries)
create index if not exists ai_agents_workspace_id_idx on public.ai_agents (workspace_id);

-- Adjust defaults to align with agent builder UI expectations
alter table public.ai_agents alter column model set default 'gpt-4o';
alter table public.ai_agents alter column max_tokens set default 4096;

-- Add updated_at trigger if not present
create or replace function public.handle_updated_at()
returns trigger as $$
begin
  new.updated_at = timezone('utc', now());
  return new;
end;
$$ language plpgsql;

drop trigger if exists ai_agents_updated_at on public.ai_agents;
create trigger ai_agents_updated_at
  before update on public.ai_agents
  for each row
  execute function public.handle_updated_at();

commit;
