-- BORD-315: operator-uploadable contact avatars
-- Meta's WhatsApp Cloud API does not expose end-user profile pictures via webhooks
-- (contacts[].profile carries only `name`; profile_picture_url exists only on the
-- business's own /whatsapp_business_profile). So we store an operator-uploaded
-- override URL on the contact itself. Display falls back to deterministic
-- colour-hashed initials when null.

alter table public.contacts add column if not exists avatar_url text;

comment on column public.contacts.avatar_url is
  'Operator-uploaded contact photo URL. Meta does not expose end-user WhatsApp profile pictures.';
