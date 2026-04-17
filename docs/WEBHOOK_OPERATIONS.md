# Webhook Operations Guide

> Operational reference for the webhook ingestion pipeline in the switchbord platform.
> Platform stack: Next.js (apps/api) + Supabase + Railway worker
> Last updated: 2026-04

---

## Table of Contents

1. [Webhook Event Lifecycle](#1-webhook-event-lifecycle)
2. [Replaying a Failed Webhook Event](#2-replaying-a-failed-webhook-event)
3. [Dead Letter Handling](#3-dead-letter-handling)
4. [Common Failure Modes and Diagnosis](#4-common-failure-modes-and-diagnosis)
5. [HMAC Signature Validation](#5-hmac-signature-validation)
6. [Why We Always Return HTTP 200](#6-why-we-always-return-http-200)
7. [Rotating the Signing Secret Without Downtime](#7-rotating-the-signing-secret-without-downtime)
8. [Outbox Job Types Reference](#8-outbox-job-types-reference)
9. [Worker Monitoring and Alerting Checklist](#9-worker-monitoring-and-alerting-checklist)

---

## 1. Webhook Event Lifecycle

Every inbound webhook travels through a strictly ordered pipeline. Understanding this lifecycle is essential for debugging, replaying, and auditing events.

### 1.1 Stage Diagram

```
Meta Platform
     │
     │ POST /webhooks/meta
     │ Header: X-Hub-Signature-256: sha256=<hmac>
     ▼
┌─────────────────────────────────────────────────────────┐
│  apps/api — Webhook Route Handler                        │
│                                                          │
│  1. RECEIVED        — raw body buffered                  │
│  2. VALIDATED       — HMAC verified (or rejected)        │
│  3. PERSISTED       — webhook_events row inserted        │
│  4. QUEUED          — outbox_jobs row inserted           │
│  → Return HTTP 200 immediately                           │
└─────────────────────────────────────────────────────────┘
     │
     │ Supabase NOTIFY / poll
     ▼
┌─────────────────────────────────────────────────────────┐
│  apps/worker — Outbox Processor                          │
│                                                          │
│  5. PROCESSING      — job claimed via claim_outbox_job() │
│  6. NORMALIZED      — provider payload → internal event  │
│  7. DISPATCHED      — downstream handlers invoked        │
│  8. PROCESSED       — webhook_events.processing_status   │
│                       updated to 'processed'             │
└─────────────────────────────────────────────────────────┘
```

### 1.2 Processing Status States

The `webhook_events.processing_status` column tracks lifecycle position:

| Status | Set by | Meaning |
|---|---|---|
| `received` | API route handler (pre-validation) | Raw payload arrived |
| `validated` | API route handler (post-HMAC check) | Signature confirmed; row persisted |
| `queued` | API route handler | Outbox job created; ready for worker |
| `processed` | Worker | All downstream handlers completed successfully |
| `failed` | Worker | Handler failed; may be retried |
| `dead_letter` | Worker (after max_attempts exhausted) | No more retries; requires manual replay |

### 1.3 Deduplication

Meta may deliver the same event more than once. Deduplication is enforced at two levels:

**Level 1 — Database unique constraint:**
```sql
-- In webhook_events table
UNIQUE (source, delivery_id)
UNIQUE (dedupe_key)
```

A duplicate delivery hits the `ON CONFLICT` path and updates `attempt_count` + `received_at` without creating a new row or triggering a new outbox job.

**Level 2 — Outbox dedupe_key:**
```sql
-- In outbox_jobs table
UNIQUE (workspace_id, dedupe_key)
```

The `dedupe_key` is derived from the `delivery_id` or the internal `event_id`. If a job already exists, no new job is created.

### 1.4 Timing Expectations

| Phase | Target latency | Alert threshold |
|---|---|---|
| Receive → 200 response | < 100ms | > 500ms |
| Receive → `queued` | < 200ms | > 1s |
| `queued` → `processed` | < 5s (P50) | > 30s (P95) |
| End-to-end (receive → handler done) | < 10s | > 60s |

---

## 2. Replaying a Failed Webhook Event

### 2.1 When to Replay

Replay a webhook event when:
- The original processing failed due to a transient error (DB timeout, worker crash, downstream API unavailable).
- A bug was deployed and then fixed — you want to reprocess events that landed during the broken window.
- The event was silently dropped due to a misconfiguration (e.g., wrong `SUPABASE_DB_URL` or invalid `SUPABASE_SECRET_KEY`).
- A Supabase outage caused the worker to miss events.

**Do NOT replay:**
- Events that have already been `processed` successfully (risk of duplicate side effects).
- Events that failed due to invalid data that has not been corrected (will just fail again).

### 2.2 Replay via API

```bash
# Replay a single webhook event by ID
curl -X POST \
  "https://your-api.up.railway.app/internal/webhook-events/{WEBHOOK_EVENT_ID}/replay" \
  -H "Authorization: Bearer {INTER...EY}" \
  -H "Content-Type: application/json"
```

**Response:**

```json
{
  "status": "success",
  "message": "Replay queued",
  "replayAttemptId": "uuid-of-new-attempt",
  "webhookEventId": "original-event-uuid",
  "outboxJobId": "new-job-uuid"
}
```

### 2.3 What Happens During Replay

```
POST /internal/webhook-events/{id}/replay
  ↓
Fetch original webhook_events row
  ↓
Create new outbox_jobs row with:
  job_type = 'process_webhook_event'
  payload  = { webhook_event_id: id, replay: true, replay_attempt: N }
  dedupe_key = NULL (replay jobs bypass dedup)
  ↓
Increment webhook_events.attempt_count
  ↓
Worker picks up job → re-runs normalization + handlers
  ↓
On success: webhook_events.processing_status = 'processed'
On failure: webhook_events.processing_status = 'failed'
           (dead_letter after max_attempts)
```

**Key guarantee:** The original `raw_body` is never mutated during replay. The `replay_attempt` counter tracks how many times the event has been reprocessed.

### 2.4 Bulk Replay (Failed Events in a Time Range)

Use the internal API to query and replay multiple events:

```bash
# 1. List failed events in a time range
curl "https://your-api.up.railway.app/internal/webhook-events?\
processing_status=failed&\
received_after=2026-04-14T00:00:00Z&\
received_before=2026-04-14T06:00:00Z&\
limit=50" \
  -H "Authorization: Bearer {INTER...EY}"

# 2. Replay each by ID (script)
for id in $(echo "$RESPONSE" | jq -r '.events[].id'); do
  curl -X POST \
    "https://your-api.up.railway.app/internal/webhook-events/$id/replay" \
    -H "Authorization: Bearer {INTER...EY}"
  sleep 0.1  # throttle
done
```

---

## 3. Dead Letter Handling

### 3.1 What Is Dead Letter?

A webhook event moves to `dead_letter` status when the worker has exhausted all retry attempts (`attempt_count >= max_attempts`, default 10) without successful processing.

Dead-lettered events:
- Are preserved in `webhook_events` with `processing_status = 'dead_letter'` and `dead_letter_at` timestamp.
- Do NOT trigger further automatic retries.
- Require **manual operator intervention** — either replay or explicit discard.

### 3.2 Inspecting Dead Letter Events

```bash
# List all dead letter events
curl "https://your-api.up.railway.app/internal/webhook-events?\
processing_status=dead_letter&\
limit=20" \
  -H "Authorization: Bearer {INTER...EY}"

# Get full details of a specific event
curl "https://your-api.up.railway.app/internal/webhook-events/{ID}" \
  -H "Authorization: Bearer {INTER...EY}"
```

The response includes:
- `raw_body`: the original payload as received
- `last_error`: the last failure reason
- `attempt_count`: how many times processing was attempted
- `dead_letter_at`: when the event was moved to dead letter

### 3.3 Dead Letter Triage Decision Tree

```
Is last_error a transient error?
  (DB timeout, network error, temporary 503)
  ├─ YES → Fix the underlying issue, then replay
  └─ NO  → Is it a data/validation error?
             ├─ YES → Is the data correctable?
             │         ├─ YES → Fix data, replay
             │         └─ NO  → Discard (mark as acknowledged)
             └─ NO  → Is it a code bug?
                        ├─ YES → Fix bug, deploy, replay
                        └─ NO  → Escalate to Meta/integration team
```

### 3.4 Replay After Fix

Once the root cause is resolved:

```bash
curl -X POST \
  "https://your-api.up.railway.app/internal/webhook-events/{ID}/replay" \
  -H "Authorization: Bearer {INTER...EY}"
```

After replay, the `processing_status` is reset to `queued` and a new outbox job is created. If replay succeeds, status becomes `processed`; if it fails again, it cycles back to `failed` and eventually `dead_letter`.

### 3.5 Dead Letter Alerting

An alert should fire when:
- `dead_letter` count increases by more than 5 events in a 15-minute window.
- Any single `dead_letter` event is older than 1 hour (unacknowledged).

---

## 4. Common Failure Modes and How to Diagnose Them

### 4.1 Signature Validation Failure

**Symptom:** Webhook events in `webhook_rejections` with `rejection_reason = 'invalid_signature'`.

**Diagnosis:**

```bash
# Check recent rejections
curl "https://your-api.up.railway.app/internal/webhook-rejections?limit=10" \
  -H "Authorization: Bearer {INTER...EY}"
```

**Common causes:**

| Cause | Fix |
|---|---|
| `WEBHOOK_SIGNATURE_SECRET` mismatch | Verify the secret in Railway env matches what Meta has configured (check App Dashboard → Webhooks → Edit) |
| Body modified in transit (reverse proxy) | Ensure the reverse proxy does not modify the raw body. Use `req.text()` before any parsing. |
| Encoding issue (UTF-8 vs Latin-1) | Always buffer raw body as UTF-8 bytes for HMAC computation |
| Secret was rotated without updating Meta | During rotation, old events still carry the old signature; see §7 for safe rotation procedure |

### 4.2 Worker Not Processing Events

**Symptom:** Events stuck in `queued` status for more than 5 minutes.

**Diagnosis:**

```bash
# Check runtime status
curl "https://your-api.up.railway.app/internal/runtime" \
  -H "Authorization: Bearer {INTER...EY}"

# Expected: queueBacklog > 0 means jobs are waiting
# If queueBacklog is growing, worker is not consuming

# Check Railway worker logs
railway logs --service worker --tail 100
```

**Common causes:**

| Cause | Fix |
|---|---|
| Worker crashed / not running | Restart worker service on Railway |
| `SUPABASE_DB_URL` incorrect or expired | Verify env var in Railway |
| Database connection pool exhausted | Scale worker replicas or tune pool size |
| `claim_outbox_job` function not deployed | Run pending Supabase migrations |

### 4.3 Duplicate Message Processing

**Symptom:** Contacts receive the same message twice, or `message_events` has duplicate rows.

**Diagnosis:**

```sql
-- Find duplicate provider_message_ids
SELECT provider_message_id, COUNT(*) 
FROM messages 
WHERE created_at > NOW() - INTERVAL '1 hour'
GROUP BY provider_message_id 
HAVING COUNT(*) > 1;
```

**Causes:**
- The `UNIQUE (source, delivery_id)` constraint on `webhook_events` prevented a DB-level duplicate but the outbox job was created twice (race condition).
- Worker processed the same job multiple times (worker was scaled without distributed lock).

**Fix:** Ensure `claim_outbox_job` uses `SELECT ... FOR UPDATE SKIP LOCKED` (implemented in `20260402000000_claim_outbox_job_fn.sql`). Never run multiple worker instances without this advisory lock.

### 4.4 Media Download Failures

**Symptom:** Inbound image/video/document messages processed but media unavailable.

**Cause:** Meta media URLs expire within minutes. The worker must download and re-upload to Supabase Storage immediately upon receipt.

```bash
# Check for failed media jobs
curl "https://your-api.up.railway.app/internal/outbox-jobs?\
job_type=download_media&status=failed" \
  -H "Authorization: Bearer {INTER...EY}"
```

### 4.5 Template Status Webhook Not Updating Local DB

**Symptom:** Template status in the platform is `pending_approval` even though Meta approved it.

**Cause:** The `message_template_status_update` webhook subscription is not active, or the event was lost/rejected.

**Fix:**
```bash
# Re-subscribe to template status updates
curl -X POST "https://graph.facebook.com/v23.0/{WABA_ID}/subscribed_apps" \
  -H "Authorization: Bearer {WHATS...EN}"

# Then trigger a manual template sync
curl -X POST "https://your-api.up.railway.app/internal/templates/sync" \
  -H "Authorization: Bearer {INTER...EY}"
```

---

## 5. HMAC Signature Validation

### 5.1 How It Works

Meta signs every webhook POST request with HMAC-SHA256 using the **App Secret** (stored in `WEBHOOK_SIGNATURE_SECRET`). The signature is included in the request header:

```
X-Hub-Signature-256: sha256=<hex-encoded-hmac>
```

The HMAC is computed over the **raw request body** (not parsed JSON) using the App Secret as the key.

### 5.2 Validation Algorithm

```typescript
import { createHmac, timingSafeEqual } from "node:crypto";

function validateWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string
): boolean {
  if (!signatureHeader) return false;

  // Parse the "sha256=<hex>" format
  const [algorithm, receivedHex] = signatureHeader.split("=");
  if (algorithm !== "sha256" || !receivedHex) return false;

  // Compute expected HMAC
  const expectedHmac = createHmac("sha256", secret)
    .update(rawBody, "utf8")
    .digest("hex");

  // Use timing-safe comparison to prevent timing attacks
  const expected = Buffer.from(expectedHmac, "hex");
  const received = Buffer.from(receivedHex, "hex");

  if (expected.length !== received.length) return false;

  return timingSafeEqual(expected, received);
}
```

### 5.3 Critical Implementation Notes

**Always use `timingSafeEqual`** — a naive string comparison (`===`) is vulnerable to timing attacks that can leak the secret character by character.

**Buffer the raw body before any parsing:**
```typescript
// CORRECT — buffer raw body, then validate, then parse
export async function POST(req: Request) {
  const rawBody = await req.text();           // buffer first
  const sig = req.headers.get("x-hub-signature-256");
  
  if (!validateWebhookSignature(rawBody, sig, process.env.WEBHOOK_SIGNATURE_SECRET!)) {
    return Response.json({ accepted: false, reason: "invalid_signature" }, { status: 401 });
  }
  
  const payload = JSON.parse(rawBody);        // parse after validation
  // ...
}

// WRONG — never parse before validating
export async function POST(req: Request) {
  const payload = await req.json();  // body is consumed; can't compute HMAC on raw bytes
  // ...
}
```

**Normalize the secret:** Trim whitespace from `WEBHOOK_SIGNATURE_SECRET`. A trailing newline will break every validation.

### 5.4 Rejection Persistence

When validation fails, the event is saved to `webhook_rejections` (NOT `webhook_events`) with:
- Capped raw body (first 4KB only — do not store potentially malicious full payloads)
- IP address of the sender
- All request headers
- `rejection_reason = 'invalid_signature'`

This allows forensic inspection without polluting the main event table.

---

## 6. Why We Always Return HTTP 200

### 6.1 The Rule

**Every valid POST to `/webhooks/meta` must return HTTP 200, even if internal processing fails.**

This means:
- HMAC validation failed → return `401` (not `200`; this is deliberate — see below)
- HMAC validation succeeded but DB write failed → return `200`
- HMAC validation succeeded but the outbox job failed to create → return `200`
- HMAC validation succeeded and everything worked → return `200`

### 6.2 Why

Meta's retry policy is triggered whenever the endpoint returns a non-2xx response **after** passing signature verification. Here is what happens with each response:

| Your response | Meta behavior | Impact |
|---|---|---|
| `200 OK` | Marks delivery as successful. No retry. | Correct behavior. |
| `401 Unauthorized` | **Not retried** (authentication failure — Meta respects this for invalid sigs) | Correct for signature failures |
| `404 Not Found` | Retried with exponential back-off for up to 24 hours | Dangerous: storm of duplicate deliveries |
| `500 Server Error` | Retried with exponential back-off for up to 24 hours | Dangerous: duplicate processing attempts |
| `503 Service Unavailable` | Retried for up to 24 hours | Dangerous during deployments |
| No response (timeout) | Retried immediately | Very dangerous: can trigger thousands of deliveries |

**The principle:** Accept first, process later. Acknowledge receipt to Meta synchronously; do all the real work asynchronously in the worker.

### 6.3 Implementation Pattern

```typescript
export async function POST(req: Request) {
  const rawBody = await req.text();
  const sig = req.headers.get("x-hub-signature-256");
  const requestId = crypto.randomUUID();

  // Signature failure → 401 is correct here
  // Meta does NOT retry 401s the same way it retries 5xx
  if (!validateWebhookSignature(rawBody, sig, process.env.WEBHOOK_SIGNATURE_SECRET!)) {
    await persistRejection({ rawBody, sig, reason: "invalid_signature" });
    return Response.json({ accepted: false, reason: "invalid_signature", requestId }, { status: 401 });
  }

  let webhookEventId: string | null = null;
  let outboxJobId: string | null = null;
  let summary = { messageCount: 0, statusCount: 0 };

  try {
    // Persist + enqueue — if this throws, we still return 200
    const result = await persistAndEnqueue(rawBody, sig, requestId);
    webhookEventId = result.webhookEventId;
    outboxJobId = result.outboxJobId;
    summary = result.summary;
  } catch (err) {
    // Log the error but DO NOT return 5xx
    logger.error({ err, requestId }, "Failed to persist webhook event");
    // Return 200 with accepted:false so we know something went wrong
    // but Meta does not retry
    return Response.json({ accepted: false, reason: "internal_error", requestId }, { status: 200 });
  }

  return Response.json({
    accepted: true,
    signatureValid: true,
    summary,
    webhookEventId,
    outboxJobId,
    requestId,
  }, { status: 200 });
}
```

### 6.4 The Exception: Deliberate 401

Return `401` only for **signature failures**. Meta treats authentication errors as "you were not supposed to call me with this payload" and does NOT retry them the same way it retries 5xx errors. This is the correct behavior for tampered or incorrectly configured webhook deliveries.

---

## 7. Rotating the Signing Secret Without Downtime

### 7.1 The Challenge

The webhook signing secret (`WEBHOOK_SIGNATURE_SECRET`) is used to validate HMAC signatures from Meta. If you change it naively:
1. Update the secret in Meta App Dashboard → new events arrive with new signature.
2. Update env var in Railway → deployed.

Between steps 1 and 2, events signed with the new secret will fail validation on the old API version. Between steps 2 and 1, events signed with the old secret will fail on the new API version.

### 7.2 Zero-Downtime Rotation Procedure

The solution is to temporarily accept signatures from **both** the old and new secret during the transition window.

**Step 1 — Prepare dual-validation mode**

Deploy a version of the validation function that accepts either secret:

```typescript
function validateWebhookSignatureDual(
  rawBody: string,
  signatureHeader: string | null,
  primarySecret: string,
  legacySecret: string | null
): { valid: boolean; usedLegacy: boolean } {
  const primary = validateSingleSecret(rawBody, signatureHeader, primarySecret);
  if (primary) return { valid: true, usedLegacy: false };

  if (legacySecret) {
    const legacy = validateSingleSecret(rawBody, signatureHeader, legacySecret);
    if (legacy) return { valid: true, usedLegacy: true };
  }

  return { valid: false, usedLegacy: false };
}
```

Use two env vars:
```
WEBHOOK_SIGNATURE_SECRET=***
WEBHOOK_SIGNATURE_SECRET_LEGACY=***
```

**Step 2 — Deploy dual-validation mode** (before touching Meta App settings)

**Step 3 — Update the secret in Meta App Dashboard**

1. Go to Meta for Developers → your App → App Settings → Basic → App Secret → Reveal → Copy current value.
2. Generate a new strong secret: `openssl rand -hex 32`
3. Update in Meta App Dashboard.
4. Events signed with the new secret will now arrive.

**Step 4 — Update `WEBHOOK_SIGNATURE_SECRET` in Railway**

Deploy with `WEBHOOK_SIGNATURE_SECRET=*** and `WEBHOOK_SIGNATURE_SECRET_LEGACY=***

**Step 5 — Monitor for 24 hours**

Watch `webhook_rejections` — there should be zero new invalid_signature rejections after the dual deploy.

**Step 6 — Remove legacy secret**

After confirming no rejections:
1. Remove `WEBHOOK_SIGNATURE_SECRET_LEGACY` from Railway.
2. Deploy single-validation mode again.

**Step 7 — Revoke old secret in Meta**

Only after confirming the new secret is working correctly.

### 7.3 Rotation Checklist

```
[ ] Generate new secret (32 bytes hex minimum)
[ ] Store in password manager / vault
[ ] Deploy dual-validation mode to staging first
[ ] Verify staging accepts events with new secret
[ ] Deploy dual-validation to production
[ ] Update App Secret in Meta App Dashboard
[ ] Update WEBHOOK_SIGNATURE_SECRET in Railway production
[ ] Monitor webhook_rejections for 1 hour (zero new failures)
[ ] Remove WEBHOOK_SIGNATURE_SECRET_LEGACY
[ ] Deploy single-validation mode
[ ] Update WEBHOOK_SIGNATURE_SECRET in all other environments
[ ] Update documentation / runbook with new rotation date
[ ] Revoke old secret in Meta App Dashboard
```

---

## 8. Outbox Job Types Reference

The `outbox_jobs.job_type` field determines what the worker does with the job. Each type has a priority (lower number = higher priority, processed first).

| Job Type | Priority | Description | Key Payload Fields | Max Attempts |
|---|---|---|---|---|
| `process_webhook_event` | 10 | Normalize and dispatch a validated webhook event | `webhook_event_id`, `replay` | 10 |
| `send_message` | 20 | Send a WhatsApp message via Meta Cloud API | `phone_number_id`, `to`, `message_payload`, `idempotency_key` | 5 |
| `send_template` | 20 | Send a WhatsApp template message | `phone_number_id`, `to`, `template_name`, `language_code`, `components` | 5 |
| `mark_message_read` | 30 | Mark an inbound message as read via Meta API | `phone_number_id`, `message_id` | 3 |
| `download_media` | 15 | Download and store inbound media from Meta CDN | `media_id`, `mime_type`, `message_id` | 5 |
| `sync_templates` | 50 | Sync WABA templates from Meta API to local DB | `waba_id`, `full_sync` | 3 |
| `campaign_dispatch` | 40 | Send one batch of campaign recipients | `campaign_id`, `batch_start`, `batch_size` | 3 |
| `journey_step` | 25 | Execute a single journey flow node | `journey_run_id`, `step_id`, `contact_id` | 10 |
| `journey_timer_resume` | 25 | Resume a journey run after a wait/delay node | `journey_run_id`, `resume_step_id` | 5 |
| `opt_out_process` | 5 | Process an inbound opt-out keyword | `contact_id`, `keyword`, `message_id` | 3 |
| `contact_sync` | 60 | Sync contact record to external CRM | `contact_id`, `operation` | 5 |
| `audit_flush` | 70 | Flush buffered audit log entries to DB | `entries[]` | 3 |
| `retention_sweep` | 100 | Anonymize records past their retention date | `entity_type`, `cutoff_date` | 1 |

### 8.1 Priority Lanes

Jobs are processed in priority order within each polling cycle. The worker uses:

```sql
SELECT * FROM claim_outbox_job(worker_id := 'worker-1', batch_size := 10);
```

The `claim_outbox_job` function (defined in `20260402000000_claim_outbox_job_fn.sql`) uses `SELECT ... FOR UPDATE SKIP LOCKED` to claim the highest-priority pending jobs atomically, preventing duplicate processing across worker replicas.

### 8.2 Retry Back-off Schedule

Failed jobs are retried with exponential back-off:

| Attempt | Delay before retry |
|---|---|
| 1 | Immediate |
| 2 | 30 seconds |
| 3 | 2 minutes |
| 4 | 10 minutes |
| 5 | 30 minutes |
| 6+ | 1 hour |
| Max (10) | Move to `failed`/`dead_letter` |

---

## 9. Worker Monitoring and Alerting Checklist

### 9.1 Health Metrics to Track

| Metric | Normal range | Alert if |
|---|---|---|
| `outbox_jobs` pending count | 0–100 | > 500 for > 5 minutes |
| `outbox_jobs` failed count (rolling 1h) | 0–5 | > 20 |
| `outbox_jobs` dead_letter count (rolling 1h) | 0 | > 1 |
| `webhook_events` stuck in `queued` | 0 | Any event > 5 min in `queued` |
| `webhook_rejections` rate (rolling 15min) | < 1 | > 5 |
| Worker job processing latency (P95) | < 10s | > 60s |
| Meta API error rate (5xx from Meta) | < 0.1% | > 1% |
| Meta 429 rate-limit events | < 1/min | > 5/min |
| DB connection pool usage | < 70% | > 90% |
| Message delivery success rate | > 98% | < 95% |

### 9.2 Runtime Status Endpoint

The `/internal/runtime` endpoint provides a snapshot of current health:

```bash
curl "https://your-api.up.railway.app/internal/runtime" \
  -H "Authorization: Bearer {INTER...EY}"
```

```json
{
  "buildVersion": "1.2.0",
  "environment": "production",
  "providerApiVersion": "v23.0",
  "webhookMode": "supabase",
  "queueBacklog": 12,
  "failedWebhookCount": 0,
  "activeCampaigns": 2,
  "providerLatencyMsP50": 145,
  "providerLatencyMsP95": 890
}
```

**If `webhookMode` is `mock` in production:** this is a critical misconfiguration — no real messages are being processed.

### 9.3 Recommended Alert Rules (BetterStack / Uptime monitoring)

```yaml
# BetterStack monitor configuration (example)
monitors:
  - name: "API Health"
    url: "https://your-api.up.railway.app/health"
    interval: 60
    expected_status: 200

  - name: "Worker Queue Health"
    url: "https://your-api.up.railway.app/internal/runtime"
    interval: 120
    expected_json_path: "$.queueBacklog"
    expected_value_max: 500
    headers:
      Authorization: "Bearer {INTERNAL_API_KEY}"

  - name: "Worker Dead Letter Alert"
    url: "https://your-api.up.railway.app/internal/webhook-events?processing_status=dead_letter&limit=1"
    interval: 300
    expected_json_path: "$.total"
    expected_value: 0
    headers:
      Authorization: "Bearer {INTERNAL_API_KEY}"
```

### 9.4 Daily Operations Checklist

Perform these checks every morning before the first campaign or batch send:

```
[ ] /internal/runtime — queueBacklog < 10, failedWebhookCount = 0
[ ] /internal/webhook-rejections — no new rejections in last 24h
[ ] /internal/outbox-jobs?status=failed — triage any new failures
[ ] /internal/outbox-jobs?status=dead_letter — replay or acknowledge
[ ] Railway worker logs — no ERROR or FATAL entries in last 24h
[ ] Meta App → Phone Numbers → quality_rating is GREEN
[ ] Supabase dashboard — no replication lag, no connection spikes
[ ] Active campaigns: all in expected status (running/completed)
```

### 9.5 Incident Response Runbook

**Severity 1: No webhooks being processed for > 10 minutes**

```
1. Check Railway worker service — is it running?
   → railway status --service worker
2. Check Supabase connection
   → Test DB URL: psql $SUPABASE_DB_URL -c "SELECT 1"
3. Check for migration failures
   → supabase db status
4. Restart worker service
   → railway restart --service worker
5. Monitor /internal/runtime for queue draining
6. If still stuck after 5 minutes: escalate to on-call engineer
```

**Severity 2: High rate of signature validation failures**

```
1. Check /internal/webhook-rejections — get rejection IPs
2. Check Meta App Dashboard — was the App Secret changed?
3. If App Secret changed unexpectedly: security incident — rotate all secrets
4. If App Secret matches: check for proxy modifying request bodies
5. If legitimate rotation in progress: follow §7 procedure
```

**Severity 3: Meta API 429 rate limit errors in worker logs**

```
1. Check /internal/outbox-jobs?job_type=send_message&status=failed
2. Reduce campaign batch size (pause current campaign if running)
3. Check per-phone-number throughput — must stay under 80 msg/sec
4. Implement or verify token-bucket throttle is active
5. Contact Meta support if 429s persist below the documented rate limit
```

### 9.6 Log Patterns to Watch

Structured log fields to alert on in Railway:

```bash
# Filter for critical errors in worker
railway logs --service worker | grep '"level":"error"'

# Watch for signature failures
railway logs --service api | grep '"reason":"invalid_signature"'

# Watch for dead letter events
railway logs --service worker | grep '"status":"dead_letter"'

# Watch for Meta API errors
railway logs --service worker | grep '"meta_error_code"'
```

Key structured fields emitted by the platform:

| Field | Meaning |
|---|---|
| `requestId` | Correlates API request across logs |
| `webhookEventId` | Links log entries to a specific webhook_events row |
| `outboxJobId` | Links log entries to a specific outbox_jobs row |
| `meta_error_code` | WhatsApp API error code (130xxx, 131xxx, etc.) |
| `providerLatencyMs` | Time spent calling Meta Graph API |
| `signatureValid` | Whether the incoming webhook signature was valid |
| `processingStatus` | Current lifecycle stage of the event |

---

## 10. Account Alerts Event Family

### 10.1 Overview

Meta's `account_alerts` webhook field delivers real-time notifications about quality issues, policy enforcement actions, and phone number status changes. These alerts are critical for operational awareness — a phone number with a degraded quality rating or a policy violation can silently block message delivery.

### 10.2 Webhook subscription

The `account_alerts` field must be subscribed in the Meta App webhook configuration:

```bash
# Subscribe to account_alerts field
curl -X POST "https://graph.facebook.com/v25.0/{WABA_ID}/subscribed_apps" \
  -H "Authorization: Bearer {ACCESS_TOKEN}" \
  -d "subscribed_fields=account_alerts"
```

### 10.3 Payload structure

Meta delivers account alerts as part of the standard webhook POST:

```json
{
  "object": "whatsapp_business_account",
  "entry": [
    {
      "id": "WABA_ID",
      "changes": [
        {
          "field": "account_alerts",
          "value": {
            "alert_id": "external_alert_id",
            "alert_type": "phone_number_quality",
            "severity": "warning",
            "phone_number_id": "PHONE_NUMBER_ID",
            "phone_number": "+1234567890",
            "message": "Your phone number quality rating has decreased.",
            "timestamp": "2026-04-16T10:00:00Z"
          }
        }
      ]
    }
  ]
}
```

### 10.4 Handler pipeline

The end-to-end handler in `packages/whatsapp` follows the same lifecycle as other webhook events:

```
Meta POST /webhooks/meta (field=account_alerts)
  ↓
apps/api — HMAC validation + webhook_events row (event_family='account_alerts')
  ↓
outbox_jobs row (job_type='process_webhook_event')
  ↓
apps/worker — normalize alert payload
  ↓
Insert into account_alerts table
  ↓
Supabase Broadcast → operator UI panel at /operations
```

### 10.5 Database schema

Migration: `20260416170000_account_alerts.sql`

```sql
CREATE TABLE account_alerts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    UUID NOT NULL REFERENCES workspaces(id),
  external_alert_id TEXT NOT NULL,
  alert_type      TEXT NOT NULL,  -- 'phone_number_quality', 'policy_violation',
                                  -- 'phone_number_banned', 'rate_limit_warning'
  severity        TEXT NOT NULL,  -- 'info', 'warning', 'critical'
  phone_number_id TEXT,
  phone_number    TEXT,
  message         TEXT,
  raw_payload     JSONB NOT NULL,
  received_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at     TIMESTAMPTZ,
  resolved_by     UUID REFERENCES auth.users(id),

  UNIQUE (workspace_id, external_alert_id)
);

-- Row-level security
ALTER TABLE account_alerts ENABLE ROW LEVEL SECURITY;
CREATE POLICY account_alerts_workspace_isolation ON account_alerts
  USING (workspace_id = auth.jwt()->>'workspace_id');
```

### 10.6 Operator UI panel

The `/operations` route renders an alert feed:

- **Active alerts:** Unresolved alerts sorted by severity (critical first) and recency.
- **Alert cards:** Show alert type icon, severity badge, phone number, message, and received time.
- **Resolution actions:** "Acknowledge" (sets `resolved_at`, `resolved_by`) and "View in Meta" (links to Meta App Dashboard).
- **Realtime updates:** Supabase Broadcast topic `tenant:{tenantId}:account_alerts` pushes new alerts to the panel without refresh.

### 10.7 Monitoring integration

Account alerts should be included in the daily operations checklist (see §9.4):

```
[ ] /operations — no unresolved critical or warning account_alerts
[ ] Meta App → Phone Numbers → quality_rating is GREEN for all numbers
[ ] If any policy_violation alerts: review and remediate before next campaign
```
