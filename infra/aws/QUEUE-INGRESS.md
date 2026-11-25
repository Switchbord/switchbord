# SQS doorbells and Meta webhook ingress (`queue.tf`, `ingress.tf`) (BORD-1110, BORD-1091)

Design: ADR q (`impl/adr/q.md` in the v1.2 plan; Appendix A is the resource spec, Appendix B the log events).
Contract C3: `outbox_jobs` stays the durable source of truth. SQS only rings a doorbell after commit, and the
webhook ingress stores every verified raw body in S3 before it enqueues it. Everything here is **inert** until the
env flags below are set (defaults = today's behaviour), and the Meta callback URL changes only at R2 (owner).

```
producers (app/api/worker, after commit) --doorbell--> sb12-doorbell-<lane> --long poll--> worker (WORKER_DISPATCH=sqs)
Meta --> HTTP API sb12-ingress --> Lambda sb12-ingress --> S3 webhook-raw/<yyyy/mm/dd>/<sha256>.json + SQS sb12-ingest --> worker (WORKER_INGEST=sqs)
```

## Resources

| File | Resource (address) | Name / settings |
|---|---|---|
| queue.tf | `aws_sqs_queue.doorbell[lane]` | `sb12-doorbell-{realtime,status,bulk,ai}`: visibility 30 s, retention 3600 s, receive wait 20 s, SSE-SQS, redrive to the lane DLQ after 5 receives |
| queue.tf | `aws_sqs_queue.doorbell_dlq[lane]` | `sb12-doorbell-<lane>-dlq`: retention 4 days, SSE-SQS, `redrive_allow_policy` byQueue = its source queue only |
| queue.tf | `aws_sqs_queue.ingest`, `.ingest_dlq` | `sb12-ingest` (visibility 120 s, retention 14 days, wait 20 s, redrive 5) and `sb12-ingest-dlq` (14 days) |
| queue.tf | `aws_iam_role_policy.worker_task_queue` | `sb12-worker-task-queue` on `sb12-worker-task`: Receive/Delete/ChangeMessageVisibility/GetQueueAttributes on the 4 doorbell queues + `sb12-ingest`; SendMessage on the 4 doorbell queues |
| queue.tf | `aws_iam_role.vercel_outbox[0]` + inline policy | `sb12-vercel-outbox`: trust = the `sb12-vercel-media` document (Vercel OIDC, Production of switchbord-app/-api only, gate-checked), 1 h sessions; `sqs:SendMessage` on the 4 doorbell queues only. Needs `vercel_media_access_enabled` and `outbox_doorbell_vercel_access_enabled` (both default true) |
| queue.tf | 10 alarms | `sb12-doorbell-<lane>-dlq-depth`, `sb12-ingest-dlq-depth` (visible > 0, 5 min max; **missing data ignored**: SQS stops publishing for queues idle > 6 h even when they hold messages, so the alarm keeps its last state and a DLQ with messages stays in ALARM); `sb12-doorbell-<lane>-oldest-age` (> 120 s, 1 × 5 min), `sb12-ingest-oldest-age` (> 300 s, 2 × 5 min), missing data not breaching. Actions `worker_alarm_actions` |
| ingress.tf | `aws_s3_bucket.webhook_raw` + 6 children | `sb12-webhook-raw-311011099108-eu-south-1`: BucketOwnerEnforced, all four public access blocks, SSE-S3, versioning, `prevent_destroy`, `force_destroy = false`. Policy: deny non-TLS, deny principals outside the account, deny `s3:DeleteObject*` except `backups_admin_role_arns`. Lifecycle below |
| ingress.tf | `aws_secretsmanager_secret.ingress_edge_keys` | `sb12/ingress/meta-webhook`: **created empty** (no version in Terraform), 7-day recovery |
| ingress.tf | log groups | `/sb12/ingress/lambda`, `/sb12/ingress/api` (30 days) |
| ingress.tf | `aws_iam_role.ingress_lambda` + inline policy | `sb12-ingress-lambda`: trust `lambda.amazonaws.com` with `aws:SourceAccount`; logs on `/sb12/ingress/lambda` streams, `s3:PutObject` on `webhook-raw/*`, `sqs:SendMessage` on `sb12-ingest`, `secretsmanager:GetSecretValue` on the edge-key secret |
| ingress.tf | `aws_iam_role_policy.worker_task_ingest` | `sb12-worker-task-ingest`: `s3:GetObject` on `webhook-raw/*` only (no List: a missing key answers 403, the consumer treats it as missing) |
| ingress.tf | 1 metric filter + alarm | `sb12-worker-ingest-signature-mismatch` on `/sb12/worker`, pattern `"ingest.signature_mismatch"`, alarm > 0 per 5 min |
| ingress.tf, **only with `ingress_lambda_zip`** | `aws_lambda_function.ingress[0]` | `sb12-ingress`: nodejs22.x arm64, `handler.handler`, **1024 MB** (`ingress_lambda_memory_mb`, 512..10240), 10 s, Text logs to `/sb12/ingress/lambda`, env `INGEST_RAW_BUCKET`, `INGEST_QUEUE_URL`, `INGRESS_EDGE_KEYS_SECRET_ARN`, `INGRESS_MAX_BODY_BYTES`; no reserved concurrency |
| ingress.tf, only with the zip | HTTP API `sb12-ingress` | integration AWS_PROXY payload 2.0, 10 s; routes `GET|POST /webhooks/meta`, `GET|POST /webhooks/whatsapp` (anything else 404 at the API); stage `$default` auto-deploy with **per-route throttles** (below), JSON access log without query strings; `aws_lambda_permission` principal `apigateway.amazonaws.com`, `source_arn = <execution_arn>/*/*/webhooks/*` |
| ingress.tf, only with the zip | 5 alarms + 4 metric filters on `/sb12/ingress/lambda` | `sb12-ingress-lambda-errors` (> 0), `sb12-ingress-lambda-throttles` (> 0), `sb12-ingress-unauthorized-rate`, `sb12-ingress-rejected-signatures`, `sb12-ingress-handled-errors` (below) |

Outputs: `outbox_doorbell_queue_url_template`, `outbox_doorbell_queue_urls`, `ingest_queue_url`, `ingest_queue_arn`,
`vercel_outbox_role_arn` (queue.tf); `ingress_api_endpoint`, `webhook_raw_bucket`, `ingress_edge_keys_secret_arn`,
`ingress_lambda_name` (ingress.tf). Variables live in the same files.

### Lambda memory and throttles (controller decision D-2, review pr-1630 N1/N2)

- **1024 MB** (about 0.58 vCPU; CPU scales with memory, 1769 MB = 1 vCPU). A forged POST is CPU-bound: the handler
  HMACs the body (up to 3 MiB) with every edge key (64 at most) and, on a miss, once more after a refetch. That is
  about 1.6-2.6 s at 1024 MB, inside the 8 s request deadline; at 256 MB it was 6.2-10.5 s, which can pass the 10 s
  timeout, and the account's 10 concurrent executions saturated at 2-3 forged requests/s. The real fix (one HMAC per
  request through key preselection) is a #1648 follow-up.
