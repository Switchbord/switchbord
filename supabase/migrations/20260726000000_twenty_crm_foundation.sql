-- Twenty CRM sync foundation (BORD-1001 / Phase 1).
--
-- Dry-run capable DB ledger + per-workspace settings. API key plaintext lives
-- ONLY in Supabase Vault under secret_kind 'twenty-crm-api-key' (matching every
-- other workspace credential). This deliberately diverges from the early plan
-- draft that proposed api_key_ciphertext/api_key_nonce bytea columns — the
-- repo standard is vault.create_secret + app_private.workspace_secret_bindings.
--
-- conversation_id / message_id are NULLABLE so the ledger can also cover calls
-- and identity-only backfills (message-only sync is not the only source shape).
-- A `source` column records the origin of each row.

begin;

-- 1) Allow Twenty CRM API keys in the workspace secret-kind allow-list.
do $$
declare
	con_name text;
begin
	alter table app_private.workspace_secret_bindings
		drop constraint if exists workspace_secret_bindings_secret_kind_check;

	for con_name in
		select c.conname
		from pg_constraint c
		join pg_class t on t.oid = c.conrelid
		join pg_namespace n on n.oid = t.relnamespace
		where n.nspname = 'app_private'
			and t.relname = 'workspace_secret_bindings'
			and c.contype = 'c'
			and pg_get_constraintdef(c.oid) ilike '%secret_kind%in%'
	loop
		execute format(
			'alter table app_private.workspace_secret_bindings drop constraint %I',
			con_name
		);
	end loop;
end
$$;

alter table app_private.workspace_secret_bindings
	add constraint workspace_secret_bindings_secret_kind_check
	check (
		secret_kind in (
			'meta-access-token',
			'webhook-signing-secret',
			'meta-verify-token',
			'openai-api-key',
			'anthropic-api-key',
			'openrouter-api-key',
			'elevenlabs-api-key',
			'groq-api-key',
			'gb-agent-tool-surface-token',
			'wildix-wms-token',
			'widget-identity-secret',
			'meta-ads-token',
			'meta-phone-pin',
			'meta-access-token-2',
			'meta-access-token-3',
			'meta-access-token-4',
			'meta-access-token-5',
			'meta-access-token-6',
			'meta-access-token-7',
			'meta-access-token-8',
			'twenty-crm-api-key'
		)
	);

-- 2) Per-workspace Twenty CRM settings (non-secret config only).
create table if not exists public.twenty_crm_settings (
	workspace_id uuid primary key references public.workspaces(id) on delete cascade,
	api_base_url text not null check (length(btrim(api_base_url)) > 0),
	default_owner_id uuid null,
	mode text not null default 'disabled'
		check (mode in ('disabled', 'dry_run', 'live')),
	last_synced_at timestamptz null,
	last_sync_error text null,
	created_at timestamptz not null default timezone('utc', now()),
	updated_at timestamptz not null default timezone('utc', now())
);

comment on table public.twenty_crm_settings is
	'Per-workspace Twenty CRM integration settings. Mode defaults to disabled. API key plaintext lives in Supabase Vault under secret_kind twenty-crm-api-key (not in this table).';
comment on column public.twenty_crm_settings.api_base_url is
	'Twenty API base URL, e.g. https://api.twenty.com or a self-hosted origin.';
comment on column public.twenty_crm_settings.mode is
	'disabled: no enqueue/sync. dry_run: ledger + worker simulate without network. live: real Twenty API calls (later PR).';
comment on column public.twenty_crm_settings.default_owner_id is
	'Optional default Twenty workspaceMember id used as createdBy on new Person records.';

drop trigger if exists trg_twenty_crm_settings_updated_at on public.twenty_crm_settings;
create trigger trg_twenty_crm_settings_updated_at
	before update on public.twenty_crm_settings
	for each row execute function app.set_updated_at();

alter table public.twenty_crm_settings enable row level security;

