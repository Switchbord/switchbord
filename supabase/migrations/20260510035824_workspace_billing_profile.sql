begin;

-- Public beta billing metadata for Stripe-backed SaaS billing.
--
-- Switchbord keeps card details, invoice rendering, tax-ID validation, and
-- invoice downloads in Stripe-hosted Checkout/Customer Portal. The app stores
-- only workspace-scoped billing identity and Stripe object references inside
-- workspaces.metadata->'billing'. This keeps the initial owner sign-up low
-- friction and avoids PCI-sensitive data storage in Supabase.

comment on column public.workspaces.metadata is
  'Workspace metadata. billing contains non-secret SaaS billing profile fields plus Stripe customer/subscription/invoice references; never store card or bank details here.';

create index if not exists workspaces_stripe_customer_id_idx
  on public.workspaces using btree ((metadata #>> '{billing,stripeCustomerId}'))
  where metadata #>> '{billing,stripeCustomerId}' is not null;

create index if not exists workspaces_stripe_subscription_id_idx
  on public.workspaces using btree ((metadata #>> '{billing,stripeSubscriptionId}'))
  where metadata #>> '{billing,stripeSubscriptionId}' is not null;

create table if not exists public.stripe_webhook_events (
  event_id text primary key,
  event_type text not null,
  workspace_id uuid references public.workspaces(id) on delete set null,
  processing_started_at timestamptz not null default timezone('utc', now()),
  processed_at timestamptz
);

alter table public.stripe_webhook_events enable row level security;

comment on table public.stripe_webhook_events is
  'Idempotency ledger for Stripe webhook event IDs. Written by service-role webhook handler only.';

commit;
