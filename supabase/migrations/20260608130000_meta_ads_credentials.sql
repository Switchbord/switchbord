-- BORD-849: Marketing API credential storage (Meta ads token + ad-account id).
--
-- Extends the workspace_secret_bindings secret_kind allow-list to permit the new
-- 'meta-ads-token' kind, and adds a meta_ad_account_id column to public.channels
-- so the Marketing API ad-account (act_<digits>) can be surfaced in channel /
-- workspace settings. The actual token plaintext lives only in Supabase Vault;
-- this table stores references + validation metadata.

begin;

-- The original secret_kind CHECK (migration 20260325153000_workspace_secret_bindings.sql)
-- was declared inline and therefore carries a Postgres auto-generated name. Locate
-- and drop whatever CHECK constraint currently governs secret_kind on the table,
-- then re-add a named constraint that also allows 'meta-ads-token'. Using a DO
-- block keeps this resilient regardless of the auto-generated name.
do $$
declare
	con_name text;
begin
	-- Drop the well-known explicit name first (idempotent for re-runs / future
	-- migrations that may have already named it).
	alter table app_private.workspace_secret_bindings
		drop constraint if exists workspace_secret_bindings_secret_kind_check;

	-- Then find any remaining CHECK constraint on this table whose definition
	-- references secret_kind (i.e. the original inline/auto-named one) and drop it.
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
			'widget-identity-secret',
			'meta-ads-token'
		)
	);

-- Marketing API ad-account id on the channel, validated to the act_<digits> shape
-- used by the Meta Graph API when not null.
alter table public.channels
	add column if not exists meta_ad_account_id text;

alter table public.channels
	drop constraint if exists channels_meta_ad_account_id_format;

alter table public.channels
	add constraint channels_meta_ad_account_id_format
	check (meta_ad_account_id is null or meta_ad_account_id ~ '^act_[0-9]+$');

comment on column public.channels.meta_ad_account_id is
	'Meta Marketing API ad-account id (act_<digits>) for this channel. BORD-849. Validated against the Graph API using the workspace meta-ads-token (or reused meta-access-token).';

commit;