drop policy if exists twenty_crm_settings_workspace_access on public.twenty_crm_settings;
create policy twenty_crm_settings_workspace_access
	on public.twenty_crm_settings
	for all
	using (app.has_workspace_access(workspace_id))
	with check (app.has_workspace_access(workspace_id));

-- 3) Idempotent sync event ledger.
create table if not exists public.twenty_crm_sync_events (
	id uuid primary key default gen_random_uuid(),
	workspace_id uuid not null references public.workspaces(id) on delete cascade,
	contact_id uuid not null references public.contacts(id) on delete cascade,
	-- Nullable: message-only sync was the original plan; calls and identity-only
	-- backfills have no conversation/message. Keep plain id FKs when present.
	conversation_id uuid null references public.conversations(id) on delete set null,
	message_id uuid null references public.messages(id) on delete set null,
	source text not null
		check (source in ('whatsapp_message', 'call', 'identity_backfill', 'manual')),
	twenty_person_id text null,
	action text not null
		check (action in ('create', 'update', 'note_only', 'skip_duplicate')),
	status text not null default 'pending'
		check (status in ('pending', 'in_flight', 'completed', 'failed', 'dry_run', 'skipped')),
	attempts int not null default 0 check (attempts >= 0),
	last_error text null,
	event_id text not null,
	payload jsonb not null default '{}'::jsonb,
	created_at timestamptz not null default timezone('utc', now()),
	completed_at timestamptz null,
	unique (workspace_id, event_id)
);

comment on table public.twenty_crm_sync_events is
	'Idempotent ledger for Switchbord → Twenty CRM outbound sync. UNIQUE(workspace_id, event_id) is the only idempotency key; twenty-client-sdk has no Idempotency-Key header.';
comment on column public.twenty_crm_sync_events.event_id is
	'Stable deterministic hash (sha256 of canonicalized JSON). Built by packages/database buildTwentyCrmEventId.';
comment on column public.twenty_crm_sync_events.source is
	'Origin of the sync row: whatsapp_message | call | identity_backfill | manual.';
comment on column public.twenty_crm_sync_events.conversation_id is
	'Optional. Null for call / identity_backfill / manual rows that are not message-scoped.';
comment on column public.twenty_crm_sync_events.message_id is
	'Optional. Null when the sync is not anchored on a single WhatsApp message.';

-- Tenant-safe composite FKs when the referenced row carries workspace_id.
-- Unique supporting indexes already exist from meta_capi_foundation (and similar).
create unique index if not exists contacts_workspace_id_id_uidx
	on public.contacts (workspace_id, id);

create unique index if not exists conversations_workspace_id_id_unique
	on public.conversations (workspace_id, id);

alter table public.twenty_crm_sync_events
	drop constraint if exists twenty_crm_sync_events_contact_workspace_fk;

alter table public.twenty_crm_sync_events
	add constraint twenty_crm_sync_events_contact_workspace_fk
		foreign key (workspace_id, contact_id)
		references public.contacts (workspace_id, id)
		on delete cascade;

alter table public.twenty_crm_sync_events
	drop constraint if exists twenty_crm_sync_events_conversation_workspace_fk;

alter table public.twenty_crm_sync_events
	add constraint twenty_crm_sync_events_conversation_workspace_fk
		foreign key (workspace_id, conversation_id)
		references public.conversations (workspace_id, id)
		on delete set null (conversation_id);

create index if not exists twenty_crm_sync_events_workspace_status_idx
	on public.twenty_crm_sync_events (workspace_id, status);

create index if not exists twenty_crm_sync_events_workspace_contact_idx
	on public.twenty_crm_sync_events (workspace_id, contact_id);

alter table public.twenty_crm_sync_events enable row level security;

drop policy if exists twenty_crm_sync_events_workspace_access on public.twenty_crm_sync_events;
create policy twenty_crm_sync_events_workspace_access
	on public.twenty_crm_sync_events
	for select
	using (app.has_workspace_access(workspace_id));

commit;
