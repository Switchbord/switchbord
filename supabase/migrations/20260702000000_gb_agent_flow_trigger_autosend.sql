-- BORD-818 follow-up: GB-Agent flow-completion trigger + auto-send-first —
-- workspace settings columns.
--
-- Adds three columns to gb_agent_workspace_settings:
--   proactive_draft_trigger_mode     text    — 'all_inbound' (default, BORD-818
--                                              behaviour: every new inbound
--                                              message triggers a draft) or
--                                              'flow_completion' (drafts fire
--                                              ONLY when the inbound is a
--                                              WhatsApp Flow completion, i.e.
--                                              payload.replyKind =
--                                              'interactive_flow', or its body
--                                              exactly matches a trigger
--                                              keyword).
--   proactive_draft_trigger_keywords text[]  — case-insensitive exact-match
--                                              keywords that also trigger a
--                                              draft in flow_completion mode
--                                              (e.g. 'sent' — the body WhatsApp
--                                              persists for nfm_reply Flow
--                                              completions).  Empty = flow
--                                              completions only.
--   proactive_draft_auto_send_first  boolean — when true, the worker may
--                                              auto-send the FIRST successful
--                                              flow-triggered draft per
--                                              conversation instead of leaving
--                                              it in the composer.
--
-- Design notes
-- ─────────────
-- • trigger_mode is validated with a CHECK constraint so bad writes fail loudly
--   at the DB layer; the adapter also validates against the domain const array.
-- • Keywords are stored lowercase-trimmed by the adapter; matching at trigger
--   time is trim + lowercase exact match on the inbound body.
-- • The column defaults ('all_inbound' / '{}' / false) preserve the exact
--   BORD-818 behaviour for existing workspaces — no behaviour change on deploy.

begin;

alter table public.gb_agent_workspace_settings
  add column if not exists proactive_draft_trigger_mode text not null default 'all_inbound'
    check (proactive_draft_trigger_mode in ('all_inbound','flow_completion')),
  add column if not exists proactive_draft_trigger_keywords text[] not null default '{}',
  add column if not exists proactive_draft_auto_send_first boolean not null default false;

comment on column public.gb_agent_workspace_settings.proactive_draft_trigger_mode is
  'all_inbound = BORD-818 behaviour (every new inbound triggers a proactive draft). flow_completion = drafts fire only for WhatsApp Flow completions (payload.replyKind = interactive_flow) or bodies exactly matching proactive_draft_trigger_keywords.';

comment on column public.gb_agent_workspace_settings.proactive_draft_trigger_keywords is
  'Case-insensitive exact-match keywords that also trigger a proactive draft when trigger_mode = flow_completion. Stored lowercase/trimmed. Empty array = flow completions only.';

comment on column public.gb_agent_workspace_settings.proactive_draft_auto_send_first is
  'When true, the worker may auto-send the FIRST successful flow-triggered proactive draft per conversation instead of leaving it in the composer.';

commit;
