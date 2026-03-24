# Next Implementation Sequence

Date: 2026-03-24

This document captures the next numbered implementation sequence after `v0.0.1`.

It is intentionally sequence-based, not time-boxed.

The purpose is to turn the current roadmap into the next concrete build order, using:

- the current repo state
- the active `0.0.1` workspace boundary
- mini-PRD work for the next two real delivery slices
- adversarial review findings about ordering, ingress ownership, and feature-flag governance

## Sequence

1. Canonical model alignment
2. Single ingress/runtime decision
3. Durable Supabase-backed webhook and compatibility slice
4. Coherent feature-flag and migration control system
5. Inbox read-path hardening and one real template-send path
6. Auth/RBAC and workspace scoping for internal surfaces
7. Broader contact/template sync and provider mirror completion
8. Campaigns and journeys after the control plane is real
9. Hardening, adversarial review, and staged cutover

## 1. Canonical Model Alignment

Before more runtime work lands, the repo needs one canonical mapping between:

- domain types in `packages/domain`
- SQL types and enum values in `supabase/migrations/*`
- API response shapes in `apps/api`
- mock-backed repository shapes in `packages/database`

Why this comes first:

- the adversarial review found enum and status drift between domain and database layers
- every later persistence or inbox slice will be riskier if that drift stays implicit

Required outputs:

- one documented canonical state model
- mapper boundaries for mock and Supabase repositories
- explicit notes on which fields are release-contract fields vs internal-only fields

## 2. Single Ingress / Runtime Decision

Before deepening webhook ownership, choose one canonical runtime for ingress and admin/control-plane behavior.

Current ambiguity:

- `apps/api` is treated as the main HTTP control-plane surface
- `apps/control-plane` still exists as a second runtime with overlapping intent

Required outputs:

- one declared ingress owner
- one declared worker owner
- either a reduced scope for `apps/control-plane` or a removal/deprecation path
- updated docs so ingress ownership is not split across README, PRD, and architecture notes

## 3. Mini-PRD: Durable Supabase-Backed Webhook And Compatibility Slice

### Objective

Move the first active control-plane records from in-memory state to Supabase while preserving the existing webhook, replay, contact-sync, and Charles-compatibility route contracts.

### Current state

- active webhook and compatibility endpoints already exist
- replay endpoints already exist
- `WHATSAPP_PLATFORM_DATA_MODE` already exists
- the Supabase schema baseline already exists
- the current implementation is still mock-backed for webhook/outbox/contact compatibility state

### Scope

- durable persistence for:
  - webhook events/deliveries
  - replay attempts
  - outbox jobs
  - compatibility contact upserts
  - runtime and operations counts derived from durable rows
- keep current route shapes stable for:
  - Meta/WhatsApp webhook ingress
  - Emarsys webhook compatibility
  - Charles-compatible contact mutation
  - Charles-compatible journey trigger
  - replay endpoints

### Out of scope

- full conversation/message/template persistence
- worker-owned provider dispatch completion
- broad operator-surface migration away from mock reads
- auth/RBAC completion

### Data model

Use the existing Supabase baseline for:

- `workspaces`
- `channels`
- `contacts`
- `webhook_events`
- `outbox_jobs`
- `audit_logs`

### API/runtime changes

- `supabase` mode becomes real for webhook, replay, outbox, and contact-compatibility paths
- invalid and accepted deliveries are persisted before the request is considered complete
- replay reads from persisted rows and queues durable replay work
- internal runtime and operations endpoints read real counts in `supabase` mode

### Testing

- route contract tests stay green
- new integration coverage for:
  - accepted webhook persistence
  - invalid signature / invalid payload persistence
  - Emarsys secret validation and durable event creation
  - contact compatibility upserts
  - replay from persisted records

### Rollout

1. land behind `WHATSAPP_PLATFORM_DATA_MODE=supabase`
2. keep `mock` as the default while verifying durable paths
3. validate locally and in staging via replay and forensic endpoints
4. cut the next release only after CI, docs, and rollback notes are aligned

### Risks

- domain-to-schema mapping drift
- idempotency and dedupe edge cases
- workspace/channel resolution requirements
- replay semantics mutating the wrong record

### Acceptance criteria

- accepted and rejected webhook deliveries survive process restart in `supabase` mode
- replay works from persisted records
- compatibility contact writes produce durable rows
- runtime counts reflect durable state in `supabase` mode
- existing response shapes stay stable

## 4. Mini-PRD: Coherent Feature-Flag And Migration Control System

### Objective

Replace the current mixed flag posture with one coherent system that can safely steer cutover, operator rollout, and emergency rollback.

### Current state

- `@repo/feature-flags` defines typed flags in code
- all current flags default to `true`
- env overrides exist
- Vercel Toolbar hooks exist
- the design system also has a separate hardcoded flag hook
- docs already claim a stronger Supabase-backed, tenant-aware operational flag model that is not yet implemented

