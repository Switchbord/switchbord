begin;

-- Fix accept_message_draft_for_dispatch: draft-content telemetry hash crash
-- on backslash-containing bodies (BORD-944-OPS discovery, session 2026-07-11).
--
-- Bug: v_draft_sha / v_accepted_sha computed the Slice 4 audit hash via
-- `v_draft_content::bytea` / `v_final_content::bytea`. A plain `::bytea` cast
-- on TEXT does NOT encode the string's UTF-8 bytes -- it invokes Postgres's
-- bytea *text input* parser, which expects escape-format input (`\xNN` hex or
-- `\NNN` octal). Any draft body containing a literal backslash that isn't a
-- valid octal escape -- e.g. markdown-escaped star ratings like "4\*", "5\*"
-- (very common in GB Viaggi's Italian hotel-rating drafts) -- throws
-- `22P02: invalid input syntax for type bytea` and aborts the ENTIRE accept
-- call. Verified live: nothing partially commits (the abort is clean), but
-- the draft is left permanently stuck 'pending' -- a human clicking Accept in
-- the UI hits the exact same crash, this is not script-specific.
--
-- Fix: use `convert_to(text, 'UTF8')` instead of `::bytea`, which correctly
-- encodes the string's actual UTF-8 byte sequence (what a content-hash is
-- supposed to hash) and can never fail on arbitrary text content.
--
-- Re-creates accept_message_draft_for_dispatch based on
-- 20260708000000_accept_draft_supersede_stale_siblings.sql (preserved
-- byte-identically) with ONLY the two hash-input expressions changed. Same
-- signature, so a plain CREATE OR REPLACE is safe (grants re-applied).

