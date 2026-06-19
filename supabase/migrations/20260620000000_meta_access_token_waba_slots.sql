-- Wave 3: per-WABA Meta access-token slots.
-- A workspace can own multiple WhatsApp Business Accounts (Embedded Signup).
-- The default provider account keeps its token under 'meta-access-token';
-- each additional WABA claims one of the numbered slots below, pointed to by
-- whatsapp_provider_accounts.credential_secret_kind, so runtime send/template
-- paths resolve the correct token per channel/WABA.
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
