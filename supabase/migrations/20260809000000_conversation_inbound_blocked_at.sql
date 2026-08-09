begin;

-- BORD-1008: per-conversation inbound kill switch. When set, webhook processing
-- retains only bounded provider id/type/timestamp evidence and does not download
-- or process new inbound content/media. Outbound replies remain possible; contact
-- consent and subscription fields are intentionally left untouched.
alter table public.conversations
  add column if not exists inbound_blocked_at timestamptz null;

comment on column public.conversations.inbound_blocked_at is
  'Operator Block inbound kill switch. null = normal inbound processing; timestamptz = blocked since that instant (no download/process of new inbound content/media; outbound still allowed; consent unchanged).';

create index if not exists idx_conversations_workspace_inbound_blocked
  on public.conversations (workspace_id)
  where inbound_blocked_at is not null;

commit;
