-- Add the 'meta-phone-pin' workspace secret kind.
-- During Embedded Signup (Meta Tech Provider onboarding) we generate a 6-digit
-- numeric PIN and register it as the phone number's Cloud API 2FA PIN. We store
-- that PIN as a workspace secret so re-registration (e.g. migrate path where the
-- number is already registered) can reuse it.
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
			'meta-phone-pin'
		)
	);

commit;
