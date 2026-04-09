# Platform Architecture

This document lays out the separation of concerns, deployment surfaces, and runtime contracts that make the internal WhatsApp platform credible, observable, and resilient.

## Core Objective

We treat Meta as the messaging infrastructure and build the orchestration layer above it. The architecture is designed around three immutable truths:

1. **Webhooks are the control plane.** Every inbound user message, delivery status, template update, or interactive reply arrives via webhook.
2. **Postgres (Supabase) is the source of truth.** Raw payloads, audit trails, rate-limit accounting, and conversation history must be recoverable without depending on Meta’s eventual consistency.
3. **Rate limits force queue ownership.** Per-phone-number throughput and per-recipient pair limits mean we cannot afford to fire messages on-demand from the frontend.

## Runtime Topology

| Surface | Responsibility | Deploy Target |
| --- | --- | --- |
| `apps/web` | Public marketing, opt-in flows, QR landing pages | Vercel |
| `apps/app` | Operator inbox, campaigns, journeys, diagnostics | Vercel |
| `apps/docs` | Internal Mintlify documentation | Vercel |
| `apps/api` | Canonical provider-facing ingress, webhook reception, compatibility endpoints, media helpers | Vercel |
| `apps/worker` | Outbound dispatch, retries, scheduled journeys, campaign scheduler | Railway |
| Supabase | Postgres, Auth, Storage, Realtime, RLS, and planned operational flag storage | Supabase |

## Principal Runtime Paths

- **Inbound webhook path:** Meta -> `apps/api` -> verified envelope -> Supabase event/outbox -> `apps/worker` processing pipelines.
- **Outbound send path:** Operator or automation -> Supabase outbound intent -> `apps/worker` scheduler -> Meta `messages` endpoint -> provider status webhooks update ledger.
- **Campaign path:** Operator builds audience + template -> dispatcher snapshots recipients -> queue ensures throttle, pair-rate, and priority lanes -> progress streams back to Realtime dashboards.
- **Journey path:** Provider event or webhooks enters event router -> journey engine versions nodes, timers, and branch logic -> `apps/worker` executes nodes with wait/delay semantics -> each step emits audit + metrics.

## Runtime Boundaries

- `apps/app`: conversation lists, thread detail, composer, assignments, templates, segments, campaigns, journeys, diagnostics, settings.
- `apps/web`: marketing site, QR/opt-in flows, public widgets, path to docs.
- `apps/api`: webhook ingress, compatibility endpoints, health/status surfaces, media upload helpers, template sync webhook callbacks.
- `apps/worker`: outbound dispatcher, retries, dead-letter handling, campaign scheduler, journey timer resumption, template sync, analytics aggregation, replay tooling.
- `Supabase`: canonical data, RLS-protected query surfaces for frontend, realtime Broadcast topics for conversation/campaign updates, and the planned home for runtime feature-flag state.

## Data Principles

- Retain every webhook envelope with metadata (`tenant_id`, `provider_scope`, `event_family`, `external_event_id`, `delivery_id`, headers, raw body) and explicit retention rules.
- Maintain append-only delivery history (`outbound_message_intents`, `message_status_events`) instead of overwriting fields.
- Keep conversation aggregates derived from the message ledger (no trusted client-state).
- Record template approvals, revisions, and sync status in tiered tables.
- Provide explicit suppression and opt-out tables for compliance.

## Security & Governance

- Strict RBAC protects API, worker, and operator surfaces.
- Provider secrets stay server-only; no tokens are embedded in frontend bundles.
- Current implementation: feature flags are still code-defined with env-backed defaults.
- Target implementation: move runtime flag state into Supabase with workspace-aware kill-switch controls.
- Raw envelope retention is controlled by explicit policies; rejected payloads are stored with capped sizes.
- Audit log records every operator send, assignment, template change, and credential rotation.

## Realtime Principles

- Use Supabase Broadcast for operator UI updates: conversation changes, queue depth, campaign progress, runtime diagnostics.
- Private channels only; avoid Postgres Changes as the main fan-out mechanism due to scale/authorization latencies.
- Suggested topic naming: `tenant:{tenantId}:conversation:{conversationId}`, `tenant:{tenantId}:campaign:{campaignId}`, `tenant:{tenantId}:runtime:queues`.
- Presence is optional and should be limited to rule-based queue membership, not message delivery.

## Deployment Notes

- `apps/web`, `apps/app`, `apps/docs`: Vercel with preview deployments per branch.
- `apps/api`: Vercel — canonical ingress owner for all webhook and provider-facing HTTP surfaces.
- `apps/worker`: Railway (or equivalent) with staged environments, container builds, and restart-on-failure behavior.
- Main branch deployment policy: only after the current required GitHub checks pass; migration validation and automated secret scanning remain hardening work until enabled in the live workflow set.
- Runtime build identity should be exposed via `buildVersion` in `/ready`; semver releases remain tag-driven.
- See `docs/ALPHA_DEPLOYMENT.md` for the current hosted split and known caveats.

## Observability & Operations

- Capture structured JSON logs with request IDs and trace IDs that span inbound webhook -> internal event -> send attempt -> status update.
- Track queue depth, webhook latency, rejection rates, template validation failures, delivery error distributions, per-phone-number throughput, and pair-rate backoff events.
- Provide internal endpoints: `/ready`, `/health`, `/internal/runtime`, `/internal/webhooks`, `/internal/webhooks/:id`, `/internal/webhook-rejections`, `/internal/webhook-rejections/:id`.
- Track hardening follow-ups in the Linear backlog and keep the published adversarial-review summary in `apps/docs/operations/adversarial-review.mdx` aligned.

## Why This Shape

The separation between frontend, API ingress, worker queue, and Supabase ensures we honor WhatsApp’s constraints (webhook-first, async delivery, rate limits) while still giving operators a realtime, auditable console that can grow into a full open-source replacement for Charles.
