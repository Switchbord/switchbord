-- Backfill Meta post/referral CTWA attribution rows and meta labels for
-- inbound WhatsApp messages that carried messages[].referral.source_type='post'.
-- The live webhook path now treats both ad and post referrals as operator-visible
-- Meta first-touch context; this migration covers conversations processed before
-- that behavior shipped.

begin;

with inbound_referrals as (
  select distinct on (m.workspace_id, m.conversation_id, coalesce(m.payload #>> '{ctwaReferral,sourceId}', m.payload #>> '{referral,source_id}', 'unknown'), m.id)
    m.workspace_id,
    m.conversation_id,
    m.contact_id,
    m.id as first_message_id,
    m.created_at as first_seen_at,
    coalesce(m.payload #>> '{ctwaReferral,provider}', 'meta_whatsapp_cloud') as provider,
    coalesce(m.payload #>> '{ctwaReferral,sourceType}', m.payload #>> '{referral,source_type}', 'unknown') as source_type,
    coalesce(m.payload #>> '{ctwaReferral,sourceId}', m.payload #>> '{referral,source_id}', 'unknown') as source_id,
    coalesce(m.payload #>> '{ctwaReferral,sourceUrl}', m.payload #>> '{referral,source_url}') as source_url,
    coalesce(m.payload #>> '{ctwaReferral,headline}', m.payload #>> '{referral,headline}') as headline,
    coalesce(m.payload #>> '{ctwaReferral,mediaType}', m.payload #>> '{referral,media_type}') as media_type,
    nullif(m.payload #>> '{referral,body}', '') as ad_body,
    case
      when coalesce(m.payload #>> '{ctwaReferral,imageUrl}', m.payload #>> '{referral,image_url}') ~* '^https://(?:[a-z0-9-]+\.)*(?:fbcdn\.net|cdninstagram\.com|fbsbx\.com)(?:/|$)'
      then coalesce(m.payload #>> '{ctwaReferral,imageUrl}', m.payload #>> '{referral,image_url}')
      else null
    end as image_url,
    m.payload #>> '{ctwaReferral,welcomeMessageText}' as welcome_message_text,
    coalesce(m.payload #> '{ctwaReferral,urlParams}', '{}'::jsonb) as url_params,
    m.payload #>> '{ctwaReferral,utm,source}' as utm_source,
    m.payload #>> '{ctwaReferral,utm,medium}' as utm_medium,
    m.payload #>> '{ctwaReferral,utm,campaign}' as utm_campaign,
    m.payload #>> '{ctwaReferral,utm,content}' as utm_content,
    m.payload #>> '{ctwaReferral,utm,term}' as utm_term,
    m.payload #>> '{ctwaReferral,fbclid}' as fbclid,
    coalesce(m.payload #> '{referral}', m.payload #> '{ctwaReferral}', '{}'::jsonb) as raw_referral
  from public.messages m
  where m.direction = 'inbound'
    and coalesce(m.payload #>> '{ctwaReferral,sourceType}', m.payload #>> '{referral,source_type}') in ('ad', 'post')
  order by
    m.workspace_id,
    m.conversation_id,
    coalesce(m.payload #>> '{ctwaReferral,sourceId}', m.payload #>> '{referral,source_id}', 'unknown'),
    m.id,
    m.created_at asc
), inserted_attributions as (
  insert into public.conversation_attributions (
    workspace_id,
    conversation_id,
    contact_id,
    first_message_id,
    provider,
    source_type,
    source_id,
    source_url,
    headline,
    media_type,
    ad_body_hash,
    ad_body_preview,
    image_url,
    welcome_message_text,
    url_params,
    utm_source,
    utm_medium,
    utm_campaign,
    utm_content,
    utm_term,
    fbclid,
    raw_referral,
    enrichment_status,
    enrichment_attempted_at,
    enrichment_error,
    first_seen_at,
    last_seen_at,
    updated_at
  )
  select
    workspace_id,
    conversation_id,
    contact_id,
    first_message_id,
    provider,
    source_type,
    source_id,
    source_url,
    headline,
    media_type,
    case when ad_body is null then null else encode(digest(ad_body, 'sha256'), 'hex') end,
    left(ad_body, 500),
    image_url,
    welcome_message_text,
    url_params,
    utm_source,
    utm_medium,
    utm_campaign,
    utm_content,
    utm_term,
    fbclid,
    raw_referral,
    case when source_type = 'post' then 'unavailable' else 'pending' end,
    case when source_type = 'post' then now() else null end,
    case when source_type = 'post' then 'source_type_not_ad' else null end,
    first_seen_at,
    first_seen_at,
    now()
  from inbound_referrals
  on conflict (workspace_id, conversation_id, provider, source_id, first_message_id)
  do update set
    contact_id = excluded.contact_id,
    source_type = excluded.source_type,
    source_url = excluded.source_url,
    headline = excluded.headline,
    media_type = excluded.media_type,
    ad_body_hash = excluded.ad_body_hash,
    ad_body_preview = excluded.ad_body_preview,
    image_url = excluded.image_url,
    welcome_message_text = excluded.welcome_message_text,
    url_params = excluded.url_params,
    utm_source = excluded.utm_source,
    utm_medium = excluded.utm_medium,
    utm_campaign = excluded.utm_campaign,
    utm_content = excluded.utm_content,
    utm_term = excluded.utm_term,
    fbclid = excluded.fbclid,
    raw_referral = excluded.raw_referral,
    enrichment_status = case
      when excluded.source_type = 'post' then 'unavailable'
      else public.conversation_attributions.enrichment_status
    end,
    enrichment_attempted_at = case
      when excluded.source_type = 'post' then coalesce(public.conversation_attributions.enrichment_attempted_at, excluded.enrichment_attempted_at)
      else public.conversation_attributions.enrichment_attempted_at
    end,
    enrichment_error = case
      when excluded.source_type = 'post' then coalesce(public.conversation_attributions.enrichment_error, 'source_type_not_ad')
      else public.conversation_attributions.enrichment_error
    end,
    last_seen_at = greatest(public.conversation_attributions.last_seen_at, excluded.last_seen_at),
    updated_at = now()
  returning workspace_id, conversation_id
), ensured_meta_labels as (
  insert into public.conversation_labels (workspace_id, name, color)
  select distinct workspace_id, 'meta', '#1877F2'
  from inserted_attributions
  on conflict (workspace_id, name) do nothing
  returning workspace_id, id
), meta_labels as (
  select workspace_id, id
  from ensured_meta_labels
  union
  select lbl.workspace_id, lbl.id
  from public.conversation_labels lbl
  where lbl.name = 'meta'
    and lbl.workspace_id in (select distinct workspace_id from inserted_attributions)
)
insert into public.conversation_label_links (conversation_id, label_id)
select distinct ia.conversation_id, ml.id
from inserted_attributions ia
join meta_labels ml on ml.workspace_id = ia.workspace_id
on conflict do nothing;

commit;
