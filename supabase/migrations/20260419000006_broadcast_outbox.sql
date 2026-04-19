-- BORD-85: Broadcast outbox table for segment-based template sends
-- Each row represents one pending/sent/failed template message to a contact.

create table if not exists broadcast_outbox (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  campaign_id uuid not null,
  contact_id uuid not null,
  phone_number text not null,
  status text not null default 'pending',
  error_message text,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);

-- Index for efficiently fetching the next pending batch per workspace/campaign
create index if not exists idx_broadcast_outbox_ws_status_campaign
  on broadcast_outbox (workspace_id, status, campaign_id);
