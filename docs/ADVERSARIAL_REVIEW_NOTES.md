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
