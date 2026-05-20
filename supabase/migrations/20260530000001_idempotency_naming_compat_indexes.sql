-- BORD-721 follow-up: helper indexes for idempotency naming transition
--
-- IMPORTANT:
-- - CREATE INDEX CONCURRENTLY cannot run inside a transaction block.
-- - Keep this migration standalone and non-transactional.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_webhook_events_idempotency_key
  ON public.webhook_events (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_outbox_jobs_workspace_id_idempotency_key
  ON public.outbox_jobs (workspace_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_account_alerts_workspace_id_idempotency_key
  ON public.account_alerts (workspace_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
