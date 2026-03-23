# Webhook Specification

Webhooks are treated as first-class objects. This spec defines how we intake, verify, normalize, and observe every incoming payload from Meta or partner systems.

## Goals

1. Verify authenticity for every delivery, whether it is a message, status, template update, or interactive reply.
2. Persist the raw webhook event for audit, replay, and retention controls.
3. Normalize each webhook event into a known internal event family.
4. Provide replay tools, rejection inspection, and operational visibility.

## Webhook Event Model

Every delivery creates a `webhook_events` row with:

- `tenant_id`, `provider`, `provider_scope` (WABA ID or phone-number ID).
- `event_family`, `external_event_id`, `delivery_id`.
- `received_at`, `verification_status`, `normalization_status`.
- `headers`, `query_params`, `body_sha256`, `raw_body`.
- `response_status` (for acks) and `replay_attempts`.

### Verification

- Meta uses `X-Hub-Signature-256`; validate before persisting.
- Partner webhooks may provide HMAC (timestamp + body) or static tokens.
- Failed verifications go into `webhook_rejections` with minimal safe body capture, rejection reason, IP, timestamp, and headers.

## Normalized Event Families

We map provider payloads into predictable internal events:

- `provider.message.inbound`
- `provider.message.status`
- `provider.template.updated`
- `provider.template.deleted`
- `provider.conversation.updated`
- `provider.media.available`
- `integration.partner.event`

Each normalized event stores:

- canonical `event_id`
- references to the original webhook event
- tenant context, contact identity, message IDs, template IDs
- correlation IDs for auditing/telemetry

Normalization happens before downstream processors run, so every consumer works from the same structured payload.

## Replay & Deduplication

- Replays create new `webhook_replay_attempts` but do not mutate the original webhook event.
- Deduplicate by `delivery_id`/`event_id`; duplicates update a `latest_delivery` timestamp but do not reprocess unless a `replay` is requested.
- Enforce nonce windows and optionally maintain a replay cache for static-token partners.

## Operational Endpoints

- `GET /internal/webhooks` filters by tenant, event type, status, or cursor.
- `GET /internal/webhooks/:id` shows headers, raw body, and normalized event status.
- `GET /internal/webhook-rejections` and `/internal/webhook-rejections/:id` provide forensic views.
- `POST /internal/webhooks/:id/replay` reprocesses a webhook event after operator approval.
- `GET /internal/runtime` surfaces queue depth, worker lag, and backlog stats.

## Testing Requirements

Every webhook endpoint must have:

- signature validation tests
- malformed payload rejection tests
- duplicate delivery handling tests
- rejection persistence tests
- replay tests that verify idempotency

## Monitoring

- Track webhook latency (median <250 ms, <1% >1s).
- Monitor rejection and replay rates.
- Alert on webhook verification failures, duplicate storms, or abnormal backlog growth.