- **Per-route throttles.** HTTP API throttles each route separately: `default_route_settings` is the default *of each
  route*, not a pool of the stage, so 4 routes at 50 rps would admit 200. Each route has its own `route_settings`:

  | Route | Rate (rps) | Burst | Variables |
  |---|---|---|---|
  | `POST /webhooks/meta`, `POST /webhooks/whatsapp` | 23 each | 46 each | `ingress_post_route_throttle_rate_limit`, `ingress_post_route_throttle_burst_limit` |
  | `GET /webhooks/meta`, `GET /webhooks/whatsapp` | 2 each | 4 each | `ingress_get_route_throttle_rate_limit`, `ingress_get_route_throttle_burst_limit` |
  | **Sum** | **50** | **100** | validated: 2 × POST + 2 × GET ≤ 50 rps and ≤ 100 burst; a stage precondition re-checks the sum over all routes |

  `default_route_settings` is the smallest route value (2 / 4), so a route without its own settings never raises the
  sum. 50 rps at 150 ms is about 7.5 concurrent executions, under the lab account's 10 (shared with other Lambdas).
  The stage `depends_on` the routes: `route_settings` naming a route key that does not exist yet fails at apply.
  Verify the per-route behaviour at R1 (`fake-meta-send.mjs` across both POST routes; expect 429 above 23 rps each).

### Alarms on the Lambda's logs (decision D-3)

