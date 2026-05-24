-- BORD-761: Template version performance rollups for API/UI analytics.

create index if not exists idx_messages_workspace_template_version_created
  on public.messages(workspace_id, template_version_id, created_at)
  where template_version_id is not null;

create index if not exists idx_campaign_recipients_workspace_template_version_campaign
  on public.campaign_recipients(workspace_id, template_version_id, campaign_id)
  where template_version_id is not null;

create index if not exists idx_campaign_recipients_workspace_message_template_version
  on public.campaign_recipients(workspace_id, message_id, template_version_id)
  where message_id is not null and template_version_id is not null;

create index if not exists idx_template_version_events_workspace_version_type_created
  on public.template_version_events(workspace_id, template_version_id, event_type, created_at)
  where template_version_id is not null;

create or replace function public.get_template_version_performance_rollups(
  p_workspace_id uuid,
  p_start_date date default null,
  p_end_date date default null
)
returns table (
  workspace_id uuid,
  template_id uuid,
  template_version_id uuid,
  template_name text,
  version_number integer,
  channel_id uuid,
  campaign_id uuid,
  rollup_date date,
  send_count integer,
  delivered_count integer,
  read_count integer,
  failed_count integer,
  replied_count integer,
  conversion_proxy_count integer,
  status_events jsonb,
  quality_events jsonb
)
language sql
stable
security definer
set search_path = public, app
as $$
  with base as (
    select
      m.workspace_id,
      tv.template_id,
      tv.id as template_version_id,
      t.name as template_name,
      tv.version_number,
      m.channel_id,
      recipient_rollup.campaign_id,
      date_trunc('day', m.created_at)::date as rollup_date,
      m.status::text as message_status,
      recipient_rollup.status::text as campaign_recipient_status,
      (
        recipient_rollup.responded_at is not null
        or recipient_rollup.response_inbound_message_id is not null
      ) as replied,
      (
        recipient_rollup.responded_at is not null
        or recipient_rollup.response_inbound_message_id is not null
        or recipient_rollup.response_button_id is not null
      ) as conversion_proxy
    from public.messages m
    join public.template_versions tv
      on tv.id = m.template_version_id
     and tv.workspace_id = m.workspace_id
    join public.templates t
      on t.id = tv.template_id
     and t.workspace_id = tv.workspace_id
    left join lateral (
      select
        cr.campaign_id,
        cr.status,
        cr.responded_at,
        cr.response_inbound_message_id,
        cr.response_button_id
      from public.campaign_recipients cr
      where cr.workspace_id = m.workspace_id
        and cr.message_id = m.id
        and cr.template_version_id = m.template_version_id
      order by cr.created_at desc
      limit 1
    ) recipient_rollup on true
    where m.workspace_id = p_workspace_id
      and m.direction = 'outbound'
      and m.send_mode = 'template'
      and m.template_version_id is not null
      and (p_start_date is null or m.created_at >= p_start_date::timestamptz)
      and (p_end_date is null or m.created_at < (p_end_date + 1)::timestamptz)
  ), grouped as (
    select
      base.workspace_id,
      base.template_id,
      base.template_version_id,
      base.template_name,
      base.version_number,
      base.channel_id,
      base.campaign_id,
      base.rollup_date,
      count(*)::integer as send_count,
      count(*) filter (
        where base.message_status in ('delivered', 'read')
           or base.campaign_recipient_status in ('delivered', 'read')
      )::integer as delivered_count,
      count(*) filter (
        where base.message_status = 'read'
           or base.campaign_recipient_status = 'read'
      )::integer as read_count,
      count(*) filter (
        where base.message_status = 'failed'
           or base.campaign_recipient_status = 'failed'
      )::integer as failed_count,
      count(*) filter (where base.replied)::integer as replied_count,
      count(*) filter (where base.conversion_proxy)::integer as conversion_proxy_count
    from base
    group by
      base.workspace_id,
      base.template_id,
      base.template_version_id,
      base.template_name,
      base.version_number,
      base.channel_id,
      base.campaign_id,
      base.rollup_date
  )
  select
    grouped.workspace_id,
    grouped.template_id,
    grouped.template_version_id,
    grouped.template_name,
    grouped.version_number,
    grouped.channel_id,
    grouped.campaign_id,
    grouped.rollup_date,
    grouped.send_count,
    grouped.delivered_count,
    grouped.read_count,
    grouped.failed_count,
    grouped.replied_count,
    grouped.conversion_proxy_count,
    coalesce(status_rollup.status_events, '[]'::jsonb) as status_events,
    coalesce(quality_rollup.quality_events, '[]'::jsonb) as quality_events
  from grouped
  left join lateral (
    select jsonb_agg(
      jsonb_build_object(
        'event_type', event.event_type,
        'field', event.field,
        'new_values', event.new_values,
        'created_at', event.created_at
      )
      order by event.created_at
    ) as status_events
    from public.template_version_events event
    where event.workspace_id = grouped.workspace_id
      and event.template_version_id = grouped.template_version_id
      and (
        event.event_type = 'template.webhook.message_template_status_update'
        or event.field = 'message_template_status_update'
      )
      and event.created_at >= grouped.rollup_date::timestamptz
      and event.created_at < (grouped.rollup_date + 1)::timestamptz
  ) status_rollup on true
  left join lateral (
    select jsonb_agg(
      jsonb_build_object(
        'event_type', event.event_type,
        'field', event.field,
        'new_values', event.new_values,
        'created_at', event.created_at
      )
      order by event.created_at
    ) as quality_events
    from public.template_version_events event
    where event.workspace_id = grouped.workspace_id
      and event.template_version_id = grouped.template_version_id
      and (
        event.event_type = 'template.webhook.message_template_quality_update'
        or event.field = 'message_template_quality_update'
      )
      and event.created_at >= grouped.rollup_date::timestamptz
      and event.created_at < (grouped.rollup_date + 1)::timestamptz
  ) quality_rollup on true
  order by grouped.rollup_date desc, grouped.template_name, grouped.version_number, grouped.channel_id, grouped.campaign_id;
$$;

comment on function public.get_template_version_performance_rollups(uuid, date, date) is
  'BORD-761 API/UI-ready template version performance rollups grouped by workspace/template/template_version/channel/campaign/day. Caveats: replied_count and conversion_proxy_count are campaign-recipient response proxies and are zero for non-campaign sends without a linked campaign_recipient; conversion_proxy_count is not a true business conversion metric. Provider delivery/read/failed webhooks can arrive after the send day, so recent daily status rollups may change as delayed status webhooks are reconciled.';

revoke all on function public.get_template_version_performance_rollups(uuid, date, date) from public;
revoke execute on function public.get_template_version_performance_rollups(uuid, date, date) from anon, authenticated;
grant execute on function public.get_template_version_performance_rollups(uuid, date, date) to service_role;
