-- BORD-405: CTWA hardening — add enrichment audit columns, backfill the
-- `meta` conversation label on every conversation that has a CTWA attribution
-- row but is missing the label, and queue an enrichment job for any
-- attribution row whose Meta Ads metadata has not yet been resolved.
--
-- The webhook adapter already applies the `meta` label whenever a CTWA
-- inbound arrives (`packages/database/src/adapters/webhook.ts`). This
-- migration covers the historical races and any future code path that
-- creates a `conversation_attributions` row without going through the
-- inbound webhook pipeline.

begin;

-- 1. Add audit columns for the enrichment worker.
alter table public.conversation_attributions
  add column if not exists enrichment_attempted_at timestamptz,
  add column if not exists enrichment_error text;

-- 2. Ensure the workspace label exists for every workspace that has at least
--    one CTWA attribution.
insert into public.conversation_labels (workspace_id, name, color)
select distinct ca.workspace_id, 'meta', '#1877F2'
from public.conversation_attributions ca
on conflict (workspace_id, name) do nothing;

-- 3. Link the `meta` label to every CTWA-attributed conversation that
--    doesn't already have it. Idempotent thanks to the unique
--    (conversation_id, label_id) index already on conversation_label_links.
insert into public.conversation_label_links (conversation_id, label_id)
select ca.conversation_id, lbl.id
from public.conversation_attributions ca
join public.conversation_labels lbl
  on lbl.workspace_id = ca.workspace_id and lbl.name = 'meta'
left join public.conversation_label_links cll
  on cll.conversation_id = ca.conversation_id and cll.label_id = lbl.id
where cll.conversation_id is null
  and ca.source_type = 'ad';

-- 4. Queue ctwa.attribution.enrich jobs for every still-pending attribution.
--    Uses dedupe_key = ctwa.attribution.enrich:<attribution_id> so re-runs
--    are safe.
insert into public.outbox_jobs (
  workspace_id,
  job_type,
  status,
  priority,
  scheduled_at,
  attempt_count,
  max_attempts,
  dedupe_key,
  payload
)
select
  ca.workspace_id,
  'ctwa.attribution.enrich',
  'pending',
  20,
  now(),
  0,
  10,
  format('ctwa.attribution.enrich:%s', ca.id),
  jsonb_build_object(
    'attributionId', ca.id::text,
    'workspaceId', ca.workspace_id::text,
    'conversationId', ca.conversation_id::text,
    'sourceId', ca.source_id,
    'reason', 'backfill-2026-05-21'
  )
from public.conversation_attributions ca
where ca.source_type = 'ad'
  and ca.source_id is not null
  and ca.enrichment_status = 'pending'
on conflict (workspace_id, dedupe_key) do nothing;

commit;
