-- Add channel_type column to channels table
-- Values: 'test' | 'production' (default: 'production')
-- Part of BORD-NEW-4/BORD-NEW-5 multi-channel foundation

alter table public.channels
  add column if not exists channel_type text not null default 'production'
    check (channel_type in ('test', 'production'));

comment on column public.channels.channel_type is
  'Whether this channel is a test channel or a live production channel. Values: test | production.';

-- Add channel_id to outbox_jobs so the worker can route by channel
-- without first loading the message payload
alter table public.outbox_jobs
  add column if not exists channel_id uuid references public.channels(id) on delete set null;

comment on column public.outbox_jobs.channel_id is
  'Optional: the channel this job is scoped to. Set on message.dispatch jobs to enable per-channel credential routing.';

create index if not exists idx_outbox_jobs_channel_id
  on public.outbox_jobs(channel_id)
  where channel_id is not null;
