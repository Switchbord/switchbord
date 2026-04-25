-- BORD-402: Backfill media_type (and caption/filename) for pre-BORD-342 inbound messages.
--
-- Pre-BORD-342 inbound webhook messages had media_type left NULL because the
-- column did not yet exist when those rows were written.  The raw WhatsApp
-- webhook payload is stored in the JSONB `payload` column and contains
-- everything we need to reconstruct the media metadata.
--
-- This migration is a pure data backfill and is idempotent: it only touches
-- rows where media_type IS NULL so re-running it is safe.

UPDATE messages
SET
    media_type    = payload->>'messageType',
    media_caption = COALESCE(
                        payload->'image'->>'caption',
                        payload->'video'->>'caption',
                        payload->'document'->>'caption'
                    ),
    media_filename = payload->'document'->>'filename'
WHERE
    media_type IS NULL
    AND direction = 'inbound'
    AND payload->>'messageType' IN ('image', 'video', 'audio', 'document', 'sticker');
