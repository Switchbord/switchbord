begin;

-- ─── BORD: distinguish user-defined labels from auto-generated ones ───
-- The /inbox label filter pane renders every row in conversation_labels for the
-- workspace. Automation (CTWA 'meta' attribution backfills, campaign
-- `tag_conversation` route actions) creates labels in the same table with the
-- same shape as operator-created labels, so the filter pane fills up with
-- machine-generated tags (e.g. 'meta', campaign tag names) that operators never
-- chose. There was no column marking provenance.
--
-- Add an explicit `source` so the filter pane can show only operator-defined
-- labels while the labels themselves (and their badges on conversations) are
-- preserved. No labels are deleted.

alter table public.conversation_labels
  add column if not exists source text not null default 'user';

alter table public.conversation_labels
  drop constraint if exists conversation_labels_source_check;

alter table public.conversation_labels
  add constraint conversation_labels_source_check
  check (source in ('user', 'system'));

-- ── Backfill existing auto-generated labels as system ──────────────────────

-- 1. CTWA attribution label (created by the *_ctwa_*backfill migrations).
update public.conversation_labels
set source = 'system'
where source <> 'system'
  and name = 'meta'
  and color = '#1877F2';

-- 2. Campaign `tag_conversation` route-action labels. Campaign response routes
--    live in campaigns.metadata (jsonb). Any label whose name appears as a
--    labelName / tagLabel string anywhere in that workspace's campaign metadata
--    was created (or would be created) by automation, so mark it system.
--    Scoped per-workspace so a name reused as a genuine operator label in a
--    different workspace is unaffected.
with campaign_label_names as (
  select distinct
    c.workspace_id,
    btrim(name_value #>> '{}') as label_name
  from public.campaigns c
  cross join lateral jsonb_path_query(
    c.metadata,
    'strict $.**.labelName ? (@.type() == "string")'
  ) as name_value
  where c.metadata is not null
), all_campaign_label_names as (
  select workspace_id, label_name from campaign_label_names
  where label_name is not null and label_name <> ''
)
update public.conversation_labels lbl
set source = 'system'
from all_campaign_label_names n
where lbl.source <> 'system'
  and lbl.workspace_id = n.workspace_id
  and lbl.name = n.label_name;

comment on column public.conversation_labels.source is
  'BORD: label provenance — ''user'' (operator-created via label picker) or ''system'' (auto-created by automation: CTWA attribution, campaign tag_conversation actions). The /inbox filter pane shows only ''user'' labels; ''system'' labels still render as badges on conversations they are attached to.';

commit;
