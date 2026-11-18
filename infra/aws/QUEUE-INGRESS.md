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
| queue.tf | 10 alarms | `sb12-doorbell-<lane>-dlq-depth`, `sb12-ingest-dlq-depth` (visible > 0, 5 min max); `sb12-doorbell-<lane>-oldest-age` (> 120 s, 1 × 5 min); `sb12-ingest-oldest-age` (> 300 s, 2 × 5 min). Missing data not breaching, actions `worker_alarm_actions` |
| ingress.tf | `aws_s3_bucket.webhook_raw` + 6 children | `sb12-webhook-raw-311011099108-eu-south-1`: BucketOwnerEnforced, all four public access blocks, SSE-S3, versioning, `prevent_destroy`, `force_destroy = false`. Lifecycle: abort multipart 1 d, noncurrent versions 7 d, expired delete markers removed, current objects kept (`webhook_raw_expiration_days` = 0). Policy: deny non-TLS, deny principals outside the account, deny `s3:DeleteObject*` except `backups_admin_role_arns` |
| ingress.tf | `aws_secretsmanager_secret.ingress_edge_keys` | `sb12/ingress/meta-webhook`: **created empty** (no version in Terraform), 7-day recovery |
| ingress.tf | log groups | `/sb12/ingress/lambda`, `/sb12/ingress/api` (30 days) |
| ingress.tf | `aws_iam_role.ingress_lambda` + inline policy | `sb12-ingress-lambda`: trust `lambda.amazonaws.com` with `aws:SourceAccount`; logs on `/sb12/ingress/lambda` streams, `s3:PutObject` on `webhook-raw/*`, `sqs:SendMessage` on `sb12-ingest`, `secretsmanager:GetSecretValue` on the edge-key secret |
| ingress.tf | `aws_iam_role_policy.worker_task_ingest` | `sb12-worker-task-ingest`: `s3:GetObject` on `webhook-raw/*` only (no List: a missing key answers 403, the consumer treats it as missing) |
| ingress.tf | 1 metric filter + alarm | `sb12-worker-ingest-signature-mismatch` on `/sb12/worker`, pattern `"ingest.signature_mismatch"`, alarm > 0 per 5 min |
| ingress.tf, **only with `ingress_lambda_zip`** | `aws_lambda_function.ingress[0]` | `sb12-ingress`: nodejs22.x arm64, `handler.handler`, 256 MB, 10 s, Text logs to `/sb12/ingress/lambda`, env `INGEST_RAW_BUCKET`, `INGEST_QUEUE_URL`, `INGRESS_EDGE_KEYS_SECRET_ARN`, `INGRESS_MAX_BODY_BYTES`; no reserved concurrency |
| ingress.tf, only with the zip | HTTP API `sb12-ingress` | integration AWS_PROXY payload 2.0, 10 s; routes `GET|POST /webhooks/meta`, `GET|POST /webhooks/whatsapp` (anything else 404 at the API); stage `$default` auto-deploy, throttle rate 50 / burst 100, JSON access log without query strings; `aws_lambda_permission` principal `apigateway.amazonaws.com`, `source_arn = <execution_arn>/*/*/webhooks/*` |
| ingress.tf, only with the zip | 3 alarms | `sb12-ingress-lambda-errors` (> 0), `sb12-ingress-lambda-throttles` (> 0), `sb12-ingress-rejected-signatures` (metric filter on `/sb12/ingress/lambda`, ≥ 20 per 5 min) |

Outputs: `outbox_doorbell_queue_url_template`, `outbox_doorbell_queue_urls`, `ingest_queue_url`, `ingest_queue_arn`,
`vercel_outbox_role_arn` (queue.tf); `ingress_api_endpoint`, `webhook_raw_bucket`, `ingress_edge_keys_secret_arn`,
`ingress_lambda_name` (ingress.tf). Variables live in the same files.

Metric filters (ADR q Appendix B) match one JSON object per line as `JSON.stringify` writes it (no spaces):
`"\"event\":\"ingress.rejected\"" "\"reason\":\"bad_signature\""` and `"ingest.signature_mismatch"`. Both were
checked with `aws logs test-metric-filter` against matching and non-matching lines (plan summaries q-1/q-2).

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

- **Lambda and API.** Build the zip from a main commit (`pnpm --filter ingress package`, PR Q3; it prints the base64
  SHA-256), write `ingress_lambda_zip = "<path>"` into a gitignored `foundation/ingress.auto.tfvars`, then plan the
  same way: 13 more creates (function, API, integration, 4 routes, stage, permission, 3 alarms + 1 metric filter).
  Every later plan of the root must see the same file; without it the plan deletes the Lambda and the API, and the gate
  refuses those deletes.
- **New zip.** A changed hash or path is an in-place update of `aws_lambda_function.ingress[0]`: review with
  `--allow-noop --allow-update-address 'aws_lambda_function.ingress[0]'`.
- **Gate.** `review_plan.py` (BORD-1110 change) treats API Gateway v2 integrations/routes and Lambda permissions as
  unnamed children, allows the stage name `$default` for `aws_apigatewayv2_stage` only, checks the Lambda's role ARN
  (sb12 role of this account), requires every Lambda permission to name an AWS service principal and a `source_arn`
  without wildcards in partition/service/region/account, and fails any function URL that is not `AWS_IAM`.
