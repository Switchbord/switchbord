-- BORD-157: Route incoming Meta webhooks to correct workspace by phone_number_id
-- Avoids readSingleWorkspace (env var) — each number maps to its workspace.

CREATE TABLE IF NOT EXISTS phone_number_routing (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_number_id text NOT NULL UNIQUE,  -- Meta phone number ID (15-digit)
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  waba_id text,
  display_phone_number text,  -- human-readable e.g. +39 02 1234 5678
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Backfill from existing channels (where phone_number_id is not a placeholder)
INSERT INTO phone_number_routing (phone_number_id, workspace_id, channel_id, waba_id, display_phone_number)
SELECT
  c.phone_number_id,
  c.workspace_id,
  c.id,
  c.waba_id,
  c.display_name
FROM channels c
WHERE c.phone_number_id IS NOT NULL
  AND c.phone_number_id NOT IN (
    '12345','123456123','default-phone','pnid-live-1',
    'waba-default','waba-1','waba-test-live','0',''
  )
ON CONFLICT (phone_number_id) DO NOTHING;

-- Index for fast webhook lookup
CREATE INDEX IF NOT EXISTS idx_phone_number_routing_phone_id
  ON phone_number_routing(phone_number_id)
  WHERE is_active = true;

-- RLS
ALTER TABLE phone_number_routing ENABLE ROW LEVEL SECURITY;

CREATE POLICY "workspace members can read routing"
  ON phone_number_routing FOR SELECT
  USING (app.has_workspace_access(workspace_id));

COMMENT ON TABLE phone_number_routing IS
  'BORD-157: Maps Meta phone_number_id to workspace_id for webhook routing. Replaces readSingleWorkspace in webhook ingestion.';
