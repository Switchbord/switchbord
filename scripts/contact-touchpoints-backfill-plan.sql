-- contact_touchpoints backfill plan — READ-ONLY sizing
-- =====================================================
--
-- Purpose: size the unified timeline backfill that would project existing
-- messages (+ conversations metadata) and call_events into contact_touchpoints
-- once that table exists.
--
-- HARD RULES:
--   * SELECT (and optional EXPLAIN) only.
--   * No INSERT / UPDATE / DELETE / MERGE / CREATE / ALTER / DROP / TRUNCATE.
--   * Does NOT require public.contact_touchpoints to exist.
--   * Does NOT require public.twenty_crm_sync_events to exist.
--
-- Usage:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f scripts/contact-touchpoints-backfill-plan.sql
--
-- Optional filter (example):
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -v workspace_id="'<uuid>'" \
--     -f scripts/contact-touchpoints-backfill-plan.sql
--   (queries that honor :workspace_id are marked; default is all workspaces)

\set ON_ERROR_STOP on

-- ---------------------------------------------------------------------------
-- 1. Estate-level source counts
-- ---------------------------------------------------------------------------
select
  (select count(*) from public.contacts) as contacts,
  (select count(*) from public.conversations) as conversations,
  (select count(*) from public.messages) as messages,
  (select count(*) from public.call_events) as call_events;

-- ---------------------------------------------------------------------------
-- 2. Messages projected as touchpoints — per workspace
--    Assumed mapping (design-time): 1 message → 1 touchpoint row of kind
--    'message_inbound' | 'message_outbound' (derived from messages.direction).
-- ---------------------------------------------------------------------------
select
  w.slug,
  w.id as workspace_id,
  count(m.id) as message_touchpoints,
  count(m.id) filter (where m.direction::text ilike '%in%') as inbound_like,
  count(m.id) filter (where m.direction::text ilike '%out%') as outbound_like,
  min(m.created_at) as oldest_message_at,
  max(m.created_at) as newest_message_at,
  count(distinct m.contact_id) as contacts_with_messages,
  count(distinct m.conversation_id) as conversations_with_messages
from public.workspaces w
left join public.messages m on m.workspace_id = w.id
group by w.id, w.slug
order by message_touchpoints asc, w.slug;

-- ---------------------------------------------------------------------------
-- 3. Conversations projected as optional synthetic touchpoints
--    Some timeline designs emit a single 'conversation_opened' row per
--    conversation in addition to per-message rows. Size both so the operator
--    can choose.
-- ---------------------------------------------------------------------------
select
  w.slug,
  w.id as workspace_id,
  count(cv.id) as conversation_rows,
  min(cv.created_at) as oldest_conversation_at,
  max(cv.created_at) as newest_conversation_at,
  max(cv.last_message_at) as latest_last_message_at
from public.workspaces w
left join public.conversations cv on cv.workspace_id = w.id
group by w.id, w.slug
order by conversation_rows asc, w.slug;

-- ---------------------------------------------------------------------------
-- 4. call_events projected as touchpoints (today should be ~0)
-- ---------------------------------------------------------------------------
select
  w.slug,
  w.id as workspace_id,
  count(ce.id) as call_event_touchpoints,
  min(ce.missed_at) as oldest_missed_at,
  max(ce.missed_at) as newest_missed_at
from public.workspaces w
left join public.call_events ce on ce.workspace_id = w.id
group by w.id, w.slug
order by call_event_touchpoints asc, w.slug;

-- ---------------------------------------------------------------------------
-- 5. Combined upper-bound touchpoint count per workspace
--    upper_bound = messages + call_events
--    (+ conversations if the design adds conversation_opened rows)
-- ---------------------------------------------------------------------------
select
  w.slug,
  w.id as workspace_id,
  coalesce(m.n, 0) as from_messages,
  coalesce(ce.n, 0) as from_call_events,
  coalesce(cv.n, 0) as from_conversations_if_included,
  coalesce(m.n, 0) + coalesce(ce.n, 0) as touchpoints_messages_and_calls,
  coalesce(m.n, 0) + coalesce(ce.n, 0) + coalesce(cv.n, 0)
    as touchpoints_if_conversation_opened_too
