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

## Command Palette (⌘K)

The operator console exposes a global command palette triggered by `⌘K` (macOS) / `Ctrl+K` (Windows). It provides instant access to any surface in the app without mouse navigation.

- **Invocation:** Keyboard shortcut or a dedicated palette button in the top bar.
- **Search scope:** Conversations, contacts, templates, campaigns, journeys, settings pages, and documented actions (e.g. "Create campaign", "Sync templates").
- **Implementation:** Fuzzy-matched command registry in `apps/app` with composable action definitions. Results are ranked by recency, frequency, and contextual relevance (current page scope).
- **Extensibility:** New commands are registered via a `registerCommand()` helper; actions can link to routes, trigger API calls, or open modals.

## Consent Ledger

The consent ledger is the immutable, append-only record of every consent state transition for every contact. It supersedes a simple `consent_status` column on `contacts` with a full audit trail.

- **Table:** `consent_events` — every row represents a single consent transition (opt-in, opt-out, re-consent, erasure).
- **Denormalization:** An `AFTER INSERT` trigger on `consent_events` writes the latest state into `contacts.consent_state` for fast query access, while the full history remains in the ledger.
- **STOP/START keyword detection:** Inbound messages are scanned in `packages/whatsapp` for opt-out (`STOP`, `FERMA`, `PARAR`, `DETENER`) and opt-in (`START`, `INIZIO`, `INICIAR`, `EMPEZAR`) keywords in English, Italian, Portuguese, and Spanish.
- **Campaign dispatch gate:** Before sending, the campaign dispatcher checks `contacts.consent_state`. Contacts with `opted_out` status are skipped and logged with `error_code='skipped_opt_out'`.
- **API endpoints:** `GET /api/v1/contacts/:id/consent` returns the full consent history; `POST /api/v1/contacts/:id/consent` records a new consent event.

## Graphical Journey Editor

Operators build and edit WhatsApp journey flows visually using a React Flow–based editor.

- **Route:** `/journeys/[id]` — full-screen canvas editor per journey.
- **Node types (9):** Entry, Message, Template, Wait/Delay, Condition/Branch, Action (webhook/API call), Split Test, Goal, Exit. Each node has its own configuration panel.
- **Rendering:** React Flow canvas with custom node components and edge validators. Drag-and-drop from a node palette; connection rules enforce valid flow topology (e.g. no cycles, single entry node).
- **Persistence:** Journey definitions are stored as versioned JSONB in the `journeys` table. Each edit creates a new draft version; publishing a version makes it active for the worker.
- **Worker execution:** `apps/worker` resolves the active journey version, executes nodes sequentially, and emits `journey_step` outbox jobs with wait/delay semantics.

## Visual Template Builder

A 3-pane template composition interface for creating and submitting WhatsApp message templates to Meta.

- **Route:** `/templates/new`
- **Layout:** Left pane — component palette (header types, body text, button types, media); centre pane — live phone-frame preview; right pane — parameter editor and submission controls.
- **Submit-to-Meta flow:** Composed template is validated against the WhatsApp template schema, then submitted to the Meta Business API for approval. Status polling or webhook callback updates the local `templates` table row.
- **Revisions:** Each submission creates a revision record; historical versions are retained for audit.

## Auto-Trigger Agent (BORD-192)

The auto-trigger agent executes an AI agent automatically on inbound WhatsApp messages, enabling conversational AI without manual operator intervention.

- **Trigger:** When an inbound message is processed, the worker checks if the conversation's assigned agent has `auto_trigger = true`. If so, a `agent.run` outbox job is enqueued.
- **Execution:** The worker loads the agent config from `ai_agents`, instantiates the configured LLM provider, and runs `streamText` with the conversation history as context. The agent's response is persisted as a draft message.
- **Human-in-the-loop:** Draft messages are not sent automatically. They appear in the operator inbox with a draft banner; operators can accept or reject via the draft accept/reject API before the message is dispatched.
- **Fallback:** If the agent fails or times out, the conversation is flagged for manual operator review.

## Asset Storage (BORD-187)

S3-compatible object storage for media assets used in templates, campaigns, and conversations.

