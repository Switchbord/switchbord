-- Backfill/operator context for Meta's standard prefilled quote prompt.
--
-- Some Meta entry points send only a normal inbound text message such as
-- "Richiedi un preventivo o parla con un consulente di viaggi." without
-- messages[].referral or a later referral_conversion status. Persist a generic,
-- transparent attribution so operators still see Meta context while the card
-- states that no ad/form creative payload was provided.

begin;

with prompt_messages as (
  select distinct on (m.workspace_id, m.conversation_id)
    m.workspace_id,
    m.conversation_id,
    m.contact_id,
    m.id as message_id,
    m.created_at as first_seen_at,
    trim(m.body) as prompt_text
  from public.messages m
  where m.direction = 'inbound'
    and trim(m.body) = 'Richiedi un preventivo o parla con un consulente di viaggi.'
    and not (
      coalesce(m.payload, '{}'::jsonb) ? 'ctwaReferral'
      or coalesce(m.payload, '{}'::jsonb) ? 'referral'
    )
    and not exists (
      select 1
      from public.conversation_attributions ca
      where ca.workspace_id = m.workspace_id
        and ca.conversation_id = m.conversation_id
        and ca.provider = 'meta_whatsapp_cloud'
        and ca.source_type in ('ad', 'post', 'entrypoint_prompt', 'referral_conversion')
    )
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
    pm.workspace_id,
    pm.conversation_id,
    pm.contact_id,
    pm.message_id,
    'meta_whatsapp_cloud',
    'entrypoint_prompt',
    'standard-quote-consultant-prompt',
    null,
    'Messaggio precompilato Meta',
    null,
    null,
    left(pm.prompt_text, 500),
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
      'source_type', 'entrypoint_prompt',
      'source_id', 'standard-quote-consultant-prompt',
      'headline', 'Messaggio precompilato Meta',
      'prompt_text', pm.prompt_text,
      'message_id', pm.message_id
    ),
    'unavailable',
    now(),
    'meta_entrypoint_prompt_no_referral_payload',
    pm.first_seen_at,
    pm.first_seen_at,
    now()
  from prompt_messages pm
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
