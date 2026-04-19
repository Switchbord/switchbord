-- BORD-228: Data retention policy columns on workspaces
-- Adds retention_days (nullable, null = keep forever) and data_retention_enabled

ALTER TABLE workspaces
  ADD COLUMN IF NOT EXISTS retention_days integer DEFAULT 365,
  ADD COLUMN IF NOT EXISTS data_retention_enabled boolean DEFAULT false NOT NULL;

COMMENT ON COLUMN workspaces.retention_days IS 'Number of days to retain data before automatic deletion. NULL means keep forever.';
COMMENT ON COLUMN workspaces.data_retention_enabled IS 'Whether automatic data retention sweep is active for this workspace.';

-- Indexes on created_at for tables that will be pruned by the retention sweep
CREATE INDEX IF NOT EXISTS idx_messaging_events_created_at ON messaging_events (created_at);
CREATE INDEX IF NOT EXISTS idx_conversations_created_at ON conversations (created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs (created_at);
