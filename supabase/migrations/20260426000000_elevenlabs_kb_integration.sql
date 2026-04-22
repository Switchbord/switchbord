-- BORD-322: ElevenLabs Knowledge Base integration for Margaret.
--
-- Adds:
--   1. elevenlabs_document_id on workspace_knowledge_entries to track which
--      rows have been synced into an ElevenLabs agent's KB.
--   2. elevenlabs_agent_id on workspaces so each workspace can point at its
--      own ElevenLabs voice agent.
--   3. 'elevenlabs-api-key' in the workspace_secret_bindings.secret_kind
--      check constraint so the per-workspace API key can live in the vault.

-- ── 1. Track sync state on KB rows ────────────────────────────────────────
alter table public.workspace_knowledge_entries
  add column if not exists elevenlabs_document_id text;

create index if not exists wke_elevenlabs_doc_id_idx
  on public.workspace_knowledge_entries(elevenlabs_document_id);

-- ── 2. Pointer to the workspace's ElevenLabs agent ────────────────────────
alter table public.workspaces
  add column if not exists elevenlabs_agent_id text;

-- ── 3. Allow the new secret kind ──────────────────────────────────────────
alter table app_private.workspace_secret_bindings
  drop constraint if exists workspace_secret_bindings_secret_kind_check;

alter table app_private.workspace_secret_bindings
  add constraint workspace_secret_bindings_secret_kind_check check (
    secret_kind in (
      -- WhatsApp provider secrets
      'meta-access-token',
      'webhook-signing-secret',
      'meta-verify-token',
      -- LLM provider API keys
      'openai-api-key',
      'anthropic-api-key',
      'openrouter-api-key',
      -- Voice / conversational AI
      'elevenlabs-api-key'
    )
  );
