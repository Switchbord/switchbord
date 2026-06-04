-- Allow workspace-managed GB agent connector bearer tokens in Vault bindings.
-- The connector remains draft-only; this only enables storing the test/draft-run auth token.

alter table app_private.workspace_secret_bindings
  drop constraint if exists workspace_secret_bindings_secret_kind_check;

alter table app_private.workspace_secret_bindings
  add constraint workspace_secret_bindings_secret_kind_check check (
    secret_kind in (
      'meta-access-token',
      'webhook-signing-secret',
      'meta-verify-token',
      'openai-api-key',
      'anthropic-api-key',
      'openrouter-api-key',
      'elevenlabs-api-key',
      'groq-api-key',
      'widget-identity-secret',
      'gb-agent-tool-surface-token'
    )
  );