- **Deferred to read-back** (unknown at plan time): `aws_iam_role_policy.ingress_lambda.policy` (the secret ARN has
  a random suffix), `aws_lambda_permission.ingress_api[0].source_arn` (the API id), and the provider-computed
  `policy` of the queues, the secret and the bucket (no resource policy is configured there; the bucket's lives in
  `aws_s3_bucket_policy.webhook_raw`, which is checked at plan time). After apply:
  `aws iam get-role-policy --role-name sb12-ingress-lambda --policy-name sb12-ingress-lambda`,
  `aws lambda get-policy --function-name sb12-ingress` (one statement: `apigateway.amazonaws.com`, `AWS:SourceArn`
  `arn:aws:execute-api:eu-south-1:311011099108:<api id>/*/*/webhooks/*`),
  `aws sqs get-queue-attributes --queue-url <url> --attribute-names All` (no `Policy`; `SqsManagedSseEnabled` true;
  `RedrivePolicy`/`RedriveAllowPolicy` as above), `aws secretsmanager get-resource-policy --secret-id sb12/ingress/meta-webhook`
  (none), `aws s3api get-bucket-policy` / `get-public-access-block` on the raw bucket.

## Start (each step one env change + redeploy, read back; ADR q §10)

1. Populate `sb12/ingress/meta-webhook` with the edge key set (edge-keys CLI `--write` or the DATA migration). Never
   through Terraform, never echoed.
2. Vercel app + api, Production: `OUTBOX_DOORBELL=sqs`, the template, `OUTBOX_DOORBELL_AWS_ROLE_ARN`. Doorbells
   accumulate and the `*-oldest-age` alarms fire until step 3 (expected; jobs still run through the poll loop).
3. Worker: `OUTBOX_DOORBELL=sqs`, the template, `WORKER_DISPATCH=sqs`. Check claims/h and queue latency.
4. Worker: `WORKER_INGEST=sqs`, `INGEST_QUEUE_URL`, `INGEST_RAW_BUCKET`; then R1 with a fake Meta sender against
   `<ingress_api_endpoint>/webhooks/meta` (rows, dedupe, ACK p99, DLQs at 0).
5. R2 (owner): switch the Meta callback URL of the platform app and every BYO tenant app.

## Stop and roll back

- **Code paths (fast):** unset the step's env and redeploy. Each flag returns to today's path; undeleted doorbells
  expire after an hour, and `outbox_jobs` still holds every job.
- **After R2:** point the Meta callback URL back to `api.switchbord.ai`. S3 keeps every verified body, so missed
  deliveries can be replayed by key.
- **Stop the Lambda without Terraform (emergency):** `aws lambda put-function-concurrency --function-name sb12-ingress
  --reserved-concurrent-executions 0` (the console's Throttle; Meta gets errors and retries). Remove it with
  `aws lambda delete-function-concurrency` before the next plan, or that plan shows the drift as an update.
- **Remove infrastructure:** fails closed today. Deleting the Lambda/API (zip unset) or `sb12-vercel-outbox`
  (`outbox_doorbell_vercel_access_enabled = false`) needs a reviewed delete flag in `review_plan.py` first (like
  `--allow-vercel-media-delete`). The raw bucket has `prevent_destroy` and keeps message bodies: never delete it.
  Idle, the slice costs about 2 USD/month, so leaving it inert is the default rollback.

## Cost (eu-south-1 offer files; ADR q §6, gross, free tiers not subtracted)

| Resource | Plan | Idle until R2, flags on | After R2, today's load |
|---|---|---|---|
| SQS 4 doorbell queues + 4 DLQs, long polls 4 × 180/h (`EUS1-Requests-Tier1` 0.42/M) | A | 0.22 | 0.22 |
| Doorbell send + delete (12k jobs/mo idle; 3.63M webhook + 0.70M send jobs after R2) | A | 0.01 | 3.64 |
| SQS `sb12-ingest` + DLQ, long polls 180/h | A | 0.06 | 0.06 |
| Ingest send + receive + delete (3 × 3.63M) | A | 0.00 | 4.58 |
| HTTP API `sb12-ingress` (`EUS1-ApiGatewayHttpRequest` 1.17/M) | B | 0.00 | 4.25 |
| Lambda arm64 256 MB requests / duration (`EUS1-Request-ARM` 0.23/M, `EUS1-Lambda-GB-Second-ARM` 0.0000156138) | B | 0.00 | 0.84 / 2.13 |
| S3 raw bucket PUT / GET / storage (`EUS1-Requests-Tier1` 0.0053/1k, `-Tier2` 0.0004/1k, `EUS1-TimedStorage-ByteHrs` 0.024/GB) | A | 0.00 | 19.26 / 1.45 / 0.12 (+0.25 each month kept) |
| Secret `sb12/ingress/meta-webhook` + API (`EUS1-AWSSecretsManager-Secrets` 0.40, API 0.000005) | A | 0.41 | 0.84 |
| CloudWatch alarms (`EUS1-CW:AlarmMonitorUsage` 0.10): 11 in plan A, +3 in plan B | A + B | 1.10 + 0.30 | 1.10 + 0.30 |
| Logs `/sb12/ingress/*` (`EUS1-DataProcessing-Bytes` 0.60/GB, storage 0.032/GB-mo) | A | 0.03 | 1.28 |
| IAM roles/policies, Lambda permission, routes, stage | A + B | 0 | 0 |
| **Total** (plan A alone: ≈ 1.82 idle, the total minus the 3 Lambda alarms) | | **≈ 2.12** | **≈ 40.07** |

At ×10 load about 378/month, 193 of it S3 PUT: batch raw archiving (Firehose) before that (follow-up).
