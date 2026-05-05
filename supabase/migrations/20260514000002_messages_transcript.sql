-- BORD-XXX: transcript column for STT results on inbound audio messages.
-- Shape: { raw, corrected, language, model_pass1, model_pass2,
--          provider_pass1, provider_pass2, transcribed_at }

alter table public.messages
  add column if not exists transcript jsonb;

comment on column public.messages.transcript is
  'STT transcription metadata: raw Whisper output, LLM-corrected text, language, models used.';
