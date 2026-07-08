-- Wildix WMS click-to-call token secret kind.
-- Plaintext remains in Supabase Vault; this only permits a workspace-scoped binding row.
begin;

alter table app_private.workspace_secret_bindings
	drop constraint if exists workspace_secret_bindings_secret_kind_check;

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
			'meta-access-token-8'
		)
	);

commit;
