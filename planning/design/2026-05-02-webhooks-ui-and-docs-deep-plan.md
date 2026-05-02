# Webhooks UI and Docs Deep Plan

> For Hermes: Use subagent-driven-development skill to implement this plan task-by-task.

Goal: turn the BORD-535 inbound webhook foundation into a tenant-ready Webhooks & API product surface with guided mapping, safe live enablement, and complete public docs.

Architecture: keep the transactional template send service as the execution engine. The webhook configurator should only collect tenant intent, verify samples, and compile a safe mapping into that engine. Public docs should mirror the actual API schemas and explain safe rollout from dry-run to live.

Tech Stack: Next.js App Router, React, Switchbord design-system, Supabase, HMAC SHA-256, Mintlify docs, Vitest.

---

## Current foundation shipped

Merged PRs:
- #969 `POST /api/v1/template-sends` + transactional template-send adapter.
- #972 receipt-link and document-receipt UTILITY starter templates.
- #974 inbound webhook config/run tables, HMAC ingress, Settings > Integrations > Webhooks & API foundation.

Key paths:
- `apps/api/app/api/v1/template-sends/route.ts`
- `apps/api/app/api/v1/inbound-webhooks/[slug]/route.ts`
- `apps/app/components/inbound-webhook-configurator.tsx`
- `apps/app/app/settings/integrations/webhooks/page.tsx`
- `packages/database/src/adapters/transactional-template-sends.ts`
- `packages/database/src/adapters/inbound-webhooks.ts`
- `supabase/migrations/20260502000000_inbound_webhooks.sql`
- `apps/docs/api-reference/inbound-webhooks.mdx`
- `planning/design/2026-05-02-transactional-receipt-template-options.md`

## Product gaps to close

1. Webhook auth contract still requires transmitting `X-Switchbord-Webhook-Secret` with every request. This was accepted for foundation after removing query-string secret support, but it should be replaced with a timestamped HMAC-only contract.
2. Mapping UI is raw JSON. Tenants need a guided builder that knows approved utility template variables.
3. There is no payload test runner UX that resolves mapping and shows the resulting request before live mode.
4. Docs need complete end-to-end examples for transactional template API and inbound webhooks.
5. Observability is basic: configs/runs exist, but we need clearer metrics, retention, kill switches, and failure triage.
6. Outbound webhook subscriptions are not built yet.

---

## Task 1: Harden inbound webhook auth contract

Objective: remove the need to send raw webhook secrets on every request.

Files:
- Modify: `packages/database/src/adapters/inbound-webhooks.ts`
- Modify: `apps/api/app/api/v1/inbound-webhooks/[slug]/route.ts`
- Modify: `apps/api/__tests__/inbound-webhook-route.test.ts`
- Modify: `packages/database/src/adapters/inbound-webhooks.test.ts`
- Modify: `apps/docs/api-reference/inbound-webhooks.mdx`

Steps:
1. Add signature parser for `X-Switchbord-Signature: t=<unix>,v1=<hex>` while keeping a short backward-compatible parser if needed.
2. Sign payload as `hmac(secret, `${timestamp}.${rawBody}`)`.
3. Enforce timestamp tolerance, e.g. 5 minutes.
4. Remove `X-Switchbord-Webhook-Secret` from public docs and route requirement.
5. Keep timing-safe compare.
6. Add tests for valid signature, bad signature, stale timestamp, malformed timestamp, missing signature, and replay window.

Acceptance criteria:
- No raw webhook secret is sent after creation.
- Existing configs can verify HMAC from stored secret hash only if lookup strategy supports it; if not, introduce a non-secret key id/prefix in URL/header to select config safely.
- Docs and UI examples show the final signature contract.

## Task 2: Build template-aware mapping wizard

Objective: replace raw JSON mapping with guided mapping to transactional template send fields.

Files:
- Modify: `apps/app/components/inbound-webhook-configurator.tsx`
- Possibly create: `apps/app/components/inbound-webhooks/mapping-builder.tsx`
- Possibly create: `apps/app/components/inbound-webhooks/payload-sample-editor.tsx`
- Modify: `apps/app/app/api/settings/inbound-webhooks/route.ts`
- Tests if component test harness exists for settings components.

UI structure:
1. Select approved UTILITY template.
2. Show resolved template variables from `templates.components`:
   - body variables `{{1}}`, `{{2}}`
   - URL button variables, separate namespace
   - header DOCUMENT parameter if format DOCUMENT
3. For each field, choose source:
   - payload path
   - literal value
   - generated/idempotency header
