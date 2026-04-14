-- GDPR Art.25: Data Protection by Design defaults
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS
  llm_pii_pseudonymization_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS
  llm_pii_pseudonymization_level text NOT NULL DEFAULT 'conservative'
  CHECK (llm_pii_pseudonymization_level IN ('conservative', 'aggressive', 'disabled'));

COMMENT ON COLUMN workspaces.llm_pii_pseudonymization_enabled IS
  'GDPR Art.25: When true, PII is redacted before sending to LLM providers.';
COMMENT ON COLUMN workspaces.llm_pii_pseudonymization_level IS
  'conservative: phone numbers and names only. aggressive: all PII. disabled: only for self-hosted providers.';
