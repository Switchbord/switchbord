-- BORD-187: Workspace asset storage
-- Tracks uploaded files per workspace for the asset library.

CREATE TABLE IF NOT EXISTS asset_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  uploaded_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  bucket text NOT NULL,                    -- storage bucket name
  storage_key text NOT NULL,               -- path within bucket
  public_url text NOT NULL,                -- full public/signed URL
  thumb_url text,                          -- thumbnail URL (images only)
  file_name text NOT NULL,                 -- original filename
  content_type text NOT NULL,
  file_size_bytes integer NOT NULL,
  asset_type text NOT NULL                 -- 'logo' | 'image' | 'document' | 'video'
    CHECK (asset_type IN ('logo', 'image', 'document', 'video')),
  tags text[] DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE asset_files ENABLE ROW LEVEL SECURITY;

CREATE POLICY "workspace members can read assets"
  ON asset_files FOR SELECT
  USING (app.has_workspace_access(workspace_id));

CREATE POLICY "workspace members can insert assets"
  ON asset_files FOR INSERT
  WITH CHECK (app.has_workspace_access(workspace_id));

CREATE POLICY "workspace admins can delete assets"
  ON asset_files FOR DELETE
  USING (app.has_workspace_access(workspace_id));

CREATE INDEX idx_asset_files_workspace ON asset_files(workspace_id, created_at DESC);
CREATE INDEX idx_asset_files_type ON asset_files(workspace_id, asset_type);

-- Add logo_url + logo_thumb_url to workspaces
ALTER TABLE workspaces
  ADD COLUMN IF NOT EXISTS logo_url text,
  ADD COLUMN IF NOT EXISTS logo_thumb_url text;

COMMENT ON TABLE asset_files IS
  'BORD-187: Uploaded workspace assets — logos, images, documents, videos for template use.';
