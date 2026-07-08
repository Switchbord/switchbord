-- BORD-915: single-query inbox conversation-list read model.
--
-- The previous list path selected a page of conversations, then fanned out via
-- PostgREST for contacts, per-conversation latest messages, assignees, labels,
-- reviews, drafts, channels, campaigns, and attribution. On 200+ row first
-- pages this produced hundreds of HTTP/DB operations and amplified Supabase pool
-- incidents. This RPC returns the list projection in one PostgreSQL statement.
--
-- SECURITY: service-role/server adapters call this RPC today; it is still
-- workspace-scoped by p_workspace_id, and no selected-thread PII (clientContext,
-- contact context rows, full message history) is projected.

create or replace function public.list_inbox_conversation_projection(
  p_workspace_id uuid,
  p_limit integer default 200,
  p_cursor_last_message_at timestamptz default null,
  p_cursor_id uuid default null,
  p_include_archived boolean default false,
  p_archived_only boolean default false,
  p_groups_only boolean default false,
  p_label_ids uuid[] default null,
  p_label_names text[] default null,
  p_assignee_ids uuid[] default null,
  p_unread_overlay_limit integer default 500,
  p_max_total integer default 500
)
returns table (
  sort_bucket text,
  conversation_id uuid,
  conversation jsonb,
  contact jsonb,
  channel jsonb,
  latest_message jsonb,
  contact_tags jsonb,
  labels jsonb,
  assignees jsonb,
  review jsonb,
  gb_agent_draft jsonb,
  attribution jsonb,
  campaign jsonb
)
language sql
stable
as $$
with args as (
  select
    greatest(1, least(coalesce(p_limit, 200), 500))::int as page_limit,
    greatest(0, least(coalesce(p_unread_overlay_limit, 500), 500))::int as overlay_limit,
    greatest(1, least(coalesce(p_max_total, 500), 500))::int as max_total,
    array(select distinct label_id from unnest(coalesce(p_label_ids, '{}'::uuid[])) as requested_label_ids(label_id)) as raw_label_ids,
    array(select distinct label_name from unnest(coalesce(p_label_names, '{}'::text[])) as requested_label_names(label_name) where nullif(trim(label_name), '') is not null) as raw_label_names,
    array(select distinct assignee_id from unnest(coalesce(p_assignee_ids, '{}'::uuid[])) as requested_assignees(assignee_id)) as assignee_ids
), direct_labels as (
  select cl.id
  from args a
  join public.conversation_labels cl
    on cl.workspace_id = p_workspace_id
   and cl.id = any(a.raw_label_ids)
), named_labels as (
  select cl.id
  from args a
  join public.conversation_labels cl
    on cl.workspace_id = p_workspace_id
   and cl.name = any(a.raw_label_names)
), resolved_labels as (
  select id from direct_labels
  union
  select id from named_labels
), label_guard as (
  select
    coalesce(array_agg(distinct rl.id) filter (where rl.id is not null), '{}'::uuid[]) as label_ids,
    cardinality((select raw_label_ids from args)) + cardinality((select raw_label_names from args)) as requested_count,
    cardinality((select raw_label_ids from args)) as requested_direct_count,
    (select count(*)::int from direct_labels) as resolved_direct_count,
    cardinality((select raw_label_names from args)) as requested_name_count,
    (select count(*)::int from named_labels) as resolved_name_count
  from resolved_labels rl
), base as (
  select c.*
  from public.conversations c, args a, label_guard lg
  where c.workspace_id = p_workspace_id
    and (
      (not p_archived_only and (p_include_archived or c.archived_at is null))
      or (p_archived_only and c.archived_at is not null)
    )
    and (
      not p_groups_only
      or c.metadata->>'chatType' = 'group'
      or c.metadata->>'conversationType' = 'group'
      or c.metadata->>'type' = 'group'
      or c.metadata->>'isGroup' = 'true'
    )
    and (
      lg.requested_count = 0
      or (
        lg.resolved_direct_count = lg.requested_direct_count
        and lg.resolved_name_count = lg.requested_name_count
      )
    )
    and (
      lg.requested_count = 0
      or not exists (
        select 1
        from unnest(lg.label_ids) needed(label_id)
        where not exists (
          select 1
          from public.conversation_label_links link
          where link.workspace_id = p_workspace_id
            and link.conversation_id = c.id
            and link.label_id = needed.label_id
        )
      )
    )
    and (
      cardinality(a.assignee_ids) = 0
      or c.assignee_user_id = any(a.assignee_ids)
      or exists (
        select 1
        from public.conversation_assignees ca
        where ca.workspace_id = p_workspace_id
          and ca.conversation_id = c.id
          and ca.user_id = any(a.assignee_ids)
      )
    )
), recency_page as (
  select b.*, row_number() over (order by b.last_message_at desc, b.id desc) as ord
  from base b, args a
  where (
    p_cursor_last_message_at is null
    or p_cursor_id is null
    or b.last_message_at < p_cursor_last_message_at
    or (b.last_message_at = p_cursor_last_message_at and b.id < p_cursor_id)
  )
  order by b.last_message_at desc, b.id desc
  limit (select page_limit from args)
), unread_overlay as (
  select b.*, row_number() over (order by b.last_message_at desc, b.id desc) as ord
  from base b, args a, label_guard lg
  where p_cursor_last_message_at is null
    and p_cursor_id is null
    and not p_archived_only
    and lg.requested_count = 0
    and cardinality(a.assignee_ids) = 0
    and b.unread_count > 0
    and b.archived_at is null
    and not exists (select 1 from recency_page rp where rp.id = b.id)
  order by b.last_message_at desc, b.id desc
  limit (select overlay_limit from args)
), selected as (
  select 'recency'::text as sort_bucket, rp.*, rp.ord as bucket_ord
  from recency_page rp
  union all
  select 'unread_overlay'::text as sort_bucket, uo.*, uo.ord as bucket_ord
  from unread_overlay uo
  where (select count(*) from recency_page) + uo.ord <= (select max_total from args)
), latest_message as (
  select distinct on (m.conversation_id)
    m.conversation_id,
    to_jsonb(m) as row_json
  from public.messages m
  join selected s on s.id = m.conversation_id and s.workspace_id = m.workspace_id
  order by m.conversation_id, m.created_at desc, m.id desc
), first_referral as (
  select distinct on (m.conversation_id)
    m.conversation_id,
    to_jsonb(m) as row_json
  from public.messages m
  join selected s on s.id = m.conversation_id and s.workspace_id = m.workspace_id
  where m.direction = 'inbound'
    and (
      m.payload ? 'ctwaReferral'
      or m.payload ? 'referral'
    )
  order by m.conversation_id, m.created_at asc, m.id asc
), contact_tag_rows as (
  select
    s.id as conversation_id,
    coalesce(jsonb_agg(
      jsonb_build_object(
        'id', t.id,
        'label', t.label,
        'tone', t.tone
      ) order by t.label
    ) filter (where t.id is not null), '[]'::jsonb) as contact_tags
  from selected s
  left join public.contact_tag_links ctl
    on ctl.contact_id = s.contact_id
  left join public.tags t
    on t.workspace_id = s.workspace_id
   and t.id = ctl.tag_id
  group by s.id
), label_rows as (
  select
    s.id as conversation_id,
    coalesce(jsonb_agg(
      jsonb_build_object(
        'id', cl.id,
        'workspace_id', cl.workspace_id,
        'name', cl.name,
        'color', cl.color,
        'created_at', cl.created_at
      ) order by cl.name
    ) filter (where cl.id is not null), '[]'::jsonb) as labels
  from selected s
  left join public.conversation_label_links link
    on link.workspace_id = s.workspace_id
   and link.conversation_id = s.id
  left join public.conversation_labels cl
    on cl.workspace_id = s.workspace_id
   and cl.id = link.label_id
  group by s.id
), assignment_ids as (
  select s.id as conversation_id, s.assignee_user_id as user_id, 0 as ord
  from selected s
  where s.assignee_user_id is not null
  union all
  select ca.conversation_id, ca.user_id, 1 as ord
  from public.conversation_assignees ca
  join selected s on s.workspace_id = ca.workspace_id and s.id = ca.conversation_id
), unique_assignment_ids as (
  select conversation_id, user_id, min(ord) as ord
  from assignment_ids
  group by conversation_id, user_id
), assignee_rows as (
  select
    ids.conversation_id,
    coalesce(jsonb_agg(
      jsonb_build_object(
        'id', ids.user_id,
        'name', coalesce(nullif(trim(concat_ws(' ', wm.first_name, wm.last_name)), ''), wm.email, 'User ' || left(ids.user_id::text, 8)),
        'email', coalesce(wm.email, ids.user_id::text),
        'avatar', wm.avatar_url,
        'role', coalesce(wm.role::text, 'agent')
      ) order by ids.ord, coalesce(wm.email, ids.user_id::text)
    ), '[]'::jsonb) as assignees
  from unique_assignment_ids ids
  left join public.workspace_members wm
    on wm.workspace_id = p_workspace_id
   and wm.user_id = ids.user_id
  group by ids.conversation_id
), review_rows as (
  select distinct on (r.conversation_id)
    r.conversation_id,
    jsonb_build_object(
      'id', r.id,
      'assigned_by', r.assigned_by,
      'assigned_at', r.assigned_at,
      'closed_by', r.closed_by,
      'closed_at', r.closed_at,
      'note_id', r.note_id
    ) as review
  from public.conversation_review_requests r
  join selected s on s.workspace_id = r.workspace_id and s.id = r.conversation_id
  where r.closed_at is null
  order by r.conversation_id, r.created_at desc
), draft_candidates as (
  select distinct on (d.conversation_id)
    d.conversation_id,
    d.id,
    case
      when d.route = 'human_review' or d.metadata->>'status' = 'human_review' then 'human_review'
      when d.route = 'draft_reply' then 'ready'
      else null
    end as status,
    d.proposed_at,
    d.metadata
  from public.message_drafts d
  join selected s on s.workspace_id = d.workspace_id and s.id = d.conversation_id
  where d.status = 'pending'
    and (
      d.metadata->'connector'->>'id' = 'gb-customer-agent'
      or d.metadata->'connectorResponse'->>'connectorId' = 'gb-customer-agent'
    )
  order by d.conversation_id, d.proposed_at desc
), draft_rows as (
  select
    dc.conversation_id,
    case
      when dc.status is null then null
      when exists (
        select 1
        from public.messages hm
        where hm.workspace_id = p_workspace_id
          and hm.conversation_id = dc.conversation_id
          and hm.direction = 'outbound'
          and hm.created_by is not null
          and hm.created_at >= dc.proposed_at
      ) then null
      else jsonb_build_object('id', dc.id, 'status', dc.status, 'proposed_at', dc.proposed_at)
    end as gb_agent_draft
  from draft_candidates dc
), attribution_rows as (
  select distinct on (a.conversation_id)
    a.conversation_id,
    jsonb_build_object(
      'conversation_id', a.conversation_id,
      'source_type', a.source_type,
      'source_id', a.source_id,
      'ctwa_clid', a.ctwa_clid,
      'source_url', a.source_url,
      'headline', a.headline,
      'media_type', a.media_type,
      'ad_body_preview', a.ad_body_preview,
      'image_url', a.image_url,
      'welcome_message_text', a.welcome_message_text,
      'enrichment_status', a.enrichment_status,
      'enrichment_attempted_at', a.enrichment_attempted_at,
      'enrichment_error', a.enrichment_error,
      'meta_ad_id', a.meta_ad_id,
      'meta_ad_name', a.meta_ad_name,
      'meta_adset_id', a.meta_adset_id,
      'meta_adset_name', a.meta_adset_name,
      'meta_campaign_id', a.meta_campaign_id,
      'meta_campaign_name', a.meta_campaign_name,
      'creative_id', a.creative_id,
      'creative_name', a.creative_name,
      'utm_source', a.utm_source,
      'utm_medium', a.utm_medium,
      'utm_campaign', a.utm_campaign,
      'utm_content', a.utm_content,
      'utm_term', a.utm_term,
      'fbclid', a.fbclid,
      'first_seen_at', a.first_seen_at
    ) as attribution
  from public.conversation_attributions a
  join selected s on s.workspace_id = a.workspace_id and s.id = a.conversation_id
  order by a.conversation_id, a.first_seen_at asc nulls last, a.id asc
), campaign_rows as (
  select
    s.id as conversation_id,
    case when cp.id is null then null else jsonb_build_object('id', cp.id, 'name', cp.name) end as campaign
  from selected s
  left join public.campaigns cp
    on cp.workspace_id = s.workspace_id
   and cp.id = s.campaign_id
)
select
  s.sort_bucket,
  s.id as conversation_id,
  to_jsonb(s) - 'sort_bucket' - 'bucket_ord' - 'ord' as conversation,
  to_jsonb(ct) as contact,
  jsonb_build_object(
    'id', ch.id,
    'provider', ch.provider,
    'display_name', ch.display_name
  ) as channel,
  lm.row_json as latest_message,
  coalesce(ctr.contact_tags, '[]'::jsonb) as contact_tags,
  coalesce(lr.labels, '[]'::jsonb) as labels,
  coalesce(ar.assignees, '[]'::jsonb) as assignees,
  rr.review,
  dr.gb_agent_draft,
  coalesce(attr.attribution, (
    select jsonb_build_object(
      'conversation_id', fr.conversation_id,
      'message', fr.row_json
    )
    from first_referral fr
    where fr.conversation_id = s.id
  )) as attribution,
  cr.campaign
