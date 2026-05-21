# Context Handoff — Switchbord outbound / outbox doctor

Generated: 2026-05-21T18:17:36Z

## Active task and intent

User asked to prepare a handoff note before context compression. The current workstream is Switchbord/GBCA outbound reliability and diagnostics after Railway instability.

Primary user concern:

- Switchbord worker should be checked;
- Switchbord connector should be connected;
- conversations appeared not to be going outbound;
- Railway had been down/messy but user restored `/root` Railway login;
- next session should resume from deploying/using the outbox doctor and then drilling into any remaining specific conversation failures.

## Current repo state

### Switchbord UI / worker worktree

Path: `/root/sb-gb-agent-ui`
Branch: `feat/gb-agent-draft-ui`

```text
## feat/gb-agent-draft-ui...origin/feat/gb-agent-draft-ui
d928b701 (HEAD -> feat/gb-agent-draft-ui, origin/feat/gb-agent-draft-ui) feat: add outbox doctor diagnostic
f60c39cb merge main into gb-agent inbox trigger and bump to v0.16.26
9c78f9f0 (tag: v0.16.25) chore(release): bump to v0.16.25 (#1314)
0fa1386b fix(realtime): thicken outbound MESSAGE_RECEIVED broadcast payload (#1313)
d80df432 feat(worker): bounded in-process dispatch concurrency (#1312)
```

Working tree was clean at handoff after commit/push `d928b701`.

### GB customer-agent

Path: `/root/gb/gb-customer-agent`
Branch: `main`

```text
## main...origin/main
da3b2ca (HEAD -> main, origin/main) docs: add context compression handoff
51961a5 feat: allow sandbox raw Langfuse capture
4e78c5d feat: add Langfuse chat observability scaffold
72a7ac1 fix: answer Soverato local info deterministically
0fde5d8 feat: default playground to Gemini 3.5 Flash
```

GBCA is not the immediate repo for the next slice unless debugging Riva del Sol/agent behavior after Switchbord diagnostics. Relevant GBCA state:

- Default model is `google/gemini-3.5-flash`.
- Langfuse scaffold exists.
- Sandbox raw capture mode exists via `LANGFUSE_CAPTURE_MODE=sandbox_raw` or `LANGFUSE_REDACTION=off`, while still credential-scrubbing.
- Soverato deterministic local-info path shipped.
- Club Sporting references removed from active scaffolding; Calabria GB Club anchor is Villaggio Porto Rhoca serviceId 63 / HGSQUIVILL.

## Railway current state

Railway auth was restored for `HOME=/root`.

Confirmed:

```text
HOME=/root railway whoami -> Logged in as max@lenarciak.net
HOME=/root/.hermes/profiles/sbops/home -> unauthorized
HOME=/root/.hermes/profiles/gbagent/home -> unauthorized
```

Important: use `HOME=/root` for Railway commands.

The `/root/sb-gb-agent-ui` directory itself was linked to the wrong Railway project earlier:

```text
Project: GB Call Intelligence
Environment: production
Service: Postgres
```

This is not the Switchbord Worker project. Use a temp linked directory for Switchbord Worker:

```bash
mkdir -p /tmp/railway-switchbord-worker
cd /tmp/railway-switchbord-worker
HOME=/root railway link -p "Switchbord Worker" -e production
```

Current linked temp dir `/tmp/railway-switchbord-worker`:

```text
Project: Switchbord Worker
Environment: production
Service: None
```

Service status checked at handoff:

```text
Services in production:
Bucket               | 977817c8-8826-4470-95e4-03016e68f9ee | SUCCESS
Console              | 277b197e-90b0-43de-b79a-cbd8e4260d6c | SUCCESS
worker               | 0fbd35f4-f87d-4f46-9cf6-ab947edd6140 | SUCCESS
```

Earlier check showed worker deployment `c7e2edc5-f6ac-4b21-861e-0c8be369c07d` SUCCESS; at handoff latest worker deployment appears `0fbd35f4-f87d-4f46-9cf6-ab947edd6140` SUCCESS. Re-check status before using logs.

## What was implemented in this slice

Added a protected, redacted outbox diagnostic endpoint to Switchbord app.

Commit:

```text
d928b701 feat: add outbox doctor diagnostic
```

Pushed to:

```text
origin/feat/gb-agent-draft-ui
```

Files added/modified:

```text
apps/app/app/api/ops/outbox-doctor/route.ts
apps/app/app/api/ops/outbox-doctor/route.test.ts
packages/database/src/adapters/outbox-doctor.ts
packages/database/src/adapters/outbox-doctor.test.ts
packages/database/src/index.ts
packages/database/src/supabase-adapter.ts
```

Endpoint:

```text
GET /api/ops/outbox-doctor?sinceHours=24
```

Access/safety:

- protected by `requireOperationsAccess()`;
- returns 401 unauthenticated, 403 forbidden;
- `Cache-Control: no-store`;
- workspace-scoped queries only;
- no raw message bodies;
- no raw draft contents;
- no provider payloads;
- sanitizes phone/email/bearer/token-like text from returned errors;
- output includes `safety: { redacted: true, rawPayloadsIncluded: false, workspaceScoped: true }`.

