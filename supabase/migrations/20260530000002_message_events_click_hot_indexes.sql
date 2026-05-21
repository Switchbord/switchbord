-- BORD-722: analytics/event hot index coverage for message_events and message_click_events
--
-- Non-transactional migration: CREATE INDEX CONCURRENTLY must run outside BEGIN/COMMIT.
-- These indexes are additive and tuned for workspace/time and message/time drilldowns.

CREATE INDEX CONCURRENTLY IF NOT EXISTS message_events_workspace_created_idx
  ON public.message_events (workspace_id, created_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS message_click_events_workspace_occurred_idx
  ON public.message_click_events (workspace_id, occurred_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS message_click_events_message_occurred_idx
  ON public.message_click_events (message_id, occurred_at DESC)
  WHERE message_id IS NOT NULL;
