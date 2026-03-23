# Internal API Specification

This document describes the compatibility and product API surfaces we expose to replace the Charles touchpoints.

## Authentication

- Internal operator APIs are intended to move behind signed bearer tokens or Supabase session enforcement, but the current repo still treats several surfaces as staging endpoints.
- Webhook endpoints require `X-Hub-Signature-256` (Meta) or HMAC/legacy tokens for partner hooks.
- Compatibility endpoints are expected to move toward scoped caller credentials; monitor usage via audit logs while the compatibility layer is still being finalized.

## Public Endpoints

### `POST /api/v0/webhooks/incoming/*`

- Ingest webhooks from Meta and partners.
- Body: raw provider payload; metadata provided via headers (timestamp, delivery ID, event type).
- Must verify signature before writing to `webhook_events`.
- Acknowledge with `{ "status": "success" }`.
- Replay support: `POST /internal/webhooks/{id}/replay`.

### `POST /webhooks/v0/rest-trigger/organization/{org}/flow/{flow}/trigger`

- Compatibility endpoint for journeys.
- Body: `{ "phone_number": "+49123456789", "any_key": "value" }`.
- Validates template data and records intent before enqueuing a journey trigger.
- Responds with `{ "message": "Triggered flow successfully." }`.

### `PUT /api/v1beta/contact/`

- Compatibility endpoint for contact mutations.
- Body: `external_reference_id`, `source_type`, `person_properties` (e.g., `date_of_birth`).
- Returns success message and affected contact ID.

### `POST /internal/webhooks/{id}/replay`

- Replay a webhook envelope with the same normalized event ID.
- Must log replay attempts and avoid mutating the original raw payload.
- Returns the new event run ID and status.

## Operational Endpoints

- `GET /health` and `GET /ready` expose build version, `buildVersion`, and readiness state.
- `GET /internal/runtime` shows queue depths, heartbeat timestamps, and feature-flag status.
- `GET /internal/webhooks`, `/internal/webhooks/{id}`, and `/internal/webhook-rejections` provide forensic access.
- `GET /internal/events` lists normalized inbound events with filtering by tenant, event type, and cursor.

## Response Conventions

- Always return `status` and `message` fields in compatibility responses.
- Include `errors` array with validation failures in a structured format.
- Use consistent HTTP status codes (`200` for success, `400` for validation, `401` for auth failures, `500` for server errors).

## Rate Limits

- Provider-facing endpoints must validate per-tenant feature flag state before accepting new payloads.
- Outbound controllers enforce per-phone-number and per-recipient pair-rate limits via `apps/worker`.

## Observability

- Every API response includes `requestId`.
- Exceptions are logged with telemetry hooks from `packages/observability`.
- Use `apps/api` instrumentation to tie inbound webs to outbound intents for end-to-end tracing.
