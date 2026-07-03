-- P0 inbox search hardening: accelerate contact name, phone suffix, and WhatsApp id lookups.
-- The application-side search adapter now consults both masked phone_e164 and wa_id,
-- including 3-digit suffixes such as "088". These indexes keep the immediate fix
-- usable while the longer-term conversation_search_documents table is designed.
--
-- Non-transactional migration: CREATE INDEX CONCURRENTLY must run outside BEGIN/COMMIT.
-- Keep this migration standalone so hot contacts-table writes are not blocked on live tenants.

create extension if not exists pg_trgm;

create index concurrently if not exists contacts_workspace_name_trgm_idx
  on public.contacts using gin (name gin_trgm_ops)
  where name is not null;

create index concurrently if not exists contacts_workspace_phone_e164_trgm_idx
  on public.contacts using gin (phone_e164 gin_trgm_ops)
  where phone_e164 is not null;

create index concurrently if not exists contacts_workspace_wa_id_trgm_idx
  on public.contacts using gin (wa_id gin_trgm_ops)
  where wa_id is not null;

create index concurrently if not exists contacts_workspace_email_trgm_idx
  on public.contacts using gin (email gin_trgm_ops)
  where email is not null;
