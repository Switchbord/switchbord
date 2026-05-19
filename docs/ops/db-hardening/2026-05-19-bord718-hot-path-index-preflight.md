# BORD-718 hot-path index preflight

Generated: 2026-05-19T09:12:00Z

## Scope

This live preflight inventories hot-path indexes for worker/outbox, inbox message timelines, conversation lists, webhook timelines, responder runs, and draft review queues. This PR intentionally lands the smallest non-duplicative index set rather than the full BORD-718 candidate list.

## Live row counts

| Table | Rows |
| --- | ---: |
| `conversations` | 13254 |
| `message_drafts` | 0 |
| `messages` | 42467 |
| `outbox_jobs` | 113549 |
| `responder_runs` | 0 |
| `webhook_events` | 84188 |

## Candidate assessment

| Candidate | Exact exists | Related indexes | Decision |
| --- | --- | ---: | --- |
| `outbox_jobs_pending_due_priority_idx` | False | 1 | defer — existing `idx_outbox_jobs_status_schedule(status, scheduled_at, priority)` is already used by claim-like EXPLAIN; avoid adding a near-duplicate in this slice. |
| `messages_workspace_conversation_time_idx` | False | 4 | add — existing `idx_messages_conversation_created` supports conversation timeline but filters `workspace_id`; add tenant-leading composite index. |
| `conversations_workspace_status_last_message_idx` | False | 4 | defer — existing `idx_conversations_last_message(workspace_id, last_message_at DESC)` and `idx_conversations_workspace_status(workspace_id, status)` cover current list paths; needs a separate query-specific decision. |
| `webhook_events_workspace_channel_time_idx` | False | 1 | add — existing `idx_webhook_events_workspace_received` filters channel after scanning workspace timeline; add channel in the key for channel-scoped timeline/debug paths. |
| `responder_runs_workspace_conversation_time_idx` | False | 0 | add — no related conversation-time index exists; table is empty now but is a new/hot AI review path. |
| `message_drafts_workspace_status_time_idx` | False | 0 | defer — live columns use `proposed_at`, not `created_at`; existing `idx_message_drafts_workspace_created(workspace_id, proposed_at DESC)` and conversation/status index cover current empty table better than the candidate as written. |

## EXPLAIN before

- Worker claim-like query: Index Scan via idx_outbox_jobs_status_schedule.
- Message timeline literal sample (201 rows in chosen conversation): Index Scan via idx_messages_conversation_created.
- Webhook channel timeline literal sample (83956 rows for chosen channel): Index Scan via idx_webhook_events_workspace_received.

## Indexes added in this slice

- `messages_workspace_conversation_time_idx` on `public.messages (workspace_id, conversation_id, created_at DESC)`.
- `webhook_events_workspace_channel_time_idx` on `public.webhook_events (workspace_id, channel_id, received_at DESC)`.
- `responder_runs_workspace_conversation_time_idx` on `public.responder_runs (workspace_id, conversation_id, created_at DESC)`.

The migration uses `CREATE INDEX CONCURRENTLY` so it must be applied outside a transaction. Production rollout should use the direct `psql` + migration-history repair pattern used by the prior DB-hardening slices if Supabase CLI migration drift prevents `db push`.

## Raw artifacts

- `docs/ops/db-hardening/artifacts/2026-05-19-bord718-hot-path-index-preflight.json`
- `docs/ops/db-hardening/artifacts/2026-05-19-bord718-hot-path-index-focused-preflight.json`
