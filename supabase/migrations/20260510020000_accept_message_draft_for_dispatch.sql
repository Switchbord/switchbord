begin;

-- Ensure the operator attribution column exists before the RPC references it.
-- This is intentionally idempotent because some environments may apply the
-- column migration before this one while fresh databases apply in filename order.
alter table public.messages
  add column if not exists created_by uuid default null;

-- BORD-644: DB-owned, transactional draft accept/send finalizer.
--
-- The operator accept path must not be implemented as app-side multi-step
-- Supabase writes. This function owns the whole state transition in a single
-- Postgres transaction so retries/double-clicks are idempotent and partial
-- states cannot escape:
--   pending draft -> accepted draft + outbound message + message.dispatch job
--
-- Invariants:
-- - no accepted draft without an outbound message id and dispatch job
-- - no dispatch job unless this draft is accepted
-- - workspace/conversation/contact/channel are asserted inside the DB
-- - send eligibility for freeform WhatsApp is fail-closed before any writes
-- Canonical lock order for this transaction: message_drafts -> conversations -> contacts.
-- It matches the operator review boundary and prevents app-side partial states.

create or replace function public.accept_message_draft_for_dispatch(
  p_workspace_id uuid,
  p_conversation_id uuid,
  p_draft_id uuid,
  p_user_id uuid,
  p_author_label text default 'Operator'
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := timezone('utc', now());
  v_draft public.message_drafts%rowtype;
  v_conversation record;
  v_channel record;
  v_contact record;
  v_client_message_id text := 'draft:' || p_draft_id::text;
  v_message_id uuid;
  v_outbox_job_id uuid;
  v_existing_message_id uuid;
  v_existing_outbox_job_id uuid;
  v_metadata jsonb;
  v_channel_provider text;
  v_service_window_closes_at timestamptz;
begin
  if not exists (
    select 1
    from public.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and wm.user_id = p_user_id
  ) then
    return jsonb_build_object('action', 'forbidden');
  end if;

  select * into v_draft
  from public.message_drafts
  where id = p_draft_id
    and workspace_id = p_workspace_id
    and conversation_id = p_conversation_id
  for update;

  if not found then
    return jsonb_build_object('action', 'not_found');
  end if;

  if v_draft.status = 'accepted' then
    v_existing_message_id := nullif(v_draft.metadata ->> 'acceptedMessageId', '')::uuid;
    if v_existing_message_id is null then
      select id into v_existing_message_id
      from public.messages
      where workspace_id = p_workspace_id
        and conversation_id = p_conversation_id
        and client_message_id = v_client_message_id
      limit 1;
    end if;

    if v_existing_message_id is not null then
      select ch.provider::text into v_channel_provider
      from public.messages m
      join public.channels ch
        on ch.id = m.channel_id
       and ch.workspace_id = m.workspace_id
      where m.id = v_existing_message_id
        and m.workspace_id = p_workspace_id
        and m.conversation_id = p_conversation_id
      limit 1;
    end if;

    if v_existing_message_id is not null and v_channel_provider = 'meta_whatsapp_cloud' then
      insert into public.outbox_jobs (
        workspace_id,
        job_type,
        status,
        priority,
        dedupe_key,
        payload
      ) values (
        p_workspace_id,
        'message.dispatch',
        'pending',
        10,
        p_conversation_id::text || ':' || v_existing_message_id::text,
        jsonb_build_object(
          'body', v_draft.content,
          'conversationId', p_conversation_id,
          'messageId', v_existing_message_id,
          'sendMode', 'freeform',
          'sourceDraftId', p_draft_id
        )
      )
      on conflict (workspace_id, dedupe_key) do update
        set updated_at = public.outbox_jobs.updated_at
      returning id into v_outbox_job_id;
    end if;

    return jsonb_build_object(
      'action', 'already_accepted',
      'draft_id', v_draft.id,
      'message_id', v_existing_message_id,
      'outbox_job_id', v_outbox_job_id
    );
  end if;

  if v_draft.status <> 'pending' then
    return jsonb_build_object('action', 'not_pending', 'draft_id', v_draft.id);
  end if;

  select
    c.id,
    c.workspace_id,
    c.channel_id,
    c.contact_id,
    c.service_window_state,
    c.service_window_closes_at
  into v_conversation
  from public.conversations c
  where c.id = p_conversation_id
    and c.workspace_id = p_workspace_id
  for update;

  if not found then
    return jsonb_build_object(
      'action', 'send_blocked',
      'draft_id', v_draft.id,
      'reason', 'conversation_not_found'
    );
  end if;

  select id, workspace_id, provider
  into v_channel
  from public.channels
  where id = v_conversation.channel_id
    and workspace_id = p_workspace_id;

  if not found then
    return jsonb_build_object(
      'action', 'send_blocked',
      'draft_id', v_draft.id,
      'reason', 'channel_not_found'
    );
  end if;

  select id, workspace_id, subscriber_status, consent_state
  into v_contact
  from public.contacts
  where id = v_conversation.contact_id
    and workspace_id = p_workspace_id
  for update;

  if not found then
    return jsonb_build_object(
      'action', 'send_blocked',
      'draft_id', v_draft.id,
      'reason', 'contact_not_found'
    );
  end if;

  -- Match the app-side WhatsApp freeform eligibility gate in SQL for the
  -- draft-accept path. Website-widget channels remain DB-only/sent and are
  -- not used by Response AI; fail closed for unknown channel providers.
  v_channel_provider := v_channel.provider::text;
  if v_channel_provider = 'meta_whatsapp_cloud' then
    if coalesce(v_contact.consent_state, 'unknown') = 'opted_out' then
      return jsonb_build_object(
        'action', 'send_blocked',
        'draft_id', v_draft.id,
        'reason', 'send_eligibility_failed: opted_out: contact has opted out via consent ledger'
      );
    end if;

    if v_contact.subscriber_status = 'unsubscribed' then
      return jsonb_build_object(
        'action', 'send_blocked',
        'draft_id', v_draft.id,
        'reason', 'send_eligibility_failed: contact_opted_out: subscriber status is ''' || v_contact.subscriber_status::text || ''''
      );
    end if;

    if coalesce(v_conversation.service_window_state, 'template_only') <> 'open' then
      return jsonb_build_object(
        'action', 'send_blocked',
        'draft_id', v_draft.id,
        'reason', 'send_eligibility_failed: service_window_closed: conversation is in template-only mode'
      );
    end if;

    v_service_window_closes_at := v_conversation.service_window_closes_at;
    if v_service_window_closes_at is not null and v_now >= v_service_window_closes_at then
      return jsonb_build_object(
        'action', 'send_blocked',
        'draft_id', v_draft.id,
        'reason', 'send_eligibility_failed: service_window_expired: window closed at ' || v_service_window_closes_at::text
      );
    end if;
  elsif v_channel_provider <> 'website_widget' then
    return jsonb_build_object(
      'action', 'send_blocked',
      'draft_id', v_draft.id,
      'reason', 'unsupported_channel_provider: ' || coalesce(v_channel_provider, 'unknown')
    );
  end if;

  insert into public.messages (
    workspace_id,
    conversation_id,
    channel_id,
    contact_id,
    client_message_id,
    direction,
    status,
    send_mode,
    author_label,
    created_by,
    body,
    payload
  ) values (
    p_workspace_id,
    p_conversation_id,
    v_conversation.channel_id,
    v_conversation.contact_id,
    v_client_message_id,
    'outbound',
    case when v_channel_provider = 'website_widget' then 'sent'::public.message_status else 'queued'::public.message_status end,
    'freeform',
    coalesce(nullif(trim(p_author_label), ''), 'Operator'),
    p_user_id,
    v_draft.content,
    jsonb_build_object(
      'body', v_draft.content,
      'sendMode', 'freeform',
      'sourceDraftId', p_draft_id,
      'authorLabel', coalesce(nullif(trim(p_author_label), ''), 'Operator')
    )
  )
  on conflict (workspace_id, client_message_id) do update
    set updated_at = public.messages.updated_at
  returning id into v_message_id;

  v_metadata := coalesce(v_draft.metadata, '{}'::jsonb) || jsonb_build_object(
    'acceptedMessageId', v_message_id,
    'acceptedClientMessageId', v_client_message_id,
    'acceptedOutboxDedupeKey', p_conversation_id::text || ':' || v_message_id::text,
    'acceptedBy', p_user_id,
    'acceptedAt', v_now
  );

  update public.message_drafts
  set status = 'accepted',
      accepted_by = p_user_id,
      accepted_at = v_now,
      reviewed_by = p_user_id,
      metadata = v_metadata
  where id = p_draft_id
    and workspace_id = p_workspace_id
    and conversation_id = p_conversation_id
    and status = 'pending';

  if not found then
    -- Should not happen because the row is locked, but fail closed if a
    -- future trigger/policy changes semantics.
    raise exception 'accept_message_draft_for_dispatch: draft % was not pending at final transition', p_draft_id
      using errcode = '40001';
  end if;

  update public.conversations
  set last_message_at = v_now
  where id = p_conversation_id
    and workspace_id = p_workspace_id;

  update public.contacts
  set last_outbound_at = v_now
  where id = v_conversation.contact_id
    and workspace_id = p_workspace_id;

  if v_channel_provider = 'meta_whatsapp_cloud' then
    insert into public.outbox_jobs (
      workspace_id,
      job_type,
      status,
      priority,
      dedupe_key,
      payload
    ) values (
      p_workspace_id,
      'message.dispatch',
      'pending',
      10,
      p_conversation_id::text || ':' || v_message_id::text,
      jsonb_build_object(
        'body', v_draft.content,
        'conversationId', p_conversation_id,
        'messageId', v_message_id,
        'sendMode', 'freeform',
        'sourceDraftId', p_draft_id
      )
    )
    on conflict (workspace_id, dedupe_key) do update
      set updated_at = public.outbox_jobs.updated_at
    returning id into v_outbox_job_id;
  end if;

  insert into public.audit_logs (
    workspace_id,
    actor_user_id,
    actor_type,
    action,
    entity_type,
    entity_id,
    metadata
  ) values (
    p_workspace_id,
    p_user_id,
    'operator',
    case when v_channel_provider = 'website_widget' then 'message.sent' else 'message.queued' end,
    'message',
    v_message_id,
    jsonb_build_object(
      'summary', 'Accepted draft ' || p_draft_id::text || ' as outbound message ' || v_message_id::text || '.',
      'draftId', p_draft_id,
      'outboxJobId', v_outbox_job_id
    )
  );

  return jsonb_build_object(
    'action', 'accepted',
    'draft_id', p_draft_id,
    'message_id', v_message_id,
    'outbox_job_id', v_outbox_job_id
  );
end;
$$;

comment on function public.accept_message_draft_for_dispatch(uuid, uuid, uuid, uuid, text) is
  'BORD-644: Transactionally accept a pending message_draft, create one outbound message, and enqueue one message.dispatch job idempotently.';

revoke all on function public.accept_message_draft_for_dispatch(uuid, uuid, uuid, uuid, text) from public;
revoke all on function public.accept_message_draft_for_dispatch(uuid, uuid, uuid, uuid, text) from anon;
revoke all on function public.accept_message_draft_for_dispatch(uuid, uuid, uuid, uuid, text) from authenticated;
grant execute on function public.accept_message_draft_for_dispatch(uuid, uuid, uuid, uuid, text) to service_role;

commit;
