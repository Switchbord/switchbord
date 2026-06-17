begin;

-- BORD: hot-path indexes for inbound status-webhook processing under campaign load.
--
-- Every inbound Meta delivery-status webhook (sent/delivered/read, ~3 per
-- outbound message) runs applyProviderStatusUpdate, which looks up the matching
-- outbound row by (workspace_id, provider_message_id), and then
-- reconcileCampaignRecipientStatusInSupabase, which looks up the campaign
-- recipient by (workspace_id, message_id). Neither column was indexed for that
-- access pattern, so on a workspace with ~170k messages / ~69k campaign
-- recipients each lookup was a sequential scan (~3.6s and ~1.6s respectively).
-- During a 25k-send campaign the resulting 17-60s-per-job webhook processing
-- jammed the shared outbox queue (observed queueLatencyMs ~650,000), starving
-- message.dispatch and every other job and making the whole app sluggish.
--
-- These indexes turn both lookups into sub-millisecond index scans
-- (EXPLAIN ANALYZE: messages 3633ms -> 2.6ms, campaign_recipients 1568ms ->
-- 0.05ms). Partial (WHERE ... IS NOT NULL) to stay small and match the lookup,
-- which always filters on a non-null id.
--
-- NOTE: these were first created on prod with CREATE INDEX CONCURRENTLY (no
-- write lock on the live campaign). This migration uses plain CREATE INDEX
-- IF NOT EXISTS so it is a no-op where they already exist and still applies
-- cleanly to fresh/other environments. On a large fresh table it briefly locks
-- writes; acceptable for non-prod, and prod already has them.

create index if not exists idx_messages_workspace_provider_message_id
	on public.messages (workspace_id, provider_message_id)
	where provider_message_id is not null;

create index if not exists idx_campaign_recipients_workspace_message_id
	on public.campaign_recipients (workspace_id, message_id)
	where message_id is not null;

commit;
