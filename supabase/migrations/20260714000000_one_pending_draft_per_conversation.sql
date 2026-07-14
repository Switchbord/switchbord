-- BORD-944 Defect A: enforce "at most one PENDING message_draft per conversation"
-- as a hard DB invariant, closing the concurrency race where two parallel worker
-- lanes each SELECT-then-INSERT a pending draft for the same conversation (the
-- app-side supersede in recordConnectorDraftRunInSupabase is non-atomic, so
-- neither finalizer sees the other's uncommitted row → both land pending → amber
-- pile-up). The adapter is updated to catch a violation of this index and resolve
-- it (expire the prior pending row, newest wins); this index is the backstop that
-- makes the invariant impossible to violate regardless of interleaving.
--
-- Idempotent + safe to re-run. Collapses any existing dupes FIRST (keeping the
-- newest pending per conversation) so the unique index build cannot fail on
-- pre-existing violators, then creates the partial unique index.

-- 1) Collapse existing pending pile-ups: keep the newest pending per conversation,
--    expire the rest with an auditable reason (mirrors the operational backfill).
with ranked as (
  select id,
         row_number() over (partition by conversation_id order by proposed_at desc, id desc) as rn
  from public.message_drafts
  where status = 'pending'
)
update public.message_drafts d
set status = 'expired',
    metadata = coalesce(d.metadata, '{}'::jsonb)
      || jsonb_build_object('expiredReason', 'superseded_by_newer_draft_migration', 'expiredAt', now())
from ranked
where d.id = ranked.id
  and ranked.rn > 1
  and d.status = 'pending';

-- 2) Partial unique index: at most one pending draft per conversation.
--    Not CONCURRENTLY: this file runs inside the migration transaction, and the
--    dupes were just collapsed above in the same transaction, so the build is
--    safe and fast. (The migration runner wraps each file in a transaction;
--    CONCURRENTLY is not permitted there and is unnecessary at this table size.)
create unique index if not exists ux_message_drafts_one_pending_per_conversation
  on public.message_drafts (conversation_id)
  where status = 'pending';

comment on index public.ux_message_drafts_one_pending_per_conversation is
  'BORD-944 Defect A: at most one pending message_draft per conversation (closes the parallel-worker supersede race). Adapter catches violations and expires the prior pending row (newest wins).';
