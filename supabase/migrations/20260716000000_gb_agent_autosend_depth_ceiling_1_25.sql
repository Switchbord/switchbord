-- Widen GB-Agent proactive auto-send depth ceiling from 1–3 to 1–25.
--
-- App/API/worker/adapter were raised to 1–25 in v0.18.118 (#1569) so the
-- settings dropdown offers 1,2,3,4,5,10,25, but the Postgres CHECK stayed at
-- `between 1 and 3`. Saving any depth > 3 therefore hits
-- `gb_agent_workspace_settings_proactive_draft_auto_send_max_check` (23514)
-- and the settings route returns `gb_agent_settings_update_failed`.
--
-- Idempotent: drops the constraining CHECK by name, re-adds at the new
-- ceiling. Existing rows (values 1–3) remain valid.

begin;

alter table public.gb_agent_workspace_settings
  drop constraint if exists
    gb_agent_workspace_settings_proactive_draft_auto_send_max_check;

alter table public.gb_agent_workspace_settings
  add constraint
    gb_agent_workspace_settings_proactive_draft_auto_send_max_check
    check (proactive_draft_auto_send_max_depth between 1 and 25);

comment on column public.gb_agent_workspace_settings.proactive_draft_auto_send_max_depth is
  'Maximum number of autonomous GB-Agent proactive auto-sends in one chain with no human operator intervention. Default 1 preserves auto-send-first behavior; range 1-25.';

commit;
