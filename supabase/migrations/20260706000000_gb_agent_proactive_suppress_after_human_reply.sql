-- BORD: GB-Agent split-brain guard — suppress proactive drafts / auto-send after
-- a human operator replies.
--
-- Adds one column to gb_agent_workspace_settings:
--   proactive_draft_suppress_after_human_reply_minutes  integer
--     — after a HUMAN operator sends an outbound reply in a conversation,
--       suppress proactive drafts / auto-send for this many minutes so the
--       auto-responder can't fire a second reply right behind the operator.
--       Default 10. Range 0–1440 (0 = no time window; a human send still
--       cancels the in-flight pending job on the send path).
--
-- Design notes
-- ─────────────
-- • The value is clamped in the adapter (normalizeProactiveDraftSuppressAfter-
--   HumanReplyMinutes, 0–1440) and re-validated here with a CHECK so bad writes
--   fail loudly at the DB layer.
-- • The default (10) is applied to existing rows via the column default, which
--   is a deliberate behaviour change: from deploy onward, workspaces with
--   proactive drafts on will suppress the auto-responder for 10 minutes after
--   an operator reply. This is the whole point of the fix (live campaigns were
--   getting split-brain double-replies).
-- • Enforcement is server-side: the outbound send path cancels PENDING proactive
--   jobs on a human send; the proactive worker additionally skips generation
--   when a human outbound (created_by IS NOT NULL) exists within the window.

begin;

alter table public.gb_agent_workspace_settings
  add column if not exists proactive_draft_suppress_after_human_reply_minutes
    integer not null default 10
    check (
      proactive_draft_suppress_after_human_reply_minutes >= 0
      and proactive_draft_suppress_after_human_reply_minutes <= 1440
    );

comment on column public.gb_agent_workspace_settings.proactive_draft_suppress_after_human_reply_minutes is
  'After a HUMAN operator sends an outbound reply in a conversation, suppress proactive GB-Agent drafts / auto-send for this many minutes so the auto-responder cannot fire a second reply right behind the operator. Default 10. Range 0-1440 (0 = no time window; a human send still cancels the in-flight pending job).';

commit;
