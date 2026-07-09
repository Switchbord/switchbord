-- Add explicit YOLO auto-send mode for GB-Agent proactive drafts.
--
-- This is intentionally separate from proactive_draft_auto_send_first:
-- auto_send_first keeps the existing flow_completion/keyword/continuation
-- behavior, while this opt-in allows plain all_inbound drafts to auto-send too.

alter table public.gb_agent_workspace_settings
  add column if not exists proactive_draft_auto_send_all_inbound boolean not null default false;

comment on column public.gb_agent_workspace_settings.proactive_draft_auto_send_all_inbound is
  'Dangerous YOLO opt-in: when true, successful plain all_inbound GB-Agent proactive drafts may be auto-sent without operator review. Human-review handoffs remain blocked.';
