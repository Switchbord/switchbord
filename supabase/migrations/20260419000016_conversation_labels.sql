begin;

-- ─── BORD-135: Conversation labels — custom tags for organization ───
-- Per-workspace labels (e.g. "urgent", "billing", "support") that can be
-- attached to conversations for filtering and organization.

create table if not exists public.conversation_labels (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null,
  name             text not null,
  color            text not null default '#6366f1',
  created_at       timestamptz not null default now(),
  constraint conversation_labels_workspace_name_unique unique (workspace_id, name)
);

-- Index for listing labels by workspace
create index if not exists conversation_labels_workspace_id_idx
  on public.conversation_labels (workspace_id);

-- Join table linking conversations to labels
create table if not exists public.conversation_label_links (
  conversation_id  uuid not null references public.conversations(id) on delete cascade,
  label_id         uuid not null references public.conversation_labels(id) on delete cascade,
  constraint conversation_label_links_pkey primary key (conversation_id, label_id)
);

-- Index for looking up all labels on a conversation
create index if not exists conversation_label_links_conversation_id_idx
  on public.conversation_label_links (conversation_id);

-- Index for looking up all conversations with a given label
create index if not exists conversation_label_links_label_id_idx
  on public.conversation_label_links (label_id);

-- RLS policies for conversation_labels
alter table public.conversation_labels enable row level security;

create policy "Workspace members can read conversation labels"
  on public.conversation_labels for select
  using (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

create policy "Workspace members can insert conversation labels"
  on public.conversation_labels for insert
  with check (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

create policy "Workspace members can update conversation labels"
  on public.conversation_labels for update
  using (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  )
  with check (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

create policy "Workspace members can delete conversation labels"
  on public.conversation_labels for delete
  using (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

-- RLS policies for conversation_label_links
alter table public.conversation_label_links enable row level security;

create policy "Workspace members can read conversation label links"
  on public.conversation_label_links for select
  using (
    conversation_id in (
      select c.id from public.conversations c
      where c.workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
    )
  );

create policy "Workspace members can insert conversation label links"
  on public.conversation_label_links for insert
  with check (
    conversation_id in (
      select c.id from public.conversations c
      where c.workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
    )
    and label_id in (
      select l.id from public.conversation_labels l
      where l.workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
    )
  );

create policy "Workspace members can delete conversation label links"
  on public.conversation_label_links for delete
  using (
    conversation_id in (
      select c.id from public.conversations c
      where c.workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
    )
  );

comment on table public.conversation_labels is 'BORD-135: Custom labels/tags for organizing conversations within a workspace';
comment on table public.conversation_label_links is 'BORD-135: Join table linking conversations to their labels';

commit;
