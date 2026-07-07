-- GB-Agent: opt-in toggle for including bounded customer travel context in connector JSON.
--
-- The context itself is already stored server-only in contact_travel_context_snapshots
-- and sanitized to gb_travel_context_v1 before any selected conversation can hydrate it.
-- This workspace setting controls whether the GB-Agent draft request includes that
-- bounded customerTravelContext packet at all. Default false preserves the prior
-- chat/campaign-only connector payload.

begin;

alter table public.gb_agent_workspace_settings
  add column if not exists include_customer_travel_context boolean not null default false;

comment on column public.gb_agent_workspace_settings.include_customer_travel_context is
  'When true, GB-Agent draft JSON includes the bounded gb_travel_context_v1 customerTravelContext packet from selected contact travel snapshots. Default false preserves chat/campaign-only context.';

commit;
