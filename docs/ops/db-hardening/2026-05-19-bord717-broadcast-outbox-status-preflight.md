# BORD-717 broadcast_outbox.status preflight

Generated: 2026-05-19T08:19:39Z

## Scope

This read-only live Supabase preflight checks whether `public.broadcast_outbox.status` can be constrained to the finite values currently written by the broadcast engine.

Allowed values for this slice:

- `pending`
- `sent`
- `failed`

## Live status distribution

| Status | Rows |
| --- | ---: |
| _(no rows)_ | 0 |

## Aggregate counts

| Metric | Rows |
| --- | ---: |
| `total_rows` | 0 |
| `pending_rows` | 0 |
| `sent_rows` | 0 |
| `failed_rows` | 0 |
| `bad_status_rows` | 0 |

## Existing constraint posture

- Existing `broadcast_outbox` constraints inspected: 9
- Existing status-related CHECK before this slice: `status IS NOT NULL` only.
- No finite allowed-value CHECK existed for `broadcast_outbox.status` at preflight time.

## Decision

- Add `broadcast_outbox_status_check` as `CHECK (status IN ('pending', 'sent', 'failed')) NOT VALID`, then validate it in the same migration.
- No data cleanup is required because `bad_status_rows = 0`.
- This is intentionally limited to `broadcast_outbox`; broader outbox job status enums/checks are out of scope for BORD-717.

## Raw artifact

- `docs/ops/db-hardening/artifacts/2026-05-19-bord717-broadcast-outbox-status-preflight.json`
