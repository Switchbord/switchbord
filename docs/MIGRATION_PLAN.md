# Migration Plan

This migration plan focuses on staged cutover from Charles to our internal platform while keeping Twenty CRM in sync and preserving operational confidence.

## Guiding Principles

1. **Shadow first.** Run compatibility endpoints and webhook ingestion in parallel with Charles to compare results before switching any upstream callers.
2. **Forward-only state where possible.** We import new contacts, templates, and journeys but do not attempt to backfill historical conversation threads inside the WhatsApp platform; Twenty CRM keeps past records.
3. **Rollback-ready switch.** Every phase includes a documented rollback path that reaps existing Charles tokens or toggles the compatibility layer off.

## Stage 0: Asset Control & Inventory

- Confirm WABA/business phone number ownership and who controls the portfolio.
- Catalog current Charles triggers, campaigns, journeys, templates, and integrations (Twenty CRM, marketing automation, etc.).
- Document migration blockers and scoring for priority (P0, P1, optional).
- Publish the inventory inside `docs/internal-whatsapp-platform-prd.md` and cross-reference the Charles feature matrix.

## Stage 1: Compatibility Layer

- Deploy the inbound webhook receiver (`/api/webhooks/*`) and the Charles-compatible trigger/contact endpoints.
- Validate payload schemas, auth, and response parity.
- Start logging correlation IDs for every compatibility call.
- Introduce feature flags so the old and new entry points can coexist per tenant.

## Stage 2: Core Data Plane & Control Plane

- Implement Supabase schemas for contacts, conversations, messages, templates, journeys, campaigns, and audit logs.
- Stand up the control-plane runtime that owns queueing, rate-limit shaping, dispatch, retries, and status reconciliation.
- Ensure every webhook envelope is persisted before processing.
- Build the outbound scheduler with per-phone-number and per-recipient rate accounting; expose dashboards.

## Stage 3: Operator Surfaces

- Release the inbox, assignment workflow, template picker, and send composer.
- Expose conversation detail, contact drawer, template statuses, and operation diagnostics.
- Enable Supabase Broadcast for realtime updates.
- Integrate command-level telemetry (send attempts, delivery states, template validation failures).

## Stage 4: Campaigns & Journeys

- Launch campaign builder with audience snapshots, scheduling, throttling, and priority lanes.
- Deliver journey runtime with versioned flow definitions, wait nodes, branching, and manual triggers.
- Provide automation dashboards showing runs, failures, and outputs.

## Stage 5: Integrations & Analytics

- Wire Twenty CRM sync jobs (contacts, segments, conversations) and any additional connectors.
- Publish analytics dashboards (campaign revenue, delivery trends, quality rating).
- Add API docs (`docs/INTERNAL_API_SPEC.md`) and open-source release notes.

## Stage 6: Cutover & Release

- Perform limited tenant cutovers with monitoring and rollback toggles.
- Run adversarial review (updated in `docs/ADVERSARIAL_REVIEW_NOTES.md`) after each major phase.
- Once stability is proven, flip production traffic to the new platform and decommission Charles integration points.