create or replace function public.accept_message_draft_for_dispatch(
  p_workspace_id uuid,
  p_conversation_id uuid,
  p_draft_id uuid,
  p_user_id uuid,
  p_author_label text default 'Operator',
  p_final_content text default null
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
  v_existing_body text;
  v_duplicate_message_id uuid;
  v_metadata jsonb;
  v_channel_provider text;
  v_service_window_closes_at timestamptz;
  -- Slice 4 telemetry locals.
  v_draft_content text;
  v_final_content text;
  v_edited boolean;
  v_edit_distance integer;
  v_edit_distance_ratio numeric(7, 6);
  v_draft_sha text;
  v_accepted_sha text;
  v_draft_chars integer;
  v_accepted_chars integer;
  v_outcome text;
  v_started_at timestamptz;
  v_time_to_action_ms bigint;
begin
  -- GB-Agent auto-send: p_user_id may be NULL for the worker's system accept.
  -- The membership guard applies unchanged to every non-NULL (human) caller;
  -- execute is service_role-only, so a NULL caller is the trusted backend.
  if p_user_id is not null and not exists (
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

  -- BORD-792 layer-4 guard: human_review drafts are review-only artifacts and
  -- must NEVER be accepted or dispatched, regardless of caller. Runs before the
  -- already-accepted re-enqueue, any status transition, and any message/outbox
  -- insert so no path below can produce an outbound send for this route.
  if v_draft.route = 'human_review' then
    return jsonb_build_object(
      'action', 'send_blocked',
      'draft_id', v_draft.id,
      'reason', 'human_review_not_sendable'
    );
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
      -- S2: read the already-sent message body so the idempotent re-enqueue
      -- payload is consistent with what was actually sent. Never reuse the
      -- (possibly stale) draft.content here.
      select ch.provider::text, m.body
        into v_channel_provider, v_existing_body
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
          'body', v_existing_body,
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

  -- Resolve the body to send: operator's final content when provided, else the
  -- stored draft body. The route only forwards p_final_content when it differs
  -- from the draft and was edit-seeded for this draft.
  v_draft_content := coalesce(v_draft.content, '');
  if p_final_content is not null and length(btrim(p_final_content)) > 0 then
    v_final_content := p_final_content;
  else
    v_final_content := v_draft_content;
  end if;

  -- Auto-send duplicate guard: if the worker is accepting as the system
  -- (p_user_id is NULL), and a human/operator already sent the exact same
  -- seeded draft text after this draft was proposed, do not create a second
  -- outbound message. This closes the race where the browser composer sends
  -- a seeded draft just before the worker reaches auto-accept. Human operator
  -- accepts keep their historical behavior; this guard is only for the
  -- trusted automated path.
  if p_user_id is null and length(btrim(v_final_content)) > 0 then
    select id into v_duplicate_message_id
    from public.messages
    where workspace_id = p_workspace_id
      and conversation_id = p_conversation_id
      and direction = 'outbound'
      and regexp_replace(lower(btrim(body)), '[[:space:]]+', ' ', 'g') =
          regexp_replace(lower(btrim(v_final_content)), '[[:space:]]+', ' ', 'g')
      and created_at >= v_draft.proposed_at
    order by created_at desc
    limit 1;

    if v_duplicate_message_id is not null then
      v_metadata := coalesce(v_draft.metadata, '{}'::jsonb) || jsonb_build_object(
        'acceptedMessageId', v_duplicate_message_id,
        'duplicateSkippedMessageId', v_duplicate_message_id,
        'duplicateSkippedReason', 'duplicate_outbound_already_sent',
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

      update public.responder_runs
      set review_outcome = 'accepted',
          accepted_at = v_now,
          outbound_message_id = v_duplicate_message_id,
          metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
            'draftStatus', 'accepted',
            'draftReviewedAt', v_now,
            'duplicateSkippedMessageId', v_duplicate_message_id,
            'duplicateSkippedReason', 'duplicate_outbound_already_sent'
          )
      where workspace_id = p_workspace_id
        and draft_id = p_draft_id;

      return jsonb_build_object(
        'action', 'send_blocked',
        'draft_id', v_draft.id,
        'message_id', v_duplicate_message_id,
        'reason', 'duplicate_outbound_already_sent'
      );
    end if;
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
    v_final_content,
    jsonb_build_object(
      'body', v_final_content,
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

  -- v0.18.84: supersede stale sibling AI drafts. Any OTHER pending ai_agent
  -- draft on this conversation proposed BEFORE the accepted draft is now
  -- stale (the operator answered with newer content) — expire it so it stops
  -- reseeding composers and cannot be semi-duplicate-sent later. Newer
  -- pending drafts (answering newer inbounds) are left untouched.
  update public.message_drafts
  set status = 'expired',
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
        'expiredReason', 'superseded_by_accepted_sibling',
        'supersededBy', p_draft_id::text
      )
  where workspace_id = p_workspace_id
    and conversation_id = p_conversation_id
    and id <> p_draft_id
    and status = 'pending'
    and source = 'ai_agent'
    and proposed_at < v_draft.proposed_at;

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
        'body', v_final_content,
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
    -- GB-Agent auto-send: system accepts (NULL user) are attributed to the
    -- agent, human accepts stay 'operator' exactly as before.
    case when p_user_id is null then 'agent' else 'operator' end,
    case when v_channel_provider = 'website_widget' then 'message.sent' else 'message.queued' end,
    'message',
    v_message_id,
    jsonb_build_object(
      'summary', 'Accepted draft ' || p_draft_id::text || ' as outbound message ' || v_message_id::text || '.',
      'draftId', p_draft_id,
      'outboxJobId', v_outbox_job_id
    )
  );

  -- ── Slice 4 telemetry ──────────────────────────────────────────────────────
  -- Compute hashes/lengths/distance. B1: digest() lives in the `extensions`
  -- schema and the pinned search_path is `public, pg_temp`, so it MUST be
  -- schema-qualified or the call raises "function digest does not exist".
  -- BORD-944-OPS: hash the UTF-8 BYTES of the content via convert_to(), not a
  -- bare ::bytea cast -- ::bytea invokes Postgres's escape-format bytea TEXT
  -- parser and throws 22P02 on any body containing a backslash that isn't a
  -- valid octal escape (e.g. markdown "4\*" star ratings, common in GB Viaggi
  -- drafts). convert_to(..., 'UTF8') always succeeds for any TEXT value.
  v_draft_chars := char_length(v_draft_content);
  v_accepted_chars := char_length(v_final_content);
  v_draft_sha := encode(extensions.digest(convert_to(v_draft_content, 'UTF8'), 'sha256'), 'hex');
  v_accepted_sha := encode(extensions.digest(convert_to(v_final_content, 'UTF8'), 'sha256'), 'hex');
  v_edited := v_final_content is distinct from v_draft_content;
  v_edit_distance := public.responder_text_edit_distance(v_draft_content, v_final_content);
  -- S5: numeric(7,6) CHECK forbids > 1. Guard div-by-zero (both empty -> 0) and
  -- clamp at 1.0 so rounding can never abort the transaction with 23514.
  if greatest(v_draft_chars, v_accepted_chars) = 0 then
    v_edit_distance_ratio := 0;
  else
    v_edit_distance_ratio := least(
      1.0,
      round(v_edit_distance::numeric / nullif(greatest(v_draft_chars, v_accepted_chars), 0), 6)
    );
  end if;
  v_outcome := case when v_edited then 'accepted_edited' else 'accepted' end;

  -- N1: time_to_action_ms from the responder run start, server-side, never a
  -- client timestamp. S1: the telemetry UPDATE runs LAST (after the
  -- message_drafts UPDATE above fired trg_responder_runs_draft_review which set
  -- review_outcome='accepted'), so this explicit write WINS and preserves
  -- 'accepted_edited'. It touches ONLY telemetry columns — it does not null out
  -- reviewed_at / accepted_at / outbound_message_id that the trigger set.
  select started_at into v_started_at
  from public.responder_runs
  where workspace_id = p_workspace_id
    and draft_id = p_draft_id
  limit 1;

  if v_started_at is not null then
    v_time_to_action_ms := greatest(
      0,
      floor(extract(epoch from (v_now - v_started_at)) * 1000)::bigint
    );
  end if;

  update public.responder_runs
  set review_outcome = v_outcome,
      edited = v_edited,
      edit_distance = v_edit_distance,
      edit_distance_ratio = v_edit_distance_ratio,
      draft_content_sha256 = v_draft_sha,
      accepted_content_sha256 = v_accepted_sha,
      draft_content_chars = v_draft_chars,
      accepted_content_chars = v_accepted_chars,
      time_to_action_ms = v_time_to_action_ms
  where workspace_id = p_workspace_id
    and draft_id = p_draft_id;

  return jsonb_build_object(
    'action', 'accepted',
    'draft_id', p_draft_id,
    'message_id', v_message_id,
    'outbox_job_id', v_outbox_job_id,
    'outcome', v_outcome,
    'edited', v_edited,
    'edit_distance', v_edit_distance,
    'edit_distance_ratio', v_edit_distance_ratio
  );
end;
$$;

comment on function public.accept_message_draft_for_dispatch(uuid, uuid, uuid, uuid, text, text) is
  'BORD-644 + Slice 4 + BORD-792 + GB-Agent auto-send-first + BORD-944-OPS: Transactionally accept a pending message_draft (sending the operator final content when provided), create one outbound message, enqueue one message.dispatch job idempotently, and stamp outcome telemetry on responder_runs. route=human_review drafts are refused at the DB level (send_blocked/human_review_not_sendable). p_user_id may be NULL for the trusted worker''s system auto-send accept (service_role-only execute); the workspace-membership guard applies to every non-NULL caller. Accepting a draft also expires older pending ai_agent sibling drafts on the same conversation (expiredReason=superseded_by_accepted_sibling). Telemetry content hashes use convert_to(text, ''UTF8'') rather than a bare ::bytea cast so drafts containing backslashes never abort the accept.';

revoke all on function public.accept_message_draft_for_dispatch(uuid, uuid, uuid, uuid, text, text) from public;
revoke all on function public.accept_message_draft_for_dispatch(uuid, uuid, uuid, uuid, text, text) from anon;
revoke all on function public.accept_message_draft_for_dispatch(uuid, uuid, uuid, uuid, text, text) from authenticated;
grant execute on function public.accept_message_draft_for_dispatch(uuid, uuid, uuid, uuid, text, text) to service_role;

commit;
