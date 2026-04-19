begin;

-- ─── BORD-119: Internal conversation notes ───
-- Allows operators to add internal notes to conversations that are not sent
-- to the contact. Like Slack threads — internal discussion about a conversation.

create table if not exists public.conversation_notes (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null,
  conversation_id  uuid not null references public.conversations(id) on delete cascade,
  author_id        uuid not null references auth.users(id),
  body             text not null,
  deleted_at       timestamptz,          -- soft-delete marker; null = active
  created_at       timestamptz not null default now(),
  updated_at       timestamptz
);

-- Index for the common query pattern: list notes by workspace + conversation over time
create index if not exists conversation_notes_workspace_conversation_created_idx
  on public.conversation_notes (workspace_id, conversation_id, created_at);

-- Updated-at trigger for conversation_notes
drop trigger if exists conversation_notes_updated_at on public.conversation_notes;
create trigger conversation_notes_updated_at
  before update on public.conversation_notes
  for each row
  execute function public.handle_updated_at();

-- RLS policies
alter table public.conversation_notes enable row level security;

create policy "Workspace members can read conversation notes"
  on public.conversation_notes for select
  using (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
    and deleted_at is null
  );

create policy "Workspace members can insert conversation notes"
  on public.conversation_notes for insert
  with check (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

create policy "Note authors can update their own notes"
  on public.conversation_notes for update
  using (
    author_id = auth.uid()
    and deleted_at is null
  )
  with check (
    author_id = auth.uid()
  );

create policy "Note authors can delete their own notes"
  on public.conversation_notes for delete
  using (
    author_id = auth.uid()
  );

comment on table public.conversation_notes is 'BORD-119: Internal notes on conversations for team collaboration';

commit;
