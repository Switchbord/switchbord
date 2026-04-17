begin;

-- BORD-192: Auto-trigger agent.run on inbound WhatsApp messages
-- Adds channel-level auto-reply config, per-conversation human-handoff flag,
-- and a message_drafts table for proposed agent replies that require review.

-- ── channels: auto-reply mode + bound agent ─────────────────────────────

alter table public.channels
  add column if not exists auto_reply_mode text not null default 'off'
    check (auto_reply_mode in ('off', 'draft', 'auto_send'));

alter table public.channels
  add column if not exists auto_reply_agent_id uuid
    references public.ai_agents(id) on delete set null;

-- ── conversations: human-handoff flag ───────────────────────────────────

alter table public.conversations
  add column if not exists needs_human boolean not null default false;

-- ── message_drafts: pending agent-proposed replies ──────────────────────

create table if not exists public.message_drafts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  source text not null check (source in ('ai_agent', 'human')),
  agent_id uuid references public.ai_agents(id) on delete set null,
  content text not null,
  proposed_at timestamptz not null default timezone('utc', now()),
  accepted_by uuid references auth.users(id) on delete set null,
  accepted_at timestamptz,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'rejected', 'expired')),
  metadata jsonb not null default '{}'::jsonb
);

create index if not exists idx_message_drafts_conversation_status
  on public.message_drafts (conversation_id, status, proposed_at desc);

create index if not exists idx_message_drafts_workspace_created
  on public.message_drafts (workspace_id, proposed_at desc);

alter table public.message_drafts enable row level security;

create policy "workspace members can view message drafts"
  on public.message_drafts for select
  using (
    workspace_id in (
      select workspace_id from public.workspace_members
      where user_id = auth.uid()
    )
  );

create policy "workspace members can manage message drafts"
  on public.message_drafts for all
  using (
    workspace_id in (
      select workspace_id from public.workspace_members
      where user_id = auth.uid()
    )
  )
  with check (
    workspace_id in (
      select workspace_id from public.workspace_members
      where user_id = auth.uid()
    )
  );

commit;
