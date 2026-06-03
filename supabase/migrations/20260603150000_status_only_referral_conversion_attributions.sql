-- BORD: Backfill/operator-card support for Meta status-only referral conversions.
--
-- Meta can omit messages[].referral on the first inbound WhatsApp message but
-- still send later outbound status payloads with conversation.origin.type =
-- 'referral_conversion'. These rows are enough to prove the thread came from a
-- Meta entry point even though ad/form creative fields are unavailable.

begin;

with status_referrals as (
  select distinct on (
      m.workspace_id,
      m.conversation_id,
      coalesce(me.payload #>> '{conversation,id}', m.provider_message_id)
    )
    m.workspace_id,
    m.conversation_id,
    m.contact_id as status_contact_id,
    m.id as status_message_id,
    coalesce(me.payload #>> '{conversation,id}', m.provider_message_id) as source_id,
    me.id as message_event_id,
    me.created_at as status_seen_at,
    me.payload as status_payload
  from public.message_events me
  join public.messages m
    on m.id = me.message_id
   and m.workspace_id = me.workspace_id
  where me.event_type like 'provider.%'
    and me.payload #>> '{conversation,origin,type}' = 'referral_conversion'
    and coalesce(me.payload #>> '{conversation,id}', m.provider_message_id) is not null
  order by
    m.workspace_id,
    m.conversation_id,
    coalesce(me.payload #>> '{conversation,id}', m.provider_message_id),
    me.created_at asc
), first_inbound as (
  select distinct on (m.workspace_id, m.conversation_id)
    m.workspace_id,
    m.conversation_id,
    m.id as first_message_id,
    m.contact_id,
    m.created_at as first_seen_at
  from public.messages m
  where m.direction = 'inbound'
  order by m.workspace_id, m.conversation_id, m.created_at asc, m.id asc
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
    sr.workspace_id,
    sr.conversation_id,
    coalesce(fi.contact_id, sr.status_contact_id),
    coalesce(fi.first_message_id, sr.status_message_id),
    'meta_whatsapp_cloud',
    'referral_conversion',
    sr.source_id,
    null,
    'Meta referral conversion',
    null,
    null,
    null,
    null,
    null,
    '{}'::jsonb,
    null,
    null,
    null,
    null,
    null,
    null,
    jsonb_build_object(
      'source_type', 'referral_conversion',
      'source_id', sr.source_id,
      'whatsapp_conversation_id', sr.status_payload #>> '{conversation,id}',
      'message_event_id', sr.message_event_id,
      'provider_message_id', sr.status_payload ->> 'id',
      'origin_type', sr.status_payload #>> '{conversation,origin,type}',
      'raw_status', sr.status_payload
    ),
    'unavailable',
    now(),
    'status_only_referral_conversion_no_message_referral',
    coalesce(fi.first_seen_at, sr.status_seen_at),
    sr.status_seen_at,
    now()
  from status_referrals sr
  left join first_inbound fi
    on fi.workspace_id = sr.workspace_id
   and fi.conversation_id = sr.conversation_id
  where not exists (
    select 1
    from public.conversation_attributions ca
    where ca.workspace_id = sr.workspace_id
      and ca.conversation_id = sr.conversation_id
      and ca.provider = 'meta_whatsapp_cloud'
      and ca.source_type in ('ad', 'post', 'referral_conversion')
  )
  and not exists (
    select 1
    from public.messages referral_message
    where referral_message.workspace_id = sr.workspace_id
      and referral_message.conversation_id = sr.conversation_id
      and referral_message.direction = 'inbound'
      and (
        referral_message.payload ? 'ctwaReferral'
        or referral_message.payload ? 'referral'
      )
  )
  on conflict (workspace_id, conversation_id, provider, source_id, first_message_id) do nothing
  returning workspace_id, conversation_id
), ensured_meta_labels as (
  insert into public.conversation_labels (workspace_id, name, color)
  select distinct workspace_id, 'meta', '#1877F2'
  from inserted_attributions
  on conflict (workspace_id, name) do nothing
  returning id, workspace_id
), all_meta_labels as (
  select id, workspace_id
  from ensured_meta_labels
  union
  select lbl.id, lbl.workspace_id
  from public.conversation_labels lbl
  join inserted_attributions ia
    on ia.workspace_id = lbl.workspace_id
  where lbl.name = 'meta'
)
insert into public.conversation_label_links (workspace_id, conversation_id, label_id)
select distinct ia.workspace_id, ia.conversation_id, lbl.id
from inserted_attributions ia
join all_meta_labels lbl
  on lbl.workspace_id = ia.workspace_id
on conflict (conversation_id, label_id) do nothing;

commit;
