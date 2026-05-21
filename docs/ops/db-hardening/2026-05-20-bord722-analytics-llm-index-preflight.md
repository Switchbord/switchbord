# BORD-722 — Analytics/LLM/message-event index + uniqueness coverage

Date: 2026-05-20
Issue: BORD-722

## Objective

Validate analytics rollup uniqueness and event-path index coverage on live production schema, and add low-risk migrations only if gaps exist.

## Scope reviewed

- `analytics_daily_message_volume`
- `analytics_daily_agent_usage`
- `analytics_daily_token_spend`
- `llm_usage_events`
- `llm_model_pricing`
- `message_events`
- `message_click_events`
- `messaging_events`
- `usage_stats`
- `responder_runs`

## Live inventory artifact

- `docs/ops/db-hardening/artifacts/2026-05-20-bord722-analytics-llm-index-inventory.json`

## Findings

1) Daily rollup uniqueness

Already enforced with workspace/date-leading unique keys:
- `idx_admv_workspace_date` on `analytics_daily_message_volume (workspace_id, date)`
- `idx_adau_workspace_date_agent` on `analytics_daily_agent_usage (workspace_id, date, agent_id)`
- `idx_adts_workspace_date_model` on `analytics_daily_token_spend (workspace_id, date, model)`

Duplicate-group checks on live data returned zero for all three rollup shapes.

2) LLM usage dashboard index coverage

`llm_usage_events` already has workspace-leading time/model/source indexes:
- `idx_llm_usage_events_workspace_created`
- `idx_llm_usage_events_workspace_occurred`
- `idx_llm_usage_events_workspace_model`
- `idx_llm_usage_events_workspace_source`
- plus equivalent `llm_usage_ws_*` indexes

No missing workspace/time coverage detected.

3) Message event/click coverage

- `message_events`: unique provider event key (`workspace_id, provider_event_id`) exists, but there was no explicit `(workspace_id, created_at DESC)` index for workspace-scoped event timelines.
- `message_click_events`: had message/workspace single-column indexes, but lacked `(workspace_id, occurred_at DESC)` and `(message_id, occurred_at DESC)` hot-path indexes.
- `messaging_events`: `idx_messaging_events_workspace_occurred` and related workspace/event indexes already present.

Planned fix in this slice:
- Add three concurrent indexes via `20260530000002_message_events_click_hot_indexes.sql`:
  - `message_events_workspace_created_idx`
  - `message_click_events_workspace_occurred_idx`
  - `message_click_events_message_occurred_idx`

These are additive, non-breaking, and aligned to observed query patterns in event timeline/drilldown code.

4) Cost consistency note

Observed mixed type conventions already in schema:
- `llm_usage_events.cost_usd` = numeric
- `llm_usage_events.cost_usd_micros` = integer
- `responder_runs.cost_usd_micros` = bigint
- `analytics_daily_token_spend.estimated_cost` = numeric

Current sums in sampled production snapshot are zero, so no actionable numeric drift signal was observed in this slice. Type divergence is documented for future normalization but not changed here.

## Decision for this slice

Add one focused additive migration for message event hot-path coverage:
- `20260530000002_message_events_click_hot_indexes.sql`

Rationale:
- Acceptance criteria call out message/time index coverage for event tables.
- Live discovery found coverage gaps for workspace+time and message+time access patterns on event tables.
- Migration is low-risk and non-breaking (concurrent indexes only).

## Acceptance mapping

- Live index inventory attached: yes
- Rollup duplicate prevention verified: yes
- LLM workspace/time index coverage verified: yes
- Message event/click time index coverage added in this slice: yes
- Cost type inconsistency documented: yes
- Duplicate debt blocking unique indexes: none
- Migration rehearsal for new indexes: pass (index existence verified)
