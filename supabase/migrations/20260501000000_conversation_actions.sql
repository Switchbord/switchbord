-- BORD-346: Pin / mute / close conversation actions
--
-- Adds three optional state columns to `conversations`:
--   * pinned_at    — null = unpinned; timestamp = pinned at that time (for stable sort)
--   * muted_until  — null = unmuted; timestamp (incl. 'infinity') = muted until then
--   * closed_at    — null = open; timestamp = closed at that time (hidden from
--                    default inbox view but still searchable + reopenable).
--
-- A partial index supports the pinned-first ordering in the threads list.

ALTER TABLE conversations
    ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ NULL;

ALTER TABLE conversations
    ADD COLUMN IF NOT EXISTS muted_until TIMESTAMPTZ NULL;

ALTER TABLE conversations
    ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS conversations_pinned_idx
    ON conversations (workspace_id, pinned_at DESC)
    WHERE pinned_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS conversations_closed_idx
    ON conversations (workspace_id, closed_at)
    WHERE closed_at IS NOT NULL;

COMMENT ON COLUMN conversations.pinned_at IS
    'BORD-346: when pinned (null = not pinned). Threads sort pinned first, then by last_message_at.';
COMMENT ON COLUMN conversations.muted_until IS
    'BORD-346: conversation muted until this timestamp (null = not muted). Used to suppress notifications.';
COMMENT ON COLUMN conversations.closed_at IS
    'BORD-346: when the conversation was closed (null = open). Closed threads are hidden from the default view.';
