-- Data retention configuration per workspace
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS
  data_retention_days integer DEFAULT 730; -- 2 years default

-- Mark contacts as deleted (soft delete for GDPR compliance)
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS
  deleted_at timestamptz DEFAULT NULL;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS
  deletion_requested_at timestamptz DEFAULT NULL;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS
  deletion_reason text DEFAULT NULL;

-- Index for retention queries
CREATE INDEX IF NOT EXISTS idx_contacts_deleted_at
  ON contacts(workspace_id, deleted_at)
  WHERE deleted_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_messages_created_at
  ON messages(workspace_id, created_at);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at
  ON audit_logs(workspace_id, created_at)
  WHERE workspace_id IS NOT NULL;

-- Comment documenting retention policy
COMMENT ON COLUMN workspaces.data_retention_days IS
  'GDPR Art.5(1)(e): Message/contact data retention in days. Default 730 (2 years). Audit logs always retained 7 years per regulatory minimum.';
