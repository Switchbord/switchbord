# Feature Flag Strategy

Date: 2026-03-24

## Recommendation

Use a hybrid Supabase-first feature-flag system:

- keep the typed flag catalog in `packages/feature-flags`
- store runtime flag values in Supabase
- use workspace-scoped overrides as the primary operational model
- allow operator-scoped overrides only for UI preview flags
- keep env overrides only for bootstrap and emergency control
- enforce runtime and kill-switch flags in `app`, `api`, and `worker` through one shared resolver

Do not keep the current mixed posture where:

- docs claim Supabase-backed tenant-aware flags
- the package resolves env-only defaults
- the design system hardcodes flags locally

## Current State

The repo currently has three conflicting flag stories:

1. code-defined flags in `packages/feature-flags`
2. env-backed default-true evaluation in `packages/feature-flags/lib/create-flag.ts`
3. a separate hardcoded UI hook in `packages/design-system/components/ui/feature-flags.ts`

That is acceptable as scaffold behavior. It is not acceptable as rollout control for a webhook-first control plane.

## Why The Inherited next-forge Shape Is Not Enough

The inherited next-forge posture is lightweight and app-facing:

- code-defined flags
- app-context evaluation
- Vercel Toolbar for local/preview overrides

That fits:

- app-shell rollout
- local/preview development
- UI-only experiments

It does not fit:

- per-workspace rollout
- compatibility cutover control
- provider-write kill switches
- worker-enforced safety
- auditability of rollout decisions

## Recommended Taxonomy

### Surface flags

Use for UI/component/page exposure only.

Examples:

- `surface.inbox_drafting`
- `surface.template_composer`
- `surface.contact_drawer`
- `surface.realtime_presence`
- `surface.campaigns_ui`
- `surface.journeys_ui`

### Runtime flags

Use for backend capability enablement.

Examples:

- `runtime.compatibility_api_accepts_writes`
- `runtime.template_sync`
- `runtime.campaign_dispatch`
- `runtime.journey_execution`
- `runtime.realtime_broadcasts`

### Kill switches

Use for emergency stop behavior only.

Examples:

- `kill.provider_writes`
- `kill.campaign_sends`
- `kill.journey_dispatch`
- `kill.compatibility_ingress`

### Migration flags

Use for Charles cutover by workspace.

Examples:

- `migration.workspace_uses_internal_inbox`
- `migration.workspace_uses_internal_templates`
- `migration.workspace_uses_internal_journeys`
- `migration.workspace_uses_internal_compat`

## Ownership Model

### Code owns

- canonical flag keys
- descriptions
- scope class
- risk class
- default metadata
- intended runtime owners

### Supabase owns

- environment defaults
- workspace overrides
- operator overrides for UI-only preview flags
- channel overrides where needed
- audit/change history

## Resolver Rules

Use one shared server-side resolver with this precedence:

1. env emergency override
2. operator override
3. channel override
4. workspace override
5. environment default
6. code default

For kill switches, `true` wins immediately.

## Environment Posture

### Local

- UI scaffold flags may stay on
- provider-mutating runtime flags should default off unless intentionally enabled

### Preview

- most surface flags on
- runtime-write flags mostly off
- toolbar allowed

### Staging

- mirror production defaults closely
- use workspace canaries

### Production

- new runtime flags default off until explicitly promoted
- kill switches always present
- migration flags controlled per workspace

## Immediate Cleanup Required

1. Freeze and classify the current flags.
2. Remove or replace the hardcoded UI hook in `packages/design-system/components/ui/feature-flags.ts`.
3. Add Supabase-backed flag tables and audit tables.
4. Enforce resolved flags in `app`, `api`, and `worker`.
5. Update docs so they describe implemented flag behavior truthfully.
