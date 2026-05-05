-- BORD-XXX: Speech-to-text config for inbound audio transcription.
-- Stored as JSONB to allow schema evolution without additional migrations.

alter table public.workspaces
  add column if not exists stt_config jsonb not null default '{}'::jsonb;

comment on column public.workspaces.stt_config is
  'Speech-to-text transcription settings for inbound WhatsApp audio messages.';
