-- BORD-340: Ensure workspace_secret_bindings accepts LLM provider API key kinds.
--
-- Background:
--   Margaret (the in-app AI assistant) now reads per-provider API keys from
--   the workspace vault first, falling back to process.env only for
--   single-tenant self-hosted deployments. The three provider kinds
--   (openai, anthropic, openrouter) were already present in the check
--   constraint per the BORD-322 ElevenLabs migration
--   (20260426000000_elevenlabs_kb_integration.sql); this migration makes
--   the intent explicit and is defensive against drift if that migration
--   ever gets squashed or re-ordered.
--
-- Behaviour:
--   Idempotent. Drops and re-adds the full constraint with the complete set
--   of currently-supported secret kinds. Any future kind must also be added
--   here (or in a later migration that follows this same pattern).

alter table app_private.workspace_secret_bindings
  drop constraint if exists workspace_secret_bindings_secret_kind_check;

alter table app_private.workspace_secret_bindings
  add constraint workspace_secret_bindings_secret_kind_check check (
    secret_kind in (
      -- WhatsApp / Meta provider secrets
      'meta-access-token',
      'webhook-signing-secret',
      'meta-verify-token',
      -- LLM provider API keys (Margaret)
      'openai-api-key',
      'anthropic-api-key',
      'openrouter-api-key',
      -- Voice / conversational AI
      'elevenlabs-api-key'
    )
  );