The handler writes one JSON object per line with `console.log`, and the Lambda log format is **Text**
(`<ts>\t<request id>\tINFO\t{json}`), so the metric filters use literal terms; JSON selectors (`{ $.event = ... }`)
do not match Text lines. 401 = `ingress.rejected` with reason `bad_signature`, `missing_signature` or
`malformed_signature` (`body_too_large` is 413, `bad_route` 404, `bad_challenge` 400); `reason` occurs only on
rejections, so an OR of the three reason terms counts each 401 once. Every `ingress.error` line is a handled 503
(Secrets Manager, S3 or SQS failed, or the config is invalid); the function returns normally, so AWS/Lambda `Errors`
does not count it.

| Metric filter (namespace `sb12/ingress`) | Pattern | Metric |
|---|---|---|
| `sb12-ingress-unauthorized` | `?"\"reason\":\"bad_signature\"" ?"\"reason\":\"missing_signature\"" ?"\"reason\":\"malformed_signature\""` | `UnauthorizedRequests` |
| `sb12-ingress-accepted` | `"\"event\":\"ingress.accepted\""` | `AcceptedRequests` |
| `sb12-ingress-rejected-signatures` | `"\"event\":\"ingress.rejected\"" "\"reason\":\"bad_signature\""` | `RejectedSignatures` |
| `sb12-ingress-handled-errors` | `"\"event\":\"ingress.error\""` | `HandledErrors` |

| Alarm | Rule | Why |
|---|---|---|
| `sb12-ingress-unauthorized-rate` (new) | metric math `IF(total >= 10, 100 * unauthorized / total, 0)` with `total = unauthorized + accepted` (both `FILL(…, 0)`), Sum per 5 min, ≥ 25 %, 1 × 5 min, missing data not breaching. Threshold `ingress_unauthorized_rate_alarm_percent` (25), volume guard `ingress_unauthorized_rate_alarm_min_requests` (10) | A stale edge key set for the platform app or a large tenant, or a forging flood. One forged request in a quiet period is 100 % but stays under the volume guard. Billed as 2 alarm metrics |
| `sb12-ingress-rejected-signatures` (kept, retuned for review N7) | `RejectedSignatures` ≥ 1 in each of 3 consecutive 1-hour periods (was ≥ 20 per 5 min) | Meta always sends a well-formed signature and keeps retrying, so a sustained trickle of `bad_signature` is the stale-key symptom of **any** tenant, including a quiet one whose share stays below the rate threshold (and below the old 20 per 5 min). A lone forgery or a burst shorter than 3 h does not fire |
| `sb12-ingress-handled-errors` (new) | `HandledErrors` ≥ 1 per 5 min, missing data not breaching | 503s (Meta retries). Expected while the edge key secret is still empty (start step 1) |

The patterns were read back from the plan and checked with `aws logs test-metric-filter` against lines in the real
Text format, plus JSON-log-format lines as a negative control (plan record `impl/plans/q-3.md`, plan q-d).

### Raw-body retention (decision D-4)

| Rule | Default | Variable |
|---|---|---|
| abort incomplete multipart uploads | 1 day | — |
| noncurrent versions expire; expired delete markers removed | 7 days | — |
| current objects of 128 KB or more: S3 Standard → Glacier Instant Retrieval | 90 days | `webhook_raw_transition_days` (0 or null = none) |
| current objects expire (they then live 7 more days as noncurrent versions) | 400 days | `webhook_raw_expiration_days` (0 or null = keep) |

The transition must come before the expiry (validated). `transition_default_minimum_object_size` stays at S3's
default `all_storage_classes_128K`, set explicitly: S3 does not transition objects under 128 KB, and Glacier IR bills
at least 128 KB per object. The ~3 KB webhook bodies therefore stay in Standard until they expire; only rare large
bodies move. Overriding that (a size filter on the transition rule) would cost far more, see Cost.

## Env for consumers