from selected s
join public.contacts ct
  on ct.workspace_id = s.workspace_id
 and ct.id = s.contact_id
left join public.channels ch
  on ch.workspace_id = s.workspace_id
 and ch.id = s.channel_id
left join latest_message lm on lm.conversation_id = s.id
left join contact_tag_rows ctr on ctr.conversation_id = s.id
left join label_rows lr on lr.conversation_id = s.id
left join assignee_rows ar on ar.conversation_id = s.id
left join review_rows rr on rr.conversation_id = s.id
left join draft_rows dr on dr.conversation_id = s.id
left join attribution_rows attr on attr.conversation_id = s.id
left join campaign_rows cr on cr.conversation_id = s.id
order by
  case when s.sort_bucket = 'recency' then 0 else 1 end,
  s.bucket_ord;
$$;

comment on function public.list_inbox_conversation_projection(
  uuid,
  integer,
  timestamptz,
  uuid,
  boolean,
  boolean,
  boolean,
  uuid[],
  text[],
  uuid[],
  integer,
  integer
) is 'BORD-915: single-statement inbox list projection replacing PostgREST fanout for conversation list pages.';

create index if not exists messages_workspace_conversation_created_id_desc_idx
  on public.messages (workspace_id, conversation_id, created_at desc, id desc);

create index if not exists messages_workspace_conversation_inbound_created_idx
  on public.messages (workspace_id, conversation_id, created_at asc, id asc)
  where direction = 'inbound';

create index if not exists message_drafts_workspace_conversation_pending_proposed_idx
  on public.message_drafts (workspace_id, conversation_id, proposed_at desc)
  where status = 'pending';

create index if not exists conversation_review_requests_open_workspace_conversation_idx
  on public.conversation_review_requests (workspace_id, conversation_id, created_at desc)
  where closed_at is null;

create index if not exists conversation_label_links_workspace_conversation_idx
  on public.conversation_label_links (workspace_id, conversation_id);

create index if not exists conversation_label_links_workspace_label_idx
  on public.conversation_label_links (workspace_id, label_id, conversation_id);

create index if not exists conversation_attributions_workspace_conversation_first_seen_idx
  on public.conversation_attributions (workspace_id, conversation_id, first_seen_at asc, id asc);
