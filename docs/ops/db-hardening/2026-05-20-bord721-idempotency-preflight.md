# BORD-721 — DB hardening P1: idempotency/dedupe naming and uniqueness

Date: 2026-05-20
Issue: BORD-721
Owner: Hermes Agent

## Objective

Standardize and document idempotency conventions across retry-prone write paths, verify uniqueness guarantees for critical paths, and apply only low-risk schema changes in this slice.

## Canonical convention

- Internal dedupe key: `idempotency_key`
- Provider identifiers: `provider_event_id`, `provider_message_id`, `provider_delivery_id`
- Legacy term to phase out in future writes: `dedupe_key`

## Live aggregate findings (pre-apply)

Source artifacts:
- `docs/ops/db-hardening/artifacts/2026-05-20-bord721-idempotency-inventory.json`
- `docs/ops/db-hardening/artifacts/2026-05-20-bord721-postmigration-verification.json`

Summary:
- `webhook_events`: 95,320 rows; `dedupe_key` null=2; duplicate `dedupe_key`=0; duplicate `(source,delivery_id)`=0
- `outbox_jobs`: 128,039 rows; `dedupe_key` null=6; duplicate `(workspace_id,dedupe_key)`=0
- `account_alerts`: 0 rows; duplicate `(workspace_id,dedupe_key)`=0
- `message_drafts`: 0 rows; duplicate `(workspace_id,idempotency_key)`=0
- `responder_runs`: 0 rows; duplicate `(workspace_id,idempotency_key)`=0
- `inbound_webhook_runs`: 0 rows; duplicate `(config_id,idempotency_key)` under `signature_valid=true`=0

Interpretation:
- Critical retry paths already have explicit DB uniqueness constraints.
- Current data does not block introducing additional guardrails (no duplicate debt found in covered keys).
- Post-migration verification confirms trigger sync is active and no `dedupe_key`/`idempotency_key` mismatches were introduced.

## Inventory of critical retry paths

1. `webhook_events.dedupe_key` — UNIQUE (`webhook_events_dedupe_key_key`)
2. `webhook_events.(source, delivery_id)` — UNIQUE (`webhook_events_source_delivery_id_key`)
3. `outbox_jobs.(workspace_id, dedupe_key)` — UNIQUE (`outbox_jobs_workspace_id_dedupe_key_key`)
4. `account_alerts.(workspace_id, dedupe_key)` — UNIQUE (`account_alerts_workspace_id_dedupe_key_key`)
5. `message_drafts.(workspace_id, idempotency_key)` — partial UNIQUE index (`idx_message_drafts_workspace_idempotency`) where key not null
6. `responder_runs.(workspace_id, idempotency_key)` — UNIQUE (`responder_runs_workspace_id_idempotency_key_key`)
7. `inbound_webhook_runs.(config_id, idempotency_key)` — partial UNIQUE index (`idx_inbound_webhook_runs_config_idempotency`) where key not null and signature valid
8. `message_events.(workspace_id, provider_event_id)` — UNIQUE (`message_events_workspace_id_provider_event_id_key`)

## Scope decision for this slice

Low-risk, backwards-compatible only:
- Keep legacy `dedupe_key` columns intact (no column rename in BORD-721).
- Add compatibility columns and triggers that establish `idempotency_key` as canonical naming without breaking legacy writers/readers.
- Preserve existing unique constraint names used by duplicate-key error handling paths.
- Fail fast on DDL lock contention (`lock_timeout`, `statement_timeout`) for the additive compatibility migration.
- Split potentially blocking index creation into a dedicated non-transactional migration using `CREATE INDEX CONCURRENTLY`.

Out of scope (follow-up):
- Renaming physical columns `dedupe_key -> idempotency_key` on hot tables.
- Renaming existing unique constraints currently matched by application error text.

## Rollout safety notes

- Several runtime paths identify duplicates by checking unique constraint names in error strings (e.g. `outbox_jobs_workspace_id_dedupe_key_key`).
- Any physical rename of these constraints without simultaneous code rollout can create false-negative duplicate detection.
- Therefore this slice introduces additive compatibility only.
