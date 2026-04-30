# Outbox latency scale notes — 2026-04-30

Linear:
- Immediate hardening epic: BORD-474
- Poll/entrypoint hotfix: BORD-475
- Production-scale architecture epic: BORD-483

## Incident summary

Operator outbound messages appeared stuck for ~7 minutes. Investigation showed Meta dispatch itself was healthy: once `message.dispatch` jobs were claimed, they completed in about one second and the messages moved to delivered/read. The delay was queue wait time before claim.

Measured over the incident window:
- `message.dispatch`: avg queue delay ~181s, p95 ~407s, max ~593s.
- `process_webhook_event`: avg queue delay ~8s, p95 ~32s.

## Immediate patch

BORD-475 ships a tactical patch:
- Start the worker through `apps/worker/src/index.ts`, not `src/worker.ts`, so the realtime outbox listener and scheduler startup code are actually active.
- Force Railway start command to set `WORKER_POLL_INTERVAL_MS=1000` as a process-level override. This neutralizes the existing Railway `WORKER_POLL_INTERVAL_MS=5000` variable until the variable is cleaned up.
- Build from `src/index.ts` and bump the worker build marker so Railway redeploys a visibly identifiable worker.
- Remove the direct `import.meta.main` auto-start from `worker.ts`; `index.ts` is now the only production entrypoint, avoiding double-starts when the bundled `dist/index.js` imports worker internals.
- Add a config test so future changes cannot silently route production back through `src/worker.ts`.

This is a patch, not the scalable design.

## Root causes to address at scale

1. Single-lane queue

`outbox_jobs` mixes latency classes: operator sends, webhook statuses, replays, journeys, campaigns, imports, agents, templates, integrations. A single global priority queue makes it easy for low-value status churn to delay human sends.

2. Strict global priority starvation

`claim_next_outbox_job` orders by `priority asc, scheduled_at asc`.
- webhook processing: priority 10
- template/campaign dispatch: priority 40
- freeform operator dispatch: priority 80

Lower numbers win, so webhook jobs outrank human freeform sends.

3. Worker cycle throughput

The worker claims one job per cycle and sleeps after every job. Even at 1s, this can become a bottleneck with thousands of messages or dozens of users/tenants. The worker needs a drain loop and bounded concurrency.

4. Realtime wakeups need scheduler semantics

Realtime should wake a controlled scheduler. It should not spawn unbounded processing work per insert. The scheduler should coalesce wakeups and enforce lane/concurrency limits.

5. Tenant fairness

As multi-tenant volume grows, a noisy tenant can starve other tenants if capacity is global. Lane claims should eventually include tenant fairness or per-workspace quotas.

## Target architecture

- Dispatch lane: `message.dispatch`, reserved capacity, low-latency SLO.
- Webhook lane: inbound/status/replay processing, separate concurrency.
- Bulk/automation lane: imports, campaigns, journeys, agent jobs, template sync.
- DB claim function supports lane/job_type filters and possibly batch claims.
- Worker drain loop processes until empty, sleeps only when no work is available.
- `WORKER_CONCURRENCY` and lane-specific concurrency knobs.
- Realtime insert events coalesce scheduler wakeups.
- Metrics/alerts by lane/job_type/workspace.

## Production SLO proposal

Small deployment:
- `message.dispatch` p95 queue delay < 5s.
- oldest pending `message.dispatch` < 30s.

Burst tolerance:
- During 100 webhook status jobs, a newly queued operator freeform message should still claim within 15–30s.

Scale target:
- Thousands of messages/hour, dozens of users, multiple tenants without cross-tenant starvation.

## Implementation map

BORD-475: immediate entrypoint/poll patch.
BORD-476: drain loop + bounded concurrency.
BORD-477: queue lanes / filtered worker pools.
BORD-478: realtime wakeup hardening.
BORD-479: telemetry and alerts.
BORD-480: DB claim/indexing/stuck-job recovery.
BORD-481: webhook volume/cost/priority review.
BORD-482: honest inbox queued/degraded UI.
BORD-483: umbrella for production-scale concurrency, realtime, autoscaling, and tenant fairness.
