-- BORD-347: Contact presence — last_seen_at on contacts
--
-- Piggybacks on the existing inbound webhook pipeline: whenever a message from
-- a contact arrives, we bump `contacts.last_seen_at = message.timestamp`.
-- Online status is derived at query time as (now() - last_seen_at) < 2 minutes
-- so there is no per-contact ticker, no polling, no realtime fan-out.
--
-- Backfill from existing message history so the first load isn't blank.

ALTER TABLE contacts
    ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NULL;

-- Backfill: use the most recent inbound message per contact.
UPDATE contacts c
   SET last_seen_at = sub.max_created_at
  FROM (
      SELECT contact_id, MAX(created_at) AS max_created_at
        FROM messages
       WHERE direction = 'inbound'
       GROUP BY contact_id
  ) sub
 WHERE sub.contact_id = c.id
   AND c.last_seen_at IS NULL;

CREATE INDEX IF NOT EXISTS contacts_last_seen_idx
    ON contacts (workspace_id, last_seen_at DESC)
    WHERE last_seen_at IS NOT NULL;

COMMENT ON COLUMN contacts.last_seen_at IS
    'BORD-347: last time we saw ANY inbound signal from this contact. Bumped on every inbound message. Used to derive online/last-seen at query time; no polling or per-contact realtime.';
