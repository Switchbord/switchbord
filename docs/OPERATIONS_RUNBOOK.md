# Operations Runbook

This runbook gathers the operational guidance needed to keep the WhatsApp platform healthy and compliant.

## Deployment & CI
- Run the `CI` workflow on every PR, covering lint, docs lint, typecheck, tests, and builds.
- Treat container builds, migration validation, secret scanning, and dependency review as hardening backlog until they are added to the default workflow.
- Release via tags (`v*.*.*`) only after the current repo contract is green.
- Current implementation uses code-defined flags with env-backed defaults.
- Planned implementation should move rollout and migration flags into Supabase with workspace-aware overrides.
- Keep `docs/CICD.md` synchronized with actual branch protection, GitHub environment, and Railway/Vercel settings.

## Incident Response

### Webhook outage
1. Check `/internal/runtime` for queue depth and webhook rejection counts.
2. Confirm Meta is receiving 200 responses; inspect logs for signature failures or verification errors.
3. Use `/internal/webhooks/{id}/replay` or `/internal/webhook-events/{id}/replay` after fixing root cause.
4. If backlog persists, throttle incoming compatibility calls and rely temporarily on cache-based responses.

### Rate-limit breach
1. Identify the offending phone number via `outbound_message_intents`.
2. Pause campaigns or automation targeting that number.
3. Increase wait durations or backoff intervals in `apps/worker` configuration.
4. Notify Meta support only if quality rating declines or `130429` errors persist.

### Campaign or journey fail
1. Use `/internal/runtime` to view worker retries and dead-letter tables.
2. Inspect `journey_runs` and `campaign_executions` to identify branch failures.
3. Replay the original inbound event via `/internal/webhooks/{id}/replay`.
4. Document root cause in `docs/ADVERSARIAL_REVIEW_NOTES.md` if the failure involves replay, rate limiting, or misconfigured templates.

## Monitoring Checklist

- webhook latency (median <250 ms, <1% >1s)
- queue depth and worker heartbeats
- template validation failure rate
- per-phone-number throughput consumption
- pair-rate backoff events
- delivery error distribution
- backlog of unmatched status webhooks
- feature-flag drift across tenants
- Supabase row-level security logs for suspicious access

## Routine Tasks

- Rotate provider credentials and tokens; note rotation event in audit log.
- Run adversarial review, logging findings in `docs/ADVERSARIAL_REVIEW_NOTES.md`.
- Update `docs/CICD.md` and `docs/INTERNAL_API_SPEC.md` when new endpoints or flows are added.
- Perform quarterly data retention sweeps for raw webhook bodies and rejection archives.

## Escalation Paths

- Contact ops lead for `apps/api` and `apps/worker` Railway incidents.
- Escalate to legal/compliance for opt-out, suppression, or retention policy questions.
- Notify CRM team before altering customer opt-in state or migrating segmented audiences.
