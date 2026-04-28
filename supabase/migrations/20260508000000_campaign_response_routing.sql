-- BORD-429 / FUTURA-07: deterministic campaign button response routing state.

alter table public.campaign_recipients
  add column if not exists metadata jsonb not null default '{}'::jsonb,
  add column if not exists responded_at timestamptz,
  add column if not exists response_button_id text,
  add column if not exists response_button_title text,
  add column if not exists response_inbound_message_id uuid references public.messages(id) on delete set null;

create index if not exists idx_campaign_recipients_response_button
  on public.campaign_recipients(workspace_id, campaign_id, response_button_id)
  where response_button_id is not null;

comment on column public.campaign_recipients.metadata is
  'Campaign recipient metadata including deterministic response routing audit details.';
comment on column public.campaign_recipients.responded_at is
  'First campaign response timestamp recorded by deterministic button routing.';
comment on column public.campaign_recipients.response_button_id is
  'Button id from the first routed campaign response.';
comment on column public.campaign_recipients.response_button_title is
  'Button title from the first routed campaign response.';
comment on column public.campaign_recipients.response_inbound_message_id is
  'Inbound message that first recorded this campaign response.';