### Scope

- keep the typed flag catalog in code
- introduce Supabase-backed runtime flag state
- retain env overrides for emergency/global control only
- define one shared resolver for `app`, `api`, and `worker`
- classify flags into:
  - surface flags
  - runtime flags
  - kill switches
  - migration flags

### Out of scope

- experimentation analytics
- PostHog-based product experimentation
- complex per-user targeting

### Architecture

- code owns catalog and metadata
- Supabase owns runtime values and workspace overrides
- `app` resolves flags server-side for UI snapshots
- `api` enforces runtime and migration flags on sensitive routes
- `worker` enforces runtime and kill-switch flags before provider writes

### Runtime ownership

- workspace scope is the primary operational scope
- operator scope is allowed only for UI preview/pilot flags
- channel scope is optional and should stay narrow

### Env contract

- keep `FLAGS_SECRET` for toolbar/local tooling
- keep `FLAG_<KEY>` only as bootstrap/emergency override
- do not treat env as the primary source of truth

### Per-environment defaults

- local: UI flags on, provider-mutating runtime flags off unless intentionally enabled
- preview: most surface flags on, runtime-write flags mostly off
- staging: mirror production as closely as possible
- production: new runtime flags default off unless promoted explicitly

### Testing

- resolver precedence tests
- workspace override tests
- kill-switch precedence tests
- app/api/worker enforcement tests
- admin visibility tests for source-of-truth reporting

### Rollout

1. freeze and classify current flags
2. remove the hardcoded design-system flag path
3. introduce Supabase-backed persistence
4. enforce server-side resolution in `app`, `api`, and `worker`
5. narrow the current blanket default-on posture

### Risks

- dual sources of truth if the design-system hook survives
- false confidence if UI flags and runtime flags are conflated
- rollout ambiguity during migration if tenant/workspace flags are not first-class

### Acceptance criteria

- one shared flag resolver exists
- hardcoded UI-only flag state is removed
- workspace overrides can disable or enable runtime/migration flags
- provider-write paths can be stopped with explicit kill switches
- docs describe the implemented system truthfully

## 5. Mini-PRD: Inbox Read-Path Hardening And One Real Template-Send Path

### Objective

Ship the first operator-facing slice that replaces mock trust with one real thread send lifecycle.

### Current state

- the inbox and thread surfaces already exist
- conversations, templates, and runtime views are readable today
- the active inbox is still partly local-state driven
- thread send is not yet a real provider-backed template-send flow

### Scope

- harden the inbox read path around canonical API-backed contracts
- show stable service-window and template-eligibility state
- support one real thread-scoped template-send path
- queue dispatch through the worker
- reconcile delivery states back into the thread

### Out of scope

- freeform send hardening
- media sends
- interactive sends
- shared replies depth
- assignment write flows
- campaign and journey changes

### UX/API/runtime changes

- conversation list/detail/message history should come from stable read contracts
- the template send action should use the existing thread message endpoint with real validation
- template sends should create:
  - queued outbound message
  - outbox job
  - audit entry
- worker dispatch should store provider identifiers
- webhook statuses should reconcile `queued`, `sent`, `delivered`, and `read`

### Testing

- template eligibility tests
- blocked-contact and unapproved-template rejection tests
- outbox construction tests
- worker dispatch tests
- webhook status reconciliation tests
- UI tests for queued/sent/failed template states

### Rollout

1. keep the initial slice narrow to thread-scoped template sends
2. validate with staging operators first
3. expand only after outbox, audit, and failure visibility are trustworthy

### Risks

- optimistic UI hiding dispatch failure
- template registry drift
- duplicate sends on worker retry
- service-window confusion if explanations are weak

### Acceptance criteria

- inbox reads conversation state from stable contracts
- template sends are not only client-local appends
- one approved provider template can be sent from a thread
- worker dispatch and webhook reconciliation update the same message record
- errors are explicit and operator-safe

## 6. Auth / RBAC And Workspace Scoping

This should happen before broader operator write surfaces and before serious shared-team testing.

Required outputs:

- session enforcement on internal routes
- workspace scoping
- role checks for runtime, replay, and operator actions
- documented distinction between operator and admin actions

## 7. Broader Contact / Template Sync

After the control-plane persistence and one real send path are working, broaden:

- provider template mirror completeness
- contact enrichment and sync health
- contact/property/tag write discipline
- compatibility-path confidence for upstream systems

## 8. Campaigns And Journeys Later

Campaigns and journeys should not lead the sequence.

They should follow:

- canonical model alignment
- durable webhook/outbox ownership
- real template dispatch
- auth/RBAC
- feature-flag migration control

## 9. Hardening And Cutover

After the above:

- adversarial review each major slice
- canary by workspace
- enable migration flags per workspace
- cut over only when replay, rollback, and runtime visibility are trustworthy
