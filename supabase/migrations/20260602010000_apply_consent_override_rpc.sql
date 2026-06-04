-- Transactional RPC for the operator opt-out override.
--
-- Adversarial review of the first cut found two defects in the app-side
-- two-write approach:
--   1. It un-blocked hard-'blocked' contacts (a stronger state than
--      'unsubscribed', set for abuse/hard blocks) by unconditionally writing
--      subscriber_status='subscribed'. An "override opt-out" must NOT silently
--      re-enable a hard block.
--   2. The consent_event insert (which commits consent_state='opted_in' via the
--      apply_consent_event trigger) and the separate subscriber_status UPDATE
--      were not atomic. A failure between them left consent_state='opted_in'
--      but subscriber_status still suppressing the contact, with a ledger row
--      that lied about the outcome.
--
-- This function performs the whole override in ONE transaction with the
-- contact row locked FOR UPDATE, refuses 'blocked' contacts, and returns the
-- previous consent state for the audit trail. The consent_event insert fires
-- the existing apply_consent_event() trigger inside the same transaction.

create or replace function public.apply_consent_override(
  p_workspace_id uuid,
  p_contact_id uuid,
  p_channel_id uuid,
  p_overridden_by uuid,
  p_overridden_by_name text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_contact record;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_event_id uuid;
  v_metadata jsonb;
begin
  select id, workspace_id, subscriber_status, consent_state
  into v_contact
  from public.contacts
  where id = p_contact_id
    and workspace_id = p_workspace_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'contact_not_found');
  end if;

  -- Blocked is a hard block (abuse / Meta hard opt-out), distinct from a soft
  -- 'unsubscribed'. The inbox override may only clear a soft opt-out; refuse
  -- to silently re-enable a hard block.
  if v_contact.subscriber_status = 'blocked' then
    return jsonb_build_object(
      'ok', false,
      'reason', 'contact_blocked',
      'previous_consent_state', coalesce(v_contact.consent_state, 'unknown')
    );
  end if;

  v_reason := left(v_reason, 1000);
  v_metadata := jsonb_strip_nulls(jsonb_build_object(
    'overriddenBy', p_overridden_by::text,
    'overriddenByName', nullif(btrim(coalesce(p_overridden_by_name, '')), ''),
    'reason', v_reason,
    'previousConsentState', coalesce(v_contact.consent_state, 'unknown')
  ));

  -- Insert the override consent event. The AFTER INSERT trigger
  -- apply_consent_event() flips contacts.consent_state to 'opted_in' in the
  -- same transaction.
  insert into public.consent_events (
    workspace_id, contact_id, channel_id, event_type, source, actor, metadata
  ) values (
    p_workspace_id, p_contact_id, p_channel_id, 'opted_in', 'override',
    p_overridden_by::text, v_metadata
  )
  returning id into v_event_id;

  -- Re-sync the legacy subscriber_status so the send-eligibility gate (which
  -- still reads the old field) stops suppressing the contact. Only a soft
  -- 'unsubscribed' (or any non-blocked value) reaches here.
  update public.contacts
  set subscriber_status = 'subscribed',
      updated_at = timezone('utc', now())
  where id = p_contact_id
    and workspace_id = p_workspace_id;

  return jsonb_build_object(
    'ok', true,
    'event_id', v_event_id,
    'previous_consent_state', coalesce(v_contact.consent_state, 'unknown')
  );
end;
$$;

revoke all on function public.apply_consent_override(uuid, uuid, uuid, uuid, text, text) from public;
revoke all on function public.apply_consent_override(uuid, uuid, uuid, uuid, text, text) from anon;
revoke all on function public.apply_consent_override(uuid, uuid, uuid, uuid, text, text) from authenticated;
grant execute on function public.apply_consent_override(uuid, uuid, uuid, uuid, text, text) to service_role;

comment on function public.apply_consent_override is
  'Operator opt-out override. Atomically records an override consent_event '
  '(source=override, event_type=opted_in) and re-syncs subscriber_status to '
  'subscribed, refusing hard-blocked contacts. Service-role only.';