from public.workspaces w
left join (
  select workspace_id, count(*)::bigint as n from public.messages group by 1
) m on m.workspace_id = w.id
left join (
  select workspace_id, count(*)::bigint as n from public.call_events group by 1
) ce on ce.workspace_id = w.id
left join (
  select workspace_id, count(*)::bigint as n from public.conversations group by 1
) cv on cv.workspace_id = w.id
order by touchpoints_messages_and_calls asc, w.slug;

-- ---------------------------------------------------------------------------
-- 6. Largest per-contact touchpoint counts (validates index choice)
--    Primary recommendation: btree (workspace_id, contact_id, occurred_at desc)
--    on contact_touchpoints. If max_per_contact is huge, also consider a
--    partial / BRIN on occurred_at for estate-wide range scans.
-- ---------------------------------------------------------------------------
with per_contact as (
  select
    m.workspace_id,
    m.contact_id,
    count(*)::bigint as message_touchpoints
  from public.messages m
  group by m.workspace_id, m.contact_id
)
select
  w.slug,
  w.id as workspace_id,
  count(*)::bigint as contacts_with_any_message,
  coalesce(max(pc.message_touchpoints), 0) as max_messages_per_contact,
  coalesce(percentile_cont(0.50) within group (order by pc.message_touchpoints), 0)
    as p50_messages_per_contact,
  coalesce(percentile_cont(0.95) within group (order by pc.message_touchpoints), 0)
    as p95_messages_per_contact,
  coalesce(percentile_cont(0.99) within group (order by pc.message_touchpoints), 0)
    as p99_messages_per_contact
from public.workspaces w
left join per_contact pc on pc.workspace_id = w.id
group by w.id, w.slug
order by max_messages_per_contact desc nulls last, w.slug;

-- Top 25 hottest contacts by message count (estate-wide)
select
  m.workspace_id,
  w.slug,
  m.contact_id,
  count(*)::bigint as message_touchpoints,
  min(m.created_at) as oldest_message_at,
  max(m.created_at) as newest_message_at
from public.messages m
join public.workspaces w on w.id = m.workspace_id
group by m.workspace_id, w.slug, m.contact_id
order by message_touchpoints desc
limit 25;

-- ---------------------------------------------------------------------------
-- 7. Date-range histogram (monthly) — messages
--    Helps schedule backfill windows (e.g. month-by-month) and estimate
--    lock/IO pressure.
-- ---------------------------------------------------------------------------
select
  date_trunc('month', m.created_at) as month_utc,
  count(*)::bigint as message_rows,
  count(distinct m.workspace_id)::int as workspaces,
  count(distinct m.contact_id)::bigint as distinct_contacts
from public.messages m
group by 1
order by 1;

-- ---------------------------------------------------------------------------
-- 8. Direction / status mix (mapper truths)
-- ---------------------------------------------------------------------------
select
  m.direction::text as direction,
  m.status::text as status,
  count(*)::bigint as n
from public.messages m
group by 1, 2
order by n desc;

-- ---------------------------------------------------------------------------
-- 9. Optional EXPLAIN for the heaviest aggregation (planning only)
--    Uncomment when investigating planner choices on a snapshot.
-- ---------------------------------------------------------------------------
-- explain (analyze false, buffers false, verbose false)
-- select workspace_id, contact_id, count(*)
-- from public.messages
-- group by 1, 2
-- order by 3 desc
-- limit 25;

-- ---------------------------------------------------------------------------
-- 10. Sanity: rows that would be undroppable / skipped by a careful mapper
-- ---------------------------------------------------------------------------
select
  count(*) filter (where contact_id is null)::bigint as messages_missing_contact_id,
  count(*) filter (where conversation_id is null)::bigint as messages_missing_conversation_id,
  count(*) filter (where body is null)::bigint as messages_null_body,
  count(*) filter (where btrim(coalesce(body, '')) = '')::bigint as messages_empty_body
from public.messages;

select
  count(*) filter (where contact_id is null)::bigint as call_events_unlinked_contact,
  count(*)::bigint as call_events_total
from public.call_events;