4. Paste sample payload.
5. Preview compiled transactional request.
6. Test dry run.
7. Only then enable live mode.

Acceptance criteria:
- A tenant can configure `payment_receipt_link` and `payment_receipt_document` without manually writing JSON mapping.
- The UI prevents live enablement if required template variables are unmapped.
- The preview redacts phone and variable values where appropriate.
- Uses `Field`, `Card`, `Button`, `Textarea`, no emoji, restrained design-system patterns.

## Task 3: Add test-run endpoint and run preview semantics

Objective: make dry-run testing explicit and safe.

Files:
- Create/modify: `apps/app/app/api/settings/inbound-webhooks/[configId]/test/route.ts`
- Modify: `packages/database/src/adapters/inbound-webhooks.ts`
- Tests: adapter and route tests.

Behavior:
- Authenticated admin/developer config only.
- Accept sample payload and optional sample headers.
- Do not require public HMAC for settings test endpoint because operator is authenticated.
- Compile mapping, validate required recipient/template/variables, return preview and validation errors.
- Optionally write a run row with `status='dry_run'` and `source='settings_test'` metadata, but do not send.

Acceptance criteria:
- Test runner returns exact reason for missing mapping values.
- Test runner never queues a live send.
- Run logs distinguish external webhook dry-runs from operator test-runs.

## Task 4: Complete transactional template API docs

Objective: document `POST /api/v1/template-sends` completely.

Files:
- Create: `apps/docs/api-reference/transactional-template-sends.mdx`
- Modify: `apps/docs/docs.json` and/or `apps/docs/mint.json`
- Possibly update OpenAPI docs if present.

Docs must include:
- Auth: Bearer API key with `data_write` scope.
- Endpoint shape.
- Request schemas for Option A and Option B.
- Response schema.
- Error codes:
  - invalid_request
  - invalid_or_insufficient_key
  - template_not_found
  - template_not_approved
  - template_category_not_allowed
  - missing_button_url_variable
  - invalid_media_link
  - contact_identity_conflict
  - send_eligibility_failed
- Idempotency behavior.
- Utility-only default and quality-score rationale.

Verification:
- `pnpm --filter docs docs:hygiene`

## Task 5: Complete inbound webhook docs

Objective: expand inbound webhook docs from API reference into an implementation guide.

Files:
- Modify: `apps/docs/api-reference/inbound-webhooks.mdx`
- Create: `apps/docs/operations/inbound-webhook-rollout.mdx` or `apps/docs/guides/transactional-webhooks.mdx`
- Modify navigation config.

Docs must cover:
- Creating a webhook in Settings.
- Dry-run default.
- Signature generation.
- Payload mapping examples.
- Receipt-link and PDF receipt examples.
- How to test in Settings.
- How to move dry-run to live safely.
- Troubleshooting invalid signature, mapping failures, idempotency, and blocked template category.
- Privacy posture: sanitized logs, no raw payload storage by default.

## Task 6: Add observability and kill switches

Objective: make tenant webhook execution operable.

Files:
- DB migration for metrics/retention if needed.
- `packages/database/src/adapters/inbound-webhooks.ts`
- Settings UI panel for run aggregates.
- Operations docs.

Metrics:
- received
- invalid_signature
- mapping_failed
- dry_run
- queued
- send_failed
- skipped_duplicate

Kill switches:
- workspace-level disable all inbound webhook execution.
- config-level disable (exists already as `is_enabled`).
- live-send toggle (exists as `dry_run`, but needs stronger UI and audit).

Acceptance criteria:
- Operator can disable all inbound webhook live execution quickly.
- UI shows recent failure classes without raw PII.
- Retention policy documented and implemented.

## Task 7: Outbound webhook subscriptions

Objective: implement outbound webhook deliveries from Switchbord to tenant systems.

Scope:
- Tables: outbound webhook subscriptions, delivery attempts.
- Events: message.received, message.status.updated, message.failed, contact.opted_out, template_send.queued, template_send.failed, handoff requested.
- HMAC signing, retries, replay.
- Settings UI and docs.

This is likely a separate PR/epic slice and should not block hardening the inbound webhook flow.

---

## Verification checklist for future PRs

- `pnpm --filter @repo/database typecheck`
- `pnpm --filter api typecheck`
- `pnpm --filter app typecheck`
- `pnpm --filter docs docs:hygiene` for docs changes
- Targeted Vitest:
  - inbound webhook adapter tests
  - inbound webhook route tests
  - transactional template send tests
- `pnpm lint`
- Adversarial reviewer pass focused on tenant scoping, HMAC, idempotency, and PII logging.
