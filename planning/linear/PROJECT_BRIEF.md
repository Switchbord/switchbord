# GB WhatsApp Platform

## Project summary

Build and ship an internal-first, open-source-ready WhatsApp control plane that replaces Charles for inbox operations, webhook durability, compatibility endpoints, contact state, template-aware sending, and workflow-driven messaging.

## Why this project exists

The external dependency failed the reliability and ownership bar.

We need direct control over:

- webhook ingestion and replay
- provider dispatch and status reconciliation
- operator inbox workflows
- contact and segmentation state
- automation and journey execution
- migration and compatibility with the existing Twenty CRM integration

## Product scope

### In scope

- Meta WhatsApp integration
- durable webhook and outbox runtime
- Charles-compatible contact and trigger surfaces
- operator inbox
- templates and one real send path
- contact attributes, tags, and segments
- journeys and builder evolution
- operational visibility and hardening

### Out of scope for now

- multi-channel parity beyond WhatsApp-first needs
- CRM-scale custom object platform
- general-purpose AI agent platform
- broad no-code automation unrelated to messaging

## Success criteria

1. The platform can ingest, persist, replay, and inspect real webhooks.
2. Twenty CRM compatibility endpoints can point at this service.
3. Operators can read real conversations and execute one real template send path.
4. The platform supports controlled user customization for contact attributes, tags, segments, and views.
5. A typed journey model exists before broader builder work ships.
6. The repo is releaseable and contributor-ready.

## Strategic streams

1. Control plane and durable runtime
2. Inbox and operator workflows
3. Compatibility and migration
4. Customization and audience model
5. Journeys, builder, and automation
6. Operations, security, and OSS readiness

## Major risks

- schema drift between domain, database, and API surfaces
- provider/runtime fragility before durable storage is finished
- compatibility regressions during cutover
- overbuilding the builder before the runtime is real
- planning sprawl causing execution ambiguity

## Source docs

- `docs/internal-whatsapp-platform-prd.md`
- `docs/NEXT_IMPLEMENTATION_SEQUENCE.md`
- `docs/MIGRATION_PLAN.md`
- `docs/ADVERSARIAL_REVIEW_NOTES.md`
- `docs/USER_CUSTOMIZATION_AND_WORKFLOW_BUILDER_REVIEW.md`
