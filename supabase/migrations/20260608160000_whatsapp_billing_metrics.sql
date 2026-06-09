-- BORD-852: WhatsApp billing / charges ingestion (Meta WABA analytics).
--
-- Two daily-rollup tables populated by the billing sync (ingestion service
-- packages/database/src/adapters/whatsapp-billing-ingest.ts). The /insights
-- Billing tab reads from THESE tables, never from Meta live, so page loads
-- don't hit the Graph API.
--
-- 1. whatsapp_billing_daily — per (waba, date, pricing_category, pricing_type)
--    volume + charge from pricing_analytics (the authoritative charges source).
-- 2. whatsapp_messaging_daily — per (waba, date) sent/delivered counts from the
--    legacy analytics field.

begin;

-- ─── whatsapp_billing_daily ────────────────────────────────────────────────
create table if not exists public.whatsapp_billing_daily (
  id               uuid          not null default gen_random_uuid(),
  workspace_id     uuid          not null references public.workspaces(id) on delete cascade,
  channel_id       uuid          references public.channels(id) on delete set null,
  waba_id          text          not null,
  date             date          not null,
  pricing_category text          not null,
  pricing_type     text          not null,
  currency         text          not null,
  message_volume   integer       not null default 0,
  charge_amount    numeric(14,4) not null default 0,
  synced_at        timestamptz   not null default now(),
  primary key (id),
  unique (workspace_id, waba_id, date, pricing_category, pricing_type)
);

create index if not exists whatsapp_billing_daily_workspace_date_idx
  on public.whatsapp_billing_daily (workspace_id, date);
create index if not exists whatsapp_billing_daily_workspace_channel_date_idx
  on public.whatsapp_billing_daily (workspace_id, channel_id, date);

comment on table public.whatsapp_billing_daily is
  'Daily WhatsApp pricing_analytics rollup (volume + charge by category/type) in the WABA currency. Populated by the billing sync — BORD-852.';
comment on column public.whatsapp_billing_daily.charge_amount is
  'Charge in the WABA native currency (currency column). FREE_* pricing types are 0.';
comment on column public.whatsapp_billing_daily.currency is
  'WABA native currency (e.g. EUR) resolved from the WABA base node.';

-- ─── whatsapp_messaging_daily ──────────────────────────────────────────────
create table if not exists public.whatsapp_messaging_daily (
  id           uuid        not null default gen_random_uuid(),
  workspace_id uuid        not null references public.workspaces(id) on delete cascade,
  channel_id   uuid        references public.channels(id) on delete set null,
  waba_id      text        not null,
  date         date        not null,
  sent         integer     not null default 0,
  delivered    integer     not null default 0,
  synced_at    timestamptz not null default now(),
  primary key (id),
  unique (workspace_id, waba_id, date)
);

create index if not exists whatsapp_messaging_daily_workspace_date_idx
  on public.whatsapp_messaging_daily (workspace_id, date);
create index if not exists whatsapp_messaging_daily_workspace_channel_date_idx
  on public.whatsapp_messaging_daily (workspace_id, channel_id, date);

comment on table public.whatsapp_messaging_daily is
  'Daily WhatsApp legacy analytics rollup (sent/delivered message counts) per WABA. Populated by the billing sync — BORD-852.';

-- ─── RLS ───────────────────────────────────────────────────────────────────
-- Writes happen via the service-role admin client. App-level reads also go
-- through the server-side admin client, but we still grant workspace members
-- read access (mirrors campaign_mm_metrics + ai_agent_executions patterns).
alter table public.whatsapp_billing_daily enable row level security;
alter table public.whatsapp_messaging_daily enable row level security;

create policy "service role full access"
  on public.whatsapp_billing_daily
  to service_role
  using (true)
  with check (true);

create policy "workspace members can view whatsapp billing"
  on public.whatsapp_billing_daily for select
  using (
    workspace_id in (
      select workspace_id from public.workspace_members
      where user_id = auth.uid()
    )
  );

create policy "service role full access"
  on public.whatsapp_messaging_daily
  to service_role
  using (true)
  with check (true);

create policy "workspace members can view whatsapp messaging"
  on public.whatsapp_messaging_daily for select
  using (
    workspace_id in (
      select workspace_id from public.workspace_members
      where user_id = auth.uid()
    )
  );

commit;
