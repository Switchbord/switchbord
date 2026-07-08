-- BORD-914: unread overlay on the first inbox page.
--
-- listConversationsKeyset now runs a second first-page query for unread,
-- non-archived conversations (WHERE workspace_id = ? AND unread_count > 0
-- AND archived_at IS NULL ORDER BY last_message_at DESC, id DESC LIMIT 500)
-- so unread conversations older than the recency window are never cut off.
-- This partial index makes that overlay query an index-only-ish range scan
-- and stays tiny: it contains only currently-unread, non-archived rows.
--
-- Plain CREATE INDEX (not CONCURRENTLY): Supabase migrations run inside a
-- transaction.
CREATE INDEX IF NOT EXISTS conversations_unread_overlay_idx
	ON public.conversations (workspace_id, last_message_at DESC, id DESC)
	WHERE unread_count > 0 AND archived_at IS NULL;