Diagnostic output sections:

- `outbox.byTypeStatus`: counts by `job_type` + status;
- `outbox.recentProblemJobs`: recent pending/running/failed/rate_limited outbox jobs with sanitized `lastError`;
- `messages.byStatus`: outbound messages by status;
- `messages.byStatusMode`: outbound messages by status + send mode;
- `messages.errorCodes`: sanitized outbound message error_code counts;
- `providerEvents.byType`: message event counts, e.g. `provider.dispatch_requested`, `provider.dispatch_accepted`, `provider.dispatch_failed`;
- `drafts.gbAgentByStatus`: GB agent `message_drafts` by status;
- `diagnosis`: machine-readable hints such as:
  - `message_dispatch_failed`
  - `message_dispatch_backlog`
  - `message_dispatch_running`
  - `connector_draft_run_failed`
  - `gb_agent_drafts_pending`
  - `provider_dispatch_failures`
  - `healthy_no_obvious_outbound_blocker`

Purpose:

- make “are conversations going outbound?” diagnosis quick and safe;
- distinguish connector draft success from operator accept, outbox enqueue, worker dispatch, and provider acceptance;
- avoid ad hoc log spelunking and PII exposure.

## Validation completed

TDD flow was followed:

1. Added tests first:
   - `packages/database/src/adapters/outbox-doctor.test.ts`
   - `apps/app/app/api/ops/outbox-doctor/route.test.ts`
2. Ran tests and saw expected RED failures:
   - missing `./outbox-doctor` module;
   - missing `./route` module.
3. Implemented adapter and route.
4. Re-ran validation.

Validation commands/results:

```bash
pnpm --filter @repo/database typecheck
# passed

pnpm --filter app typecheck
# passed

pnpm --filter @repo/database test -- outbox-doctor.test.ts
# package suite ran, 52 files passed, 426 tests passed / 2 skipped

pnpm --filter app test -- app/api/ops/outbox-doctor/route.test.ts
# app suite ran, 123 files passed / 1 skipped, 739 tests passed / 1 skipped

pnpm exec biome check apps/app/app/api/ops/outbox-doctor/route.ts apps/app/app/api/ops/outbox-doctor/route.test.ts packages/database/src/adapters/outbox-doctor.ts packages/database/src/adapters/outbox-doctor.test.ts packages/database/src/supabase-adapter.ts packages/database/src/index.ts
# passed on touched files

pnpm --filter worker test -- worker.test.ts connector-draft-run-runtime.test.ts response-ai-runtime.test.ts
# 9 files passed, 51 tests passed

pnpm typecheck
# full monorepo typecheck passed: 23 successful tasks
```

`pnpm lint` exits 0 but reports pre-existing warnings outside touched files, notably:

- `apps/app/lib/browser-message-notifications.test.ts` non-null assertions;
- `packages/database/src/adapters/ctwa-attribution-enrichment.test.ts` `any` / unused suppressions;
- `packages/database/src/adapters/website-widget-public.ts` `any` casts.

Touched files pass targeted Biome check.

Independent reviewer subagent timed out after 600s. Manual review completed before commit:

- route has operations access gate;
- all DB queries are `workspace_id` scoped;
- selected fields exclude raw message bodies/draft content/provider payloads;
- returned error text is sanitized;
- endpoint is read-only/diagnostic;
- tests assert redaction of raw body/draft/phone/secret sentinels.

## Live worker status checked after Railway auth restored

Using `/tmp/railway-switchbord-worker` linked to Switchbord Worker, runtime logs confirmed worker is live and processing jobs.

Representative findings from logs:

- Realtime listener fires:
  - `Realtime: new pending outbox_job detected, running immediate worker cycle`
- Worker processes `process_webhook_event` jobs successfully.
- Worker processes `ctwa.attribution.enrich` successfully.
- Worker processed a `message.dispatch` job successfully around `2026-05-21T13:31:34Z`:
  - job type `message.dispatch`
  - completed around `2026-05-21T13:31:35Z`
  - summary: dispatched message as a `wamid...` with provider status `(accepted)`.

Conclusion from live logs:

- Switchbord Worker service is live.
- Worker is not globally stuck.
- Outbound dispatch path works for at least one recent `message.dispatch` job.
- If some conversations still do not go outbound, the failure is likely case-specific:
  - draft was not accepted;
  - accept path did not create `message.dispatch`;
  - send eligibility blocked;
  - service window closed;
  - contact opted out/unsubscribed;
  - channel/template/provider issue;
  - app/Console not yet deployed with the new outbox doctor endpoint.

## Critical next step

Deploy or merge `d928b701` to the live Switchbord Console/app service so `/api/ops/outbox-doctor` is available in production.

Current Railway Switchbord services:

```text
Bucket  SUCCESS
Console SUCCESS
worker  SUCCESS
```

Need to determine deployment topology for Console app:

