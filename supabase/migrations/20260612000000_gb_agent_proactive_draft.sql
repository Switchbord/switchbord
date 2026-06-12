-- BORD-818: GB-Agent proactive draft — workspace settings columns.
--
-- Adds three columns to gb_agent_workspace_settings:
--   proactive_draft_enabled       boolean — master toggle
--   proactive_draft_delay_seconds smallint — how many seconds after the inbound
--                                            arrives before the worker job fires
--   proactive_draft_label_filters text[]   — when non-empty, only conversations
--                                            that carry at least one of these
--                                            conversation-label names trigger the
--                                            proactive draft job.  Empty array = all.
--
-- Design notes
-- ─────────────
-- • Delay is modelled as a DB-owned signed integer (seconds) stored in
--   gb_agent_workspace_settings.  The webhook.ts adapter computes
--   scheduled_at = NOW() + delay and passes it to queueOutboxJobInSupabase.
-- • Label filtering is a text[] of label *names* (case-insensitive match at
--   trigger time against conversation_label_links → conversation_labels.name).
--   Storing names (not IDs) keeps the setting human-readable and stable across
--   workspace replication; the adapter resolves IDs at trigger time.
-- • The column defaults (false / 10 / '{}') mean existing workspaces silently
--   opt-out — no behaviour change on deploy.

begin;

-- ── proactive_draft_enabled ──────────────────────────────────────────────────
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where  table_schema = 'public'
      and  table_name   = 'gb_agent_workspace_settings'
      and  column_name  = 'proactive_draft_enabled'
  ) then
    alter table public.gb_agent_workspace_settings
      add column proactive_draft_enabled boolean not null default false;
  end if;
end $$;

comment on column public.gb_agent_workspace_settings.proactive_draft_enabled is
  'When true, a connector.draft_run job is automatically queued on every new inbound message (subject to label_filters). The draft lands in the inbox composer before the operator arrives.';

-- ── proactive_draft_delay_seconds ────────────────────────────────────────────
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where  table_schema = 'public'
      and  table_name   = 'gb_agent_workspace_settings'
      and  column_name  = 'proactive_draft_delay_seconds'
  ) then
    alter table public.gb_agent_workspace_settings
      add column proactive_draft_delay_seconds smallint not null default 10
        constraint gb_agent_ws_proactive_delay_range
          check (proactive_draft_delay_seconds >= 0 and proactive_draft_delay_seconds <= 300);
  end if;
end $$;

comment on column public.gb_agent_workspace_settings.proactive_draft_delay_seconds is
  'Seconds to wait after an inbound message arrives before firing the proactive draft job. Default 10. Max 300 (5 min).';

-- ── proactive_draft_label_filters ────────────────────────────────────────────
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where  table_schema = 'public'
      and  table_name   = 'gb_agent_workspace_settings'
      and  column_name  = 'proactive_draft_label_filters'
  ) then
    alter table public.gb_agent_workspace_settings
      add column proactive_draft_label_filters text[] not null default '{}';
  end if;
end $$;

comment on column public.gb_agent_workspace_settings.proactive_draft_label_filters is
  'When non-empty, proactive drafts only fire for conversations that have at least one of these label names attached. Empty array = all conversations. Case-insensitive match.';

commit;
