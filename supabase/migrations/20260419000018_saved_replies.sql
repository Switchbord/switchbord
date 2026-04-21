begin;

-- ─── BORD-138: Saved replies — canned responses for quick insertion ───
-- Per-workspace saved replies / canned responses that operators can quickly
-- insert into conversations. Shortcut (e.g. "/hello") is optional but unique
-- per workspace when provided.

create table if not exists public.saved_replies (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null,
  name             text not null,
  body             text not null,
  shortcut         text,
  created_by       uuid references auth.users(id),
  created_at       timestamptz not null default now(),
  -- Shortcut uniqueness enforced via partial unique index (see below)
  updated_at       timestamptz
);

-- Index for listing saved replies by workspace
create index if not exists saved_replies_workspace_id_idx
  on public.saved_replies (workspace_id);

-- Index for shortcut lookups (also enforces uniqueness per workspace when shortcut is set)
create unique index if not exists saved_replies_workspace_shortcut_idx
  on public.saved_replies (workspace_id, shortcut)
  where shortcut is not null;

-- RLS policies for saved_replies
alter table public.saved_replies enable row level security;

create policy "Workspace members can read saved replies"
  on public.saved_replies for select
  using (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

create policy "Workspace members can insert saved replies"
  on public.saved_replies for insert
  with check (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

create policy "Workspace members can update saved replies"
  on public.saved_replies for update
  using (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  )
  with check (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

create policy "Workspace members can delete saved replies"
  on public.saved_replies for delete
  using (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

comment on table public.saved_replies is 'BORD-138: Saved replies / canned responses for quick message insertion';

commit;
