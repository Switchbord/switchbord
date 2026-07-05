-- GB-Agent proactive auto-send depth.
--
-- Keeps the existing auto-send-first behavior as the default (`1`) while
-- allowing an explicitly configured bounded autonomous chain (2–3 sends) for
-- cases where GB-Agent asks a missing-detail question and should answer once
-- the customer replies with that detail.

begin;

alter table public.gb_agent_workspace_settings
  add column if not exists proactive_draft_auto_send_max_depth integer not null default 1
    check (proactive_draft_auto_send_max_depth between 1 and 3);

comment on column public.gb_agent_workspace_settings.proactive_draft_auto_send_max_depth is
  'Maximum number of autonomous GB-Agent proactive auto-sends in one chain with no human operator intervention. Default 1 preserves auto-send-first behavior; range 1-3.';

commit;