| Name | Runtime | Value | Default |
|---|---|---|---|
| `OUTBOX_DOORBELL` | app, api, worker | `sqs` rings doorbells after commit | `off` |
| `OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE` | app, api, worker | `terraform output -raw outbox_doorbell_queue_url_template` (`https://sqs.eu-south-1.amazonaws.com/311011099108/sb12-doorbell-{lane}`) | unset |
| `OUTBOX_DOORBELL_AWS_ROLE_ARN` | app, api (**Production scope only**) | `terraform output -raw vercel_outbox_role_arn`; ignored unless `VERCEL=1` | unset |
| `OUTBOX_DOORBELL_TIMEOUT_MS` | app, api, worker | per-send bound | `1000` |
| `WORKER_DISPATCH` | worker | `sqs` parks idle loops and wakes on doorbells + sweep | `poll` |
| `WORKER_SWEEP_INTERVAL_MS` | worker | safety sweep (≥ 30000) | `60000` |
| `WORKER_INGEST` | worker | `sqs` consumes `sb12-ingest` | `off` |
| `INGEST_QUEUE_URL` | worker | `terraform output -raw ingest_queue_url` (Terraform sets it on the Lambda) | unset |
| `INGEST_RAW_BUCKET` | worker | `terraform output -raw webhook_raw_bucket` (Terraform sets it on the Lambda) | unset |
| `WORKER_INGEST_CONCURRENCY` | worker | parallel ingests | `4` |
| `INGRESS_EDGE_KEYS_SECRET_ARN`, `INGRESS_MAX_BODY_BYTES` | Lambda | set by Terraform (`ingress_max_body_bytes`, default 3145728) | — |
| `INGRESS_EDGE_KEYS_TTL_MS` | Lambda | not set: code default | `300000` |

Worker names go into `worker_env` (`worker.auto.tfvars`); none matches its secret-name check. A `worker_env` change
registers a new task definition: plan and review it with `review_worker_plan.py` as in README section 6. Never scope
`OUTBOX_DOORBELL_AWS_ROLE_ARN` to Preview or Development: the trust refuses those subjects.

## Plan and apply (controller only)

From a tree that contains every file of the root, with `worker.auto.tfvars` in place (README section 3):

```sh
cd infra/aws/foundation && export AWS_PROFILE=switchbord-lab AWS_REGION=eu-south-1 E=/root/sb12-infra-evidence/q
terraform plan -input=false -out=$E/q.tfplan                      # A: no zip -> 38 creates, every other resource a no-op
terraform show -json $E/q.tfplan > $E/q-plan.json
python3 ../scripts/review_plan.py $E/q-plan.json --allow-noop --summary-out $E/q-review.json
terraform apply -input=false $E/q.tfplan
```

- **Lambda and API.** Build the zip from a main commit (`pnpm --filter ingress build && pnpm --filter ingress
  package`, PR Q3; it prints the base64 SHA-256), keep it at a durable 0700 path (not a scratch dir), write
  `ingress_lambda_zip = "<path>"` into a gitignored `foundation/ingress.auto.tfvars`, then plan the same way: 18 more
  creates (function, API, integration, 4 routes, stage, permission, 5 alarms + 4 metric filters), 56 in total. Every
  later plan of the root must see the same file and zip; without them the plan deletes the Lambda and the API, and
  the gate refuses those deletes.
- **New zip.** A changed hash or path is an in-place update of `aws_lambda_function.ingress[0]`: review with
  `--allow-noop --allow-update-address 'aws_lambda_function.ingress[0]'`.
- **Gate.** `review_plan.py` (BORD-1110 change) treats API Gateway v2 integrations/routes and Lambda permissions as
  unnamed children, allows the stage name `$default` for `aws_apigatewayv2_stage` only, checks the Lambda's role ARN
  (sb12 role of this account), requires every Lambda permission to name an AWS service principal and a `source_arn`
  without wildcards in partition/service/region/account, and fails any function URL that is not `AWS_IAM`. Metric-math
  alarms, `route_settings` and lifecycle transitions need no gate change (nested blocks; names and Name tags are sb12).
