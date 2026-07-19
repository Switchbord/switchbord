begin;

alter table public.conversations
  add column if not exists robot_paused_until timestamptz null;

comment on column public.conversations.robot_paused_until is
  'Operator Pause Robot. null = robot may run; timestamptz = paused until that instant; infinity = paused until Unpause.';

-- Optional partial index for operator dashboards / debugging (not required for hot path if always another equality filter on id):
create index if not exists idx_conversations_workspace_robot_paused
  on public.conversations (workspace_id)
  where robot_paused_until is not null;

commit;
