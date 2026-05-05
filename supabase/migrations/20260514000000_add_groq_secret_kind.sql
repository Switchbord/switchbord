-- BORD-XXX: Add groq-api-key to workspace_secret_bindings allowed kinds.
-- Used for Whisper audio transcription of inbound WhatsApp audio messages.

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
      'groq-api-key'
    )
  );
