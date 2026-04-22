-- BORD-334: persist structured Meta rejection details alongside the
-- human-readable summary. The existing `rejection_reason` column holds
-- the short string; this column stores the full payload (code, subcode,
-- error_user_msg, error_data, fbtrace_id) so the UI can show real reasons
-- and we can build per-subcode analytics later.
alter table public.templates
  add column if not exists rejection_details jsonb;

comment on column public.templates.rejection_details is 'Full Meta error payload (code, subcode, user_msg, details, fbtrace_id) from last submission failure.';
