-- BORD-718: minimal hot-path index hardening.
-- Keep this slice narrow: add only indexes that are missing from the live
-- catalog and backed by observed query paths / EXPLAIN evidence.

CREATE INDEX CONCURRENTLY IF NOT EXISTS messages_workspace_conversation_time_idx
  ON public.messages (workspace_id, conversation_id, created_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS webhook_events_workspace_channel_time_idx
  ON public.webhook_events (workspace_id, channel_id, received_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS responder_runs_workspace_conversation_time_idx
  ON public.responder_runs (workspace_id, conversation_id, created_at DESC);
