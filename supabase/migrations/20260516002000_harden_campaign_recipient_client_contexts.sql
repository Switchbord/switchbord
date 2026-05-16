begin;

-- The raw campaign_recipient_client_contexts table may contain customer PII in
-- JSONB columns. Operators must receive only the sanitized server DTO, never a
-- direct Supabase SELECT on the raw table.
do $$
begin
  if to_regclass('public.campaign_recipient_client_contexts') is not null then
    drop policy if exists campaign_recipient_client_contexts_workspace_read
      on public.campaign_recipient_client_contexts;
    drop policy if exists campaign_recipient_client_contexts_workspace_access
      on public.campaign_recipient_client_contexts;
    revoke all on table public.campaign_recipient_client_contexts from anon;
    revoke all on table public.campaign_recipient_client_contexts from authenticated;

    alter table public.campaign_recipient_client_contexts
      add column if not exists travio_pratica_ids jsonb not null default '[]'::jsonb;

    alter table public.campaign_recipient_client_contexts
      drop column if exists resort_name,
      drop column if exists target_start_date,
      drop column if exists target_end_date,
      drop column if exists gross_price_cents,
      drop column if exists currency,
      drop column if exists family,
      drop column if exists last_reservations;

    alter table public.campaign_recipient_client_contexts
      drop constraint if exists campaign_recipient_client_contexts_travio_pratica_ids_array_check,
      drop constraint if exists campaign_recipient_client_contexts_travio_pratica_ids_size_check;

    alter table public.campaign_recipient_client_contexts
      add constraint campaign_recipient_client_contexts_travio_pratica_ids_array_check
        check (jsonb_typeof(travio_pratica_ids) = 'array'),
      add constraint campaign_recipient_client_contexts_travio_pratica_ids_size_check
        check (jsonb_array_length(travio_pratica_ids) <= 20);

    -- Enforce that the workspace_id on the context row matches all parent
    -- entities. Plain UUID foreign keys prove the referenced row exists, but
    -- not that it belongs to the same tenant. Composite FKs make the tenant
    -- boundary explicit.
    create unique index if not exists campaigns_workspace_id_id_uidx
      on public.campaigns (workspace_id, id);

    create unique index if not exists contacts_workspace_id_id_uidx
      on public.contacts (workspace_id, id);

    create unique index if not exists campaign_recipients_context_scope_uidx
      on public.campaign_recipients (workspace_id, campaign_id, contact_id, id);

    alter table public.campaign_recipient_client_contexts
      drop constraint if exists campaign_recipient_client_contexts_campaign_workspace_fk,
      drop constraint if exists campaign_recipient_client_contexts_contact_workspace_fk,
      drop constraint if exists campaign_recipient_client_contexts_recipient_scope_fk;

    alter table public.campaign_recipient_client_contexts
      add constraint campaign_recipient_client_contexts_campaign_workspace_fk
        foreign key (workspace_id, campaign_id)
        references public.campaigns(workspace_id, id)
        on delete cascade,
      add constraint campaign_recipient_client_contexts_contact_workspace_fk
        foreign key (workspace_id, contact_id)
        references public.contacts(workspace_id, id)
        on delete cascade,
      add constraint campaign_recipient_client_contexts_recipient_scope_fk
        foreign key (workspace_id, campaign_id, contact_id, campaign_recipient_id)
        references public.campaign_recipients(workspace_id, campaign_id, contact_id, id)
        on delete cascade;

    comment on table public.campaign_recipient_client_contexts is
      'Server-only campaign-specific context source. Raw JSONB is not directly selectable by authenticated clients; app routes expose only sanitized GB/Travio practice-link DTOs.';
  end if;
end $$;

commit;
