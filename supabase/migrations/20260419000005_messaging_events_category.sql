-- BORD-227: Add category column to messaging_events
-- Allows automatic classification of inbound messages into categories
-- for analytics, routing, and reporting.

alter table public.messaging_events
  add column if not exists category text not null default 'other'
  check (category in ('inquiry', 'support', 'complaint', 'opt_out', 'greeting', 'transactional', 'other'));

comment on column public.messaging_events.category is 'BORD-227: Auto-classified category for inbound messages (inquiry, support, complaint, opt_out, greeting, transactional, other)';
