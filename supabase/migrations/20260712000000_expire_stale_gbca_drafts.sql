-- ─────────────────────────────────────────────────────────────────────────
-- One-time backfill: expire stale / piled-up pending GBCA `message_drafts`.
--
-- Fix A: supersede stale/duplicate pending GBCA drafts.
--
-- The inbox tints a conversation "amber" whenever it has a `message_drafts`
-- row with status='pending' (route in ('draft_reply','human_review')). Two
-- lifecycle gaps let those rows pile up on prod (measured: 19,915 pending):
--
--   1. A HUMAN operator replied but the already-staged AI draft was never
--      touched, so the chat stayed amber forever. (~3,296 such stale drafts:
--      pending drafts with a later human outbound reply in the conversation.)
--   2. The connector finalizer inserted a fresh pending draft per inbound
--      without retiring the prior pending one(s), leaving 10-20 stacked
--      pending drafts on some conversations (the remainder of the pile-up).
--
-- The application code now enforces "at most one live AI draft per
-- conversation, and none once a human has replied" going forward. This
-- migration cleans up the existing backlog. It flips the affected rows to
-- status='expired' (already allowed by the status CHECK constraint) and MERGES
-- (never clobbers) an audit marker into the jsonb `metadata` recording WHY and
-- WHEN so the escalation/history is preserved. The amber tint keys purely off
-- status='pending', so this clears the amber with no UI change.
--
-- Both UPDATEs are idempotent (they only touch status='pending' rows) and can
-- be re-run safely. Run (a) first, then (b).
--
-- NOTE: migrations are applied manually/separately — do NOT assume this runs
-- automatically against prod.
-- ─────────────────────────────────────────────────────────────────────────

-- (a) Stale: a human operator already replied after the draft was proposed.
-- A "human reply" is an outbound message with a non-null created_by (operator
-- id); campaign/template/system sends carry created_by NULL and are excluded.
UPDATE public.message_drafts
SET
	status = 'expired',
	metadata = COALESCE(metadata, '{}'::jsonb)
		|| jsonb_build_object(
			'expiredReason', 'human_reply_takeover_backfill',
			'expiredAt', now()
		)
WHERE status = 'pending'
	AND EXISTS (
		SELECT 1
		FROM public.messages m
		WHERE m.conversation_id = message_drafts.conversation_id
			AND m.direction = 'outbound'
			AND m.created_by IS NOT NULL
			AND m.created_at > message_drafts.proposed_at
	);

-- (b) Pile-up collapse: for every conversation that still has more than one
-- pending draft, keep only the newest (max proposed_at, tiebreak by id) and
-- expire the rest. Uses row_number() partitioned by conversation to rank the
-- survivors; rn = 1 is the keeper, rn > 1 are the superseded rows.
WITH ranked AS (
	SELECT
		id,
		row_number() OVER (
			PARTITION BY conversation_id
			ORDER BY proposed_at DESC, id DESC
		) AS rn
	FROM public.message_drafts
	WHERE status = 'pending'
)
UPDATE public.message_drafts
SET
	status = 'expired',
	metadata = COALESCE(metadata, '{}'::jsonb)
		|| jsonb_build_object(
			'expiredReason', 'superseded_by_newer_draft_backfill',
			'expiredAt', now()
		)
FROM ranked
WHERE message_drafts.id = ranked.id
	AND ranked.rn > 1
	AND message_drafts.status = 'pending';