- Is `Console` auto-deployed from branch `feat/gb-agent-draft-ui`, main, or tags?
- Does it use GitHub integration or `railway up` local upload?
- If manually deploying from `/root/sb-gb-agent-ui`, be careful the workdir is linked to the wrong project (`GB Call Intelligence`) unless you use `--project/--service` options or work from `/tmp/railway-switchbord-worker` after linking the right project/service.

Recommended safe deploy approach next session:

1. Confirm current project/service before deploy:

```bash
cd /tmp/railway-switchbord-worker
HOME=/root railway status
HOME=/root railway service status --all
```

2. Link/select `Console` service if needed:

```bash
HOME=/root railway link -p "Switchbord Worker" -e production -s Console
HOME=/root railway status
```

3. Deploy app/Console from `/root/sb-gb-agent-ui` only after confirming Railway context. If CLI supports service flags, prefer explicit service flags over relying on directory state.

4. Poll `HOME=/root railway service status --all` until `Console` deployment is SUCCESS.

5. Verify endpoint from browser or authenticated app session if possible:

```text
GET /api/ops/outbox-doctor?sinceHours=24
```

Because this route uses app auth/session, direct curl may return 401 unless authenticated.

## How to use outbox doctor after deployment

Call:

```text
GET /api/ops/outbox-doctor?sinceHours=24
```

Interpretation:

- `drafts.gbAgentByStatus` has many `pending`:
  - GBCA connector is creating drafts, but operator accept is the next missing step.
- `outbox.byTypeStatus` has `message.dispatch pending` or `rate_limited`:
  - worker/backlog/rate-limit issue.
- `outbox.recentProblemJobs` includes `message.dispatch failed`:
  - inspect sanitized `lastError` and `messages.errorCodes`.
- `providerEvents.byType` includes `provider.dispatch_failed`:
  - Meta/provider rejected after dispatch requested.
- `providerEvents.byType` has no `provider.dispatch_requested` for failed/queued outbound messages:
  - worker did not reach provider call boundary.
- `connector.draft_run failed`:
  - GBCA connector bridge problem, Vault token issue, endpoint error, or schema mismatch.
- `healthy_no_obvious_outbound_blocker`:
  - aggregate window has no obvious blocker; inspect specific conversation lifecycle.

## Important safety/architecture boundaries

- GBCA must not send WhatsApp.
- GBCA connector returns drafts/human_review only.
- Switchbord operator UI owns outbound after human approval.
- `safeToAutoSend` should remain false for GBCA connector drafts.
- Human approval remains mandatory.
- Do not print raw customer bodies, phone numbers, emails, provider payloads, or secrets in logs/reports.
- Outbox doctor is aggregate/redacted only and intentionally does not include raw content.

## Known relevant files for future debugging

Switchbord worker:

```text
apps/worker/src/worker.ts
apps/worker/src/index.ts
apps/worker/src/connector-draft-run-runtime.ts
```

Switchbord app / accept flow:

```text
apps/app/app/api/conversations/[conversationId]/drafts/[draftId]/accept/route.ts
apps/app/app/api/inbox/conversations/[conversationId]/messages/[messageId]/route.ts  # legacy draft-message approval path
apps/app/components/inbox/gb-agent-draft-run-action.test.tsx
apps/app/components/inbox-workspace.tsx
```

Database / outbox:

```text
packages/database/src/adapters/outbox.ts
packages/database/src/adapters/messages.ts
packages/database/src/adapters/campaign-responder-drafts.ts
packages/database/src/adapters/connector-draft-runs.ts
packages/database/src/adapters/outbox-doctor.ts
supabase/migrations/20260510020000_accept_message_draft_for_dispatch.sql
```

GBCA connector endpoint:

```text
/root/gb/gb-customer-agent/src/app/api/agent/draft-run/route.ts
/root/gb/gb-customer-agent/src/lib/agent-connector/draft-runner.ts
```

## Recommended next session steps

1. Re-check Railway auth and service state:

```bash
for h in /root /root/.hermes/profiles/sbops/home /root/.hermes/profiles/gbagent/home; do
  echo "--- HOME=$h"
  HOME=$h railway whoami 2>&1 || true
done
cd /tmp/railway-switchbord-worker
HOME=/root railway status
HOME=/root railway service status --all
```

2. Deploy/merge `d928b701` to live Console/app.

3. Once live, call outbox doctor with authenticated app context.

4. If user gives a specific failing conversation, use outbox doctor plus specific IDs to identify the failing boundary:

- draft pending?
- accept blocked?
- message.dispatch missing?
- message.dispatch stuck?
- provider dispatch failed?
- provider accepted but webhook status not updated?

5. After Switchbord outbound is diagnosed, return to Riva del Sol/GBCA flow with Langfuse if desired. GBCA Langfuse envs may still need manual/Railway setup if not already present.

## Do not forget

The current live evidence says worker outbound generally works. Do not claim “worker down” unless fresh logs/status contradict this. The next likely issue is per-conversation path/state, not global worker death.
