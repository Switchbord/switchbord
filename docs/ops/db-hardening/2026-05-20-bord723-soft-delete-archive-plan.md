# BORD-723 — Soft-delete and archive semantics standardization

Date: 2026-05-20
Issue: BORD-723

## Objective

Standardize how Switchbord names and interprets reversible archive state, soft deletion, and workflow terminal timestamps.

This is a P2 planning/standardization slice. It intentionally avoids production DDL because lifecycle semantics are product-visible and existing live schema already has coverage for current soft-delete/archive columns.

## Live artifact

- `docs/ops/db-hardening/artifacts/2026-05-20-bord723-soft-delete-archive-inventory.json`

## Canonical semantics

### `deleted_at`

Use for soft-delete/anonymization lifecycle.

Meaning:
- Row is logically removed from normal product views.
- Row may have PII redacted/anonymized.
- Used for GDPR erasure or user-visible deletion.
- Product queries should exclude `deleted_at IS NOT NULL` by default unless explicitly auditing or restoring.

Current live examples:
- `contacts.deleted_at`
- `conversation_notes.deleted_at`

### `archived_at`

Use for reversible visibility/archive state.

Meaning:
- Row remains active business history.
- Row is hidden from the primary operational view.
- Row can be restored/unarchived or reactivated by new inbound activity.
- Not an erasure or deletion signal.

Current live example:
- `conversations.archived_at`

### `closed_at` / `completed_at`

Use for workflow terminal timestamps by default.

Meaning:
- Workflow/run/session ended at this time.
- Not a deletion signal.
- Not an archive signal unless paired with explicit product state.

Compatibility exception:
- `conversations.closed_at` exists in current schema and app code sets/clears it together with `conversations.archived_at` in archive/close and unarchive/reopen flows. Treat it as a legacy paired archive marker until a dedicated reconciliation slice decides whether to deprecate it, preserve it, or enforce synchronization.

Current live examples:
- `conversations.closed_at` (legacy paired archive/close marker)
- `conversation_review_requests.closed_at`
- `website_widget_sessions.closed_at`
- `contact_import_jobs.completed_at`
- `journey_runs.completed_at`
- `responder_runs.completed_at`

### `status = 'archived'`

Treat as legacy/domain enum archive state.

Guidance:
- Existing enum values remain for compatibility.
- New archive flows should prefer timestamp-backed `archived_at` when restore/query timing matters.
- If a table has both `status` and `archived_at`, product code should define a single source of truth or add an explicit sync trigger in a future migration.

Current live enum domains include:
- `campaign_status`
- `conversation_status`
- `journey_status`

## Live findings

Counts from production snapshot:

| Table | Total | Archive/delete count |
| --- | ---: | ---: |
| `contacts` | 28,337 | `deleted_at IS NOT NULL` = 0 |
| `conversations` | 13,381 | `archived_at IS NOT NULL` = 767 |
| `conversations` | 13,381 | `status = 'archived'` = 0 |
| `campaigns` | 143 | `status = 'archived'` = 0 |
| `journeys` | 3 | `status = 'archived'` = 0 |

Index coverage already present:
- `idx_contacts_deleted_at` on `(workspace_id, deleted_at)` where `deleted_at IS NOT NULL`
- `conversations_workspace_archived_idx` on `(workspace_id, archived_at, last_message_at DESC)`
- conversation review request open/closed partial indexes around `closed_at`

Known gap:
- `conversation_notes.deleted_at` currently relies on conversation/workspace note indexes plus query filters; it does not have a dedicated `(workspace_id, deleted_at)` partial index. That may be fine while deleted note volume is low, but it should be revisited if audit/restore queries grow.

## Decision for this slice

No production DDL.

Rationale:
- Core active lifecycle columns (`contacts.deleted_at`, `conversations.archived_at`) already have matching index coverage.
- `conversation_notes.deleted_at` has no dedicated deleted-at partial index, but this slice does not establish enough scale/query pressure to justify immediate DDL.
- Adding `deleted_at` or `archived_at` to additional tables would be product-visible and requires explicit lifecycle/restoration decisions.
- Current live data shows `conversations.archived_at` is the active archive marker while `conversations.status='archived'` is unused.
- Current app behavior still pairs `conversations.closed_at` with `archived_at`, so a future compatibility decision is needed before changing either column.

## Required convention for future schema work

When adding a lifecycle column, choose exactly one:

1. `deleted_at` — logical deletion / erasure / anonymization lifecycle.
2. `archived_at` — reversible hiding / operational archive lifecycle.
3. `closed_at` or `completed_at` — workflow terminal timestamp only.

Do not use `closed_at` or `completed_at` as a hidden deletion/archive flag.

## Follow-ups

1. Decide whether `conversations.status='archived'` should be deprecated in favor of `archived_at` only, or synchronized by trigger.
2. Audit application reads on `contacts` and `conversation_notes` to verify product views consistently filter `deleted_at IS NULL`.
3. If deleted note volume or audit/restore queries grow, add `conversation_notes (workspace_id, deleted_at) WHERE deleted_at IS NOT NULL`.
4. Reconcile current `conversations.closed_at` + `archived_at` pairing: choose archived_at-only, closed_at-only, or explicit trigger synchronization.
5. For campaign/journey archive UX, decide whether enum-only archive state is sufficient or whether reversible archive timestamps are needed.

## Acceptance mapping

- Inventory of soft-delete/archive columns: yes.
- Canonical naming and semantics documented: yes.
- Existing indexes reviewed: yes.
- Migration decision documented: yes, no DDL required for this P2 slice.
- Follow-up plan documented: yes.
