-- BORD-342 Phase 1: inbound media columns on messages
-- Stores WhatsApp inbound media (image/video/audio/document/sticker) after the
-- webhook processor downloads the binary from Meta's CDN and re-hosts it in
-- our S3-compatible bucket. Best-effort — if the download fails we still
-- persist the message row with these columns NULL.

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS media_type text,       -- 'image' | 'video' | 'audio' | 'document' | 'sticker'
  ADD COLUMN IF NOT EXISTS media_url text,        -- public or signed URL to re-hosted asset
  ADD COLUMN IF NOT EXISTS media_s3_key text,     -- internal storage key (bucket/key)
  ADD COLUMN IF NOT EXISTS media_mime_type text,
  ADD COLUMN IF NOT EXISTS media_sha256 text,
  ADD COLUMN IF NOT EXISTS media_caption text,
  ADD COLUMN IF NOT EXISTS media_filename text,   -- for documents, from message.document.filename
  ADD COLUMN IF NOT EXISTS media_size_bytes integer;

-- Dedupe / lookup by sha256 within a workspace (Meta provides sha256 on the
-- metadata response, so we can short-circuit duplicate downloads if needed).
CREATE INDEX IF NOT EXISTS messages_media_sha256_idx
  ON messages(workspace_id, media_sha256)
  WHERE media_sha256 IS NOT NULL;

COMMENT ON COLUMN messages.media_type IS
  'BORD-342: WhatsApp inbound media kind (image/video/audio/document/sticker). NULL for text/button/interactive/etc.';
COMMENT ON COLUMN messages.media_url IS
  'BORD-342: Re-hosted (S3) public or signed URL. Meta CDN URLs are short-lived and cannot be stored.';
COMMENT ON COLUMN messages.media_s3_key IS
  'BORD-342: Internal storage key, format "{bucket}/{workspaceId}/{YYYY-MM-DD}/{messageId}-{hash}.{ext}".';
