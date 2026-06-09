-- BORD-847: Per-workspace default Insights channel.
--
-- Lets a workspace pin a preferred WhatsApp channel for the /insights page so
-- the channel selector defaults to it. Nullable + ON DELETE SET NULL so that
-- removing a channel simply clears the default (falls back to "all channels").
-- No backfill: existing workspaces start with no default (all channels).

begin;

alter table public.workspaces
  add column if not exists default_insights_channel_id uuid
    references public.channels(id) on delete set null;

comment on column public.workspaces.default_insights_channel_id is 'BORD-847: Preferred WhatsApp channel for the /insights page channel selector. Null = all channels.';

commit;