- **Deferred to read-back** (unknown at plan time): `aws_iam_role_policy.ingress_lambda.policy` (the secret ARN has
  a random suffix), `aws_lambda_permission.ingress_api[0].source_arn` (the API id), and the provider-computed
  `policy` of the queues, the secret and the bucket (no resource policy is configured there; the bucket's lives in
  `aws_s3_bucket_policy.webhook_raw`, which is checked at plan time). After apply:
  `aws iam get-role-policy --role-name sb12-ingress-lambda --policy-name sb12-ingress-lambda`,
  `aws lambda get-policy --function-name sb12-ingress` (one statement: `apigateway.amazonaws.com`, `AWS:SourceArn`
  `arn:aws:execute-api:eu-south-1:311011099108:<api id>/*/*/webhooks/*`),
  `aws lambda get-function-configuration --function-name sb12-ingress` (`MemorySize` 1024, `CodeSha256` = the zip's
  hash, `LoggingConfig.LogFormat` Text),
  `aws apigatewayv2 get-stage --api-id <id> --stage-name '$default'` (`RouteSettings` for the 4 route keys, 23/46 and
  2/4; `DefaultRouteSettings` 2/4),
  `aws cloudwatch describe-alarms --alarm-name-prefix sb12-ingress` (5 alarms; the rate alarm's `Metrics` as planned),
  `aws s3api get-bucket-lifecycle-configuration --bucket sb12-webhook-raw-311011099108-eu-south-1` (4 rules,
  `TransitionDefaultMinimumObjectSize` all_storage_classes_128K),
  `aws sqs get-queue-attributes --queue-url <url> --attribute-names All` (no `Policy`; `SqsManagedSseEnabled` true;
  `RedrivePolicy`/`RedriveAllowPolicy` as above), `aws secretsmanager get-resource-policy --secret-id sb12/ingress/meta-webhook`
  (none), `aws s3api get-bucket-policy` / `get-public-access-block` on the raw bucket.

## Start (each step one env change + redeploy, read back; ADR q §10)

1. Populate `sb12/ingress/meta-webhook` with the edge key set (edge-keys CLI `--write` or the DATA migration). Never
   through Terraform, never echoed. Until then every request is a 503 (`sb12-ingress-handled-errors`).
2. Vercel app + api, Production: `OUTBOX_DOORBELL=sqs`, the template, `OUTBOX_DOORBELL_AWS_ROLE_ARN`. Doorbells
   accumulate and the `*-oldest-age` alarms fire until step 3 (expected; jobs still run through the poll loop).
3. Worker: `OUTBOX_DOORBELL=sqs`, the template, `WORKER_DISPATCH=sqs`. Check claims/h and queue latency.
4. Worker: `WORKER_INGEST=sqs`, `INGEST_QUEUE_URL`, `INGEST_RAW_BUCKET`; then R1 with a fake Meta sender against
   `<ingress_api_endpoint>/webhooks/meta` (rows, dedupe, ACK p99, DLQs at 0, per-route 429s above 23 rps).
5. R2 (owner): switch the Meta callback URL of the platform app and every BYO tenant app.

## Stop and roll back

- **Code paths (fast):** unset the step's env and redeploy. Each flag returns to today's path; undeleted doorbells
  expire after an hour, and `outbox_jobs` still holds every job.
- **After R2:** point the Meta callback URL back to `api.switchbord.ai`. S3 keeps every verified body (400 days by
  default), so missed deliveries can be replayed by key.
- **Stop the ingress without the Meta dashboard (emergency).** Meta gets 429 and retries. None of these was
  exercised in this account (they are writes).
  - Reviewed path: plan with all four `ingress_*_route_throttle_*` variables at 0 (one in-place update of
    `aws_apigatewayv2_stage.ingress[0]`; review with `--allow-noop --allow-update-address 'aws_apigatewayv2_stage.ingress[0]'`).
  - Without Terraform: `aws apigatewayv2 update-stage --api-id <id> --stage-name '$default' --route-settings file://stop.json`,
    where `stop.json` maps each of the 4 route keys to `{"ThrottlingRateLimit": 0, "ThrottlingBurstLimit": 0}`.
    Changing only `--default-route-settings` does **not** stop anything: every route has its own settings. Revert
    the drift before the next plan (or that plan shows it as an update).
  - `aws lambda put-function-concurrency --function-name sb12-ingress --reserved-concurrent-executions 0` (the
    console's Throttle) may be refused here: the account's concurrency limit is 10, below the 100 unreserved
    executions AWS keeps. If it works, remove it with `aws lambda delete-function-concurrency` before the next plan.
- **Remove infrastructure:** fails closed today. Deleting the Lambda/API (zip unset) or `sb12-vercel-outbox`
  (`outbox_doorbell_vercel_access_enabled = false`) needs a reviewed delete flag in `review_plan.py` first (like
  `--allow-vercel-media-delete`). The raw bucket has `prevent_destroy` and keeps message bodies: never delete it.
  Idle, the slice costs about 2.1 (flags off) to 2.4 (flags on) USD/month, so leaving it inert is the default rollback.

## Cost (eu-south-1 offer files of 2026-11-11..24, fetched 2026-11-25; ADR q §6 usage, gross, free tiers not subtracted)

| Resource | Plan | Idle until R2, flags on | After R2, today's load (month 1) |
|---|---|---|---|
| SQS 4 doorbell queues + 4 DLQs, long polls 4 × 180/h (`EUS1-Requests-Tier1` 0.42/M) | A | 0.22 | 0.22 |
| Doorbell send + delete (12k jobs/mo idle; 3.63M webhook + 0.70M send jobs after R2) | A | 0.01 | 3.64 |
| SQS `sb12-ingest` + DLQ, long polls 180/h | A | 0.06 | 0.06 |
| Ingest send + receive + delete (3 × 3.63M) | A | 0.00 | 4.58 |
| HTTP API `sb12-ingress` (`EUS1-ApiGatewayHttpRequest` 1.17/M) | B | 0.00 | 4.25 |
| Lambda arm64 **1024 MB** requests / duration at 0.15 s (`EUS1-Request-ARM` 0.23/M, `EUS1-Lambda-GB-Second-ARM` 0.0000156138) | B | 0.00 | 0.84 / 8.51 (256 MB was 2.13) |
| S3 raw bucket PUT / GET (`EUS1-Requests-Tier1` 0.0053/1k, `-Tier2` 0.0004/1k) | A | 0.00 | 19.26 / 1.45 |
| S3 raw storage, Standard (`EUS1-TimedStorage-ByteHrs` 0.024/GB-mo; 3 KB bodies, 10.4 GB/month) | A | 0.00 | 0.12 in month 1, +0.25 each month; **steady state 3.38** from about day 407 (400-day expiry + 7 days noncurrent, 141 GB) |
| Secret `sb12/ingress/meta-webhook` + API (`EUS1-AWSSecretsManager-Secrets` 0.40, API 0.000005) | A | 0.41 | 0.84 |
| CloudWatch alarms (`EUS1-CW:AlarmMonitorUsage` 0.10 per alarm metric): 11 in plan A; plan B adds 5 alarms = 6 alarm metrics (the rate alarm reads 2) | A + B | 1.10 + 0.60 | 1.10 + 0.60 |
| CloudWatch custom metrics from the filters (`EUS1-CW:MetricMonitorUsage` 0.30 per metric-month, prorated, only hours with data): `AcceptedRequests` after R2; the 401/503/mismatch metrics only when they fire | B | 0.00 | 0.30 |
| Logs `/sb12/ingress/*` (`EUS1-DataProcessing-Bytes` 0.60/GB, storage 0.032/GB-mo) | A | 0.03 | 1.28 |
| IAM roles/policies, Lambda permission, routes, stage, metric filters | A + B | 0 | 0 |
| **Total** (plan A alone, applied with flags off: ≈ 1.50) | | **≈ 2.42** | **≈ 47.05** (≈ 50.31 once storage is at steady state) |

- Change from the 256 MB / 14-alarm version (2.12 / 40.07): +6.38 Lambda duration, +0.30 alarm metrics, +0.30 custom
  metric. The 0.15 s average is kept; at 1024 MB the I/O-bound average may shrink.
- **Glacier IR override (not done).** With a size filter that moves the ~3 KB bodies at day 90: 3.63M transitions/month
  × 0.02/1k (`EUS1-Requests-GIR-Tier1`) = 72.67, plus 38.4M objects in Glacier IR (days 90-407) billed at the
  128 KB minimum each = 4,687 GB × 0.005 (`EUS1-TimedStorage-GIR-ByteHrs` / `-GIR-SmObjects`) = 23.43, plus Standard
  for days 0-90 = 0.75: **96.85/month instead of 3.38** (+93.47), before any Glacier IR retrieval (0.03/GB) for a replay.
- At ×10 load about 442/month (256 MB: 378), most of it S3 PUT (193) and Lambda duration (85): batch raw archiving
  (Firehose) and key preselection in the handler before that (follow-ups).
