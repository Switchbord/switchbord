# Adversarial Review Notes

Date: 2026-03-22

This document tracks correctness, security, compliance, and operational risks discovered during the build.

## Open risks

### 1. Provider webhook durability

Need to verify:

- raw retention
- duplicate suppression
- replay tooling
- fast ACK behavior under load

### 2. Send eligibility

Need to verify:

- opt-out enforcement
- template gating
- operator explanation surfaces
- pair-rate-limit handling

### 3. Tenant isolation

Need to verify:

- RLS boundaries
- private realtime topic access
- admin-only surfaces

### 4. Queue safety

Need to verify:

- no duplicate sends on retry
- worker lease correctness
- dead-letter inspection

### 5. Template drift

Need to verify:

- local mirror freshness
- schema validation at send time
- error visibility for invalid templates

## 2026-03-24 steering update

### 6. Roadmap order drift

Need to correct:

- compatibility should move earlier in the practical sequence
- campaigns and journeys should not outrun the control-plane reality

### 7. Ingress ownership drift

Need to decide:

- whether `apps/api` or `apps/control-plane` is the canonical ingress/admin runtime
- whether the non-canonical runtime is reduced or removed

### 8. Domain-to-schema alignment

Need to verify:

- enum/status alignment between `packages/domain` and Supabase migrations
- explicit mapping boundaries for mock and durable repositories

### 9. Flag governance mismatch

Need to correct:

- docs currently assume Supabase-backed tenant-aware flags
- implementation is still env-backed and UI-hardcoded in places
- provider/runtime kill-switch rules are not yet enforced centrally

### 10. Internal auth and scope enforcement

Need to verify:

- workspace scoping on internal API routes
- operator/admin role separation
- replay/runtime/admin surfaces are not exposed before RBAC is real
