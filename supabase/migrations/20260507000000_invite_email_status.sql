-- Add email delivery tracking columns to workspace_invites.
-- Populated synchronously at send-time (email_provider_id, email_status, email_sent_at)
-- and async via the Resend webhook (status progression, email_last_error).

begin;

alter table public.workspace_invites
  add column if not exists email_provider_id  text,
  add column if not exists email_status       text check (
    email_status in ('queued','send_failed','sent','delivered','delivery_delayed','bounced','complained')
  ),
  add column if not exists email_sent_at      timestamptz,
  add column if not exists email_last_error   text;

-- Fast lookup for the Resend webhook handler: given a Resend email ID, find the invite row.
create index if not exists idx_workspace_invites_email_provider_id
  on public.workspace_invites (email_provider_id)
  where email_provider_id is not null;

commit;