- **Table:** `asset_files` — records every uploaded asset with `workspace_id`, `storage_key`, `mime_type`, `size_bytes`, and metadata.
- **Backend:** MinIO or any S3-compatible service. Configured via `STORAGE_ENDPOINT`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_REGION`, and `STORAGE_PUBLIC_URL` environment variables.
- **Upload flow:** Operator or API uploads binary → `apps/api` validates MIME and size → streams to S3 → inserts `asset_files` row → returns public URL.
- **Integration:** Template builder and journey editor reference assets by `asset_files.id`. Inbound media from WhatsApp is also persisted here after download from Meta CDN.

## Account Alerts (BORD-189)

Meta `account_alerts` webhook events surface quality issues, policy enforcement actions, and phone number status changes directly from Meta.

- **Webhook subscription:** `account_alerts` field on the Meta webhook configuration.
- **Handler:** End-to-end handler in `packages/whatsapp` normalizes the alert payload, persists it, and surfaces it in the operator UI.
- **DB schema:** Migration `20260416170000_account_alerts.sql` adds the `account_alerts` table with `workspace_id`, `alert_type`, `severity`, `phone_number_id`, `raw_payload`, and `resolved_at`.
- **Operations panel:** Alert feed at `/operations` shows active account alerts with severity badges and resolution actions.

## Audit Logs (BORD-158)

Workspace-scoped audit trail for all operator and system actions.

- **Table:** `audit_logs` — each row captures `workspace_id`, `actor_id`, `action`, `entity_type`, `entity_id`, `old_value` (JSONB), `new_value` (JSONB), and `created_at`.
- **Scope:** All mutable operations are logged: sends, assignments, template changes, credential rotations, consent state changes, journey edits, campaign launches, and API key generation.
- **Retention:** Audit logs are retained for 5 years per the data retention schedule (see `docs/GDPR_CONSENT_GUIDE.md` §4).
- **Query:** Admins can filter audit logs by actor, action type, entity, and date range from the operator settings panel.

## GDPR Data Retention (BORD-165/167)

Configurable per-workspace data retention enforcement.

- **Configuration:** `data_retention_days` column on workspace settings. Defaults to 1095 days (3 years) for message content and 3650 days (10 years) for consent records.
- **Worker job:** `retention_sweep` outbox job (priority 100) runs nightly. It identifies records past their retention window, nullifies PII and body fields (soft anonymization), marks `anonymized_at`, and logs the sweep in `audit_logs`.
- **Compliance:** Retention rules align with the schedule in `docs/GDPR_CONSENT_GUIDE.md` §4. Consent records are never auto-deleted — only anonymized after 10 years.

## API Key Generation (BORD-178)

Programmatic API access via workspace-scoped API keys.

- **Prefix:** All generated keys use the `swb_` prefix for easy identification (e.g. `swb_live_abc123...`).
- **Table:** `api_keys` — stores `workspace_id`, `key_prefix` (first 8 chars for display), `key_hash` (SHA-256 of full key), `name`, `scopes` (JSONB), `last_used_at`, `expires_at`, and `revoked_at`.
- **Creation:** Operators generate keys from Settings → API Keys. The full key is shown once; only the hash is stored.
- **Authentication:** Inbound requests with `Authorization: Bearer swb_...` are validated by looking up the key hash and checking scopes and expiration.
- **Rotation:** Keys can be revoked and re-issued; revocation is logged in `audit_logs`.

## Scalar API Spec (BORD-177)

Self-documenting API specification served at a canonical URL.

- **Route:** `/spec` — serves the Scalar-generated API documentation UI.
- **Source:** OpenAPI 3.1 schema assembled from route annotations and shared type definitions in the monorepo.
- **Use case:** Developers and integrators can explore endpoints, request/response schemas, and authentication requirements without leaving the platform.

## Design Tokens, Motion & Skeleton Primitives

Shared design system foundations ensuring visual consistency across `apps/app` and `apps/web`.

- **Design tokens:** Centralised colour, spacing, typography, and border-radius tokens in `packages/ui/tokens/`. Consumed by Tailwind config and CSS custom properties. Tokens are versioned; breaking changes require a major bump.
- **Motion primitives:** Shared spring and duration constants for enter/exit animations (`motion.ts`). Standardised easing curves for modals, panels, and page transitions.
- **Skeleton primitives:** Content-placeholder components (`<SkeletonBlock />`, `<SkeletonText />`, `<SkeletonCircle />`) with shimmer animation. Used uniformly in loading states across all list views and detail panels.
- **Brand updates:** Transparent SVG wordmark for dark backgrounds; black-background favicon (`favicon.ico`) for browser tabs.

## Why This Shape

The separation between frontend, API ingress, worker queue, and Supabase ensures we honor WhatsApp's constraints (webhook-first, async delivery, rate limits) while still giving operators a realtime, auditable console that can grow into a full open-source replacement for Charles.
