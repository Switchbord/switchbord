# Meta webhook ingress (BORD-1110, ADR q Appendix A): HTTP API -> Lambda (HMAC verify) -> S3 raw
# body + SQS sb12-ingest -> worker ingest consumer.
#
# The Lambda checks X-Hub-Signature-256 against the edge key set in Secrets Manager (platform app
# secret + per-tenant app secrets), writes the raw bytes to s3://<raw bucket>/webhook-raw/yyyy/mm/dd/
# <sha256>.json and sends {s3Key, sha256, receivedAt, phoneNumberId} to sb12-ingest (queue.tf). Bad
# signatures get 401 and touch nothing. The worker re-checks the signature with the tenant's own
# secret before anything reaches the database. Meta keeps calling api.switchbord.ai until R2.
#
# Two switches:
#   * ingress_lambda_zip = null (default): bucket, secret, log groups, IAM and the worker alarm exist
#     (inert); no Lambda, HTTP API, routes, stage, permission or Lambda alarms.
#   * ingress_lambda_zip = <zip>: the Lambda and the public HTTP API exist. Pin the path in a
#     gitignored ingress.auto.tfvars (worker.auto.tfvars pattern), or a later plan deletes them.
# Concurrency (controller decision D-2, review pr-1630 N1/N2):
#   * HTTP API throttles apply per route (default_route_settings is the default of EACH route, not a
#     pool of the stage). Each of the 4 routes has its own route_settings, and the 4 rates sum to
#     <= 50 rps (bursts <= 100): about 7.5 concurrent executions at 150 ms, under the lab account's 10
#     (shared with other Lambdas; nothing reserved).
#   * A forged POST is CPU-bound (one HMAC over up to 3 MiB per edge key, plus one refetch pass), which
#     no request throttle bounds. 1024 MB (about 0.58 vCPU) keeps the worst case inside the 8 s
#     request deadline; 256 MB could pass the 10 s timeout.
# Self-contained: variables and outputs live here. Runbook and consumer env: ../QUEUE-INGRESS.md.

variable "ingress_lambda_zip" {
  description = "Path of the sb12-ingress deployment zip (pnpm --filter ingress package, built from a main commit). null = no Lambda, HTTP API, routes, stage, permission or Lambda alarms. Pin it in a gitignored ingress.auto.tfvars: a plan without it deletes them."
  type        = string
  default     = null

  validation {
    condition     = var.ingress_lambda_zip == null || (can(regex("\\.zip$", var.ingress_lambda_zip)) && can(filebase64sha256(var.ingress_lambda_zip)))
    error_message = "ingress_lambda_zip must be null or the path of an existing .zip file."
  }
}

variable "ingress_lambda_memory_mb" {
  description = "Memory (MB) of the sb12-ingress Lambda; CPU scales with it (1769 MB = 1 vCPU). Default 1024 (decision D-2, review pr-1630 N1): a forged 3 MiB POST is HMAC-checked against every edge key (64 at most) plus one refetch pass, about 1.6-2.6 s at 1024 MB but 6.2-10.5 s at 256 MB, which can pass the 10 s timeout."
  type        = number
  default     = 1024
  nullable    = false

  validation {
    condition     = var.ingress_lambda_memory_mb >= 512 && var.ingress_lambda_memory_mb <= 10240 && floor(var.ingress_lambda_memory_mb) == var.ingress_lambda_memory_mb
    error_message = "ingress_lambda_memory_mb must be a whole number of MB between 512 and 10240 (below 512 MB a forged 3 MiB body can outlast the 8 s request deadline)."
  }
}

# Per-route throttles (decision D-2, review pr-1630 N2). HTTP API throttles every route separately, so
# the budget is the SUM over the 4 routes: 2 x POST + 2 x GET rate <= 50 requests/s and burst <= 100.
# Excess requests get 429 and Meta retries. 0/0 on a route is expected to throttle every request of it
# (the plannable emergency stop in QUEUE-INGRESS.md; not exercised in this account).
variable "ingress_post_route_throttle_rate_limit" {
  description = "Steady requests/s of EACH POST route (POST /webhooks/meta, POST /webhooks/whatsapp). 2 x POST + 2 x GET must be <= 50, which keeps the Lambda at about 7.5 concurrent executions (150 ms each) under the lab account's 10."
  type        = number
  default     = 23
  nullable    = false

  validation {
    condition     = var.ingress_post_route_throttle_rate_limit >= 0 && 2 * var.ingress_post_route_throttle_rate_limit + 2 * var.ingress_get_route_throttle_rate_limit <= 50
    error_message = "The 4 ingress route rates (2 x ingress_post_route_throttle_rate_limit + 2 x ingress_get_route_throttle_rate_limit) must be >= 0 and sum to <= 50 requests/s."
  }
}

variable "ingress_post_route_throttle_burst_limit" {
  description = "Burst requests of EACH POST route. 2 x POST + 2 x GET must be <= 100."
  type        = number
  default     = 46
  nullable    = false

  validation {
    condition     = var.ingress_post_route_throttle_burst_limit >= 0 && floor(var.ingress_post_route_throttle_burst_limit) == var.ingress_post_route_throttle_burst_limit && 2 * var.ingress_post_route_throttle_burst_limit + 2 * var.ingress_get_route_throttle_burst_limit <= 100
    error_message = "The 4 ingress route bursts (2 x ingress_post_route_throttle_burst_limit + 2 x ingress_get_route_throttle_burst_limit) must be whole numbers >= 0 that sum to <= 100."
  }
}

variable "ingress_get_route_throttle_rate_limit" {
  description = "Steady requests/s of EACH GET route (Meta's verify handshake, a few requests per subscription change). Counts against the 50 requests/s sum."
  type        = number
  default     = 2
  nullable    = false

  validation {
    condition     = var.ingress_get_route_throttle_rate_limit >= 0
    error_message = "ingress_get_route_throttle_rate_limit must be >= 0."
  }
}

variable "ingress_get_route_throttle_burst_limit" {
  description = "Burst requests of EACH GET route. Counts against the 100 burst sum."
  type        = number
  default     = 4
  nullable    = false

  validation {
    condition     = var.ingress_get_route_throttle_burst_limit >= 0 && floor(var.ingress_get_route_throttle_burst_limit) == var.ingress_get_route_throttle_burst_limit
    error_message = "ingress_get_route_throttle_burst_limit must be a whole number >= 0."
  }
}

variable "ingress_max_body_bytes" {
  description = "INGRESS_MAX_BODY_BYTES: larger decoded bodies get 413. Default 3 MiB; base64 adds a third, and a Lambda event is at most 6 MB."
  type        = number
  default     = 3145728

  validation {
    condition     = var.ingress_max_body_bytes >= 1024 && var.ingress_max_body_bytes <= 4194304 && floor(var.ingress_max_body_bytes) == var.ingress_max_body_bytes
    error_message = "ingress_max_body_bytes must be a whole number between 1024 and 4194304."
  }
}

# Raw-body retention (decision D-4; the owner may override). S3 Standard for webhook_raw_transition_days,
# then Glacier Instant Retrieval, expiry at webhook_raw_expiration_days. 0 or null disables either step.
# S3 lifecycle does not transition objects under 128 KB by default (transition_default_minimum_object_size
# = all_storage_classes_128K, set explicitly below) and Glacier IR bills at least 128 KB per object, so
# the ~3 KB webhook bodies stay in Standard until they expire; only bodies of 128 KB or more move.
variable "webhook_raw_transition_days" {
  description = "Days after which current raw webhook objects of 128 KB or more move from S3 Standard to Glacier Instant Retrieval (decision D-4, default 90). Smaller objects (nearly all webhook bodies) stay in Standard: S3's default 128 KB transition minimum. 0 or null = no transition."
  type        = number
  default     = 90

  validation {
    condition     = coalesce(var.webhook_raw_transition_days, 0) >= 0 && floor(coalesce(var.webhook_raw_transition_days, 0)) == coalesce(var.webhook_raw_transition_days, 0)
    error_message = "webhook_raw_transition_days must be null or a whole number of days (0 = no transition)."
  }

  validation {
    condition     = coalesce(var.webhook_raw_transition_days, 0) == 0 || coalesce(var.webhook_raw_expiration_days, 0) == 0 || coalesce(var.webhook_raw_transition_days, 0) < coalesce(var.webhook_raw_expiration_days, 0)
    error_message = "webhook_raw_transition_days must be smaller than webhook_raw_expiration_days when both are set (S3 rejects an expiry at or before the transition)."
  }
}

variable "webhook_raw_expiration_days" {
  description = "Days after which current raw webhook objects expire (decision D-4, default 400; S3 then keeps them 7 more days as noncurrent versions). 0 or null keeps them."
  type        = number
  default     = 400

  validation {
    condition     = coalesce(var.webhook_raw_expiration_days, 0) >= 0 && floor(coalesce(var.webhook_raw_expiration_days, 0)) == coalesce(var.webhook_raw_expiration_days, 0)
    error_message = "webhook_raw_expiration_days must be null or a whole number of days (0 = keep)."
  }
}

# 401-rate alarm (decision D-3): unauthorized / (unauthorized + accepted) over 5 minutes.
variable "ingress_unauthorized_rate_alarm_percent" {
  description = "sb12-ingress-unauthorized-rate fires when 401s are at least this percentage of the signed POST outcomes (401 + accepted) in 5 minutes: a stale edge key set (a large tenant or the platform app changed its app secret) or a forging flood."
  type        = number
  default     = 25
  nullable    = false

  validation {
    condition     = var.ingress_unauthorized_rate_alarm_percent > 0 && var.ingress_unauthorized_rate_alarm_percent <= 100
    error_message = "ingress_unauthorized_rate_alarm_percent must be greater than 0 and at most 100."
  }
}

variable "ingress_unauthorized_rate_alarm_min_requests" {
  description = "Volume guard of sb12-ingress-unauthorized-rate: fewer 401 + accepted POSTs than this in 5 minutes never alarm, so a lone forged request (100 % of a quiet period) does not."
  type        = number
  default     = 10
  nullable    = false

  validation {
    condition     = var.ingress_unauthorized_rate_alarm_min_requests >= 1 && floor(var.ingress_unauthorized_rate_alarm_min_requests) == var.ingress_unauthorized_rate_alarm_min_requests
    error_message = "ingress_unauthorized_rate_alarm_min_requests must be a whole number >= 1."
  }
}

locals {
  webhook_raw_bucket     = "sb12-webhook-raw-${local.account_id}-${local.region}"
  webhook_raw_bucket_arn = "arn:${local.partition}:s3:::${local.webhook_raw_bucket}"
  webhook_raw_objects    = "${local.webhook_raw_bucket_arn}/webhook-raw/*"

  ingress_lambda_log_group = "/sb12/ingress/lambda"
  ingress_api_log_group    = "/sb12/ingress/api"
  ingress_route_keys = toset([
    "GET /webhooks/meta",
    "POST /webhooks/meta",
    "GET /webhooks/whatsapp",
    "POST /webhooks/whatsapp",
  ])

  # One explicit throttle per route (D-2). The stage's default_route_settings is a per-route default
  # too, so it is no higher than the smallest route value: a route without its own settings never
  # raises the sum.
  ingress_route_throttles = {
    for key in local.ingress_route_keys : key => (
      startswith(key, "POST ")
      ? { rate_limit = var.ingress_post_route_throttle_rate_limit, burst_limit = var.ingress_post_route_throttle_burst_limit }
      : { rate_limit = var.ingress_get_route_throttle_rate_limit, burst_limit = var.ingress_get_route_throttle_burst_limit }
    )
  }
  ingress_default_route_throttle = {
    rate_limit  = min([for throttle in values(local.ingress_route_throttles) : throttle.rate_limit]...)
    burst_limit = min([for throttle in values(local.ingress_route_throttles) : throttle.burst_limit]...)
  }

  webhook_raw_transition_days = coalesce(var.webhook_raw_transition_days, 0)
  webhook_raw_expiration_days = coalesce(var.webhook_raw_expiration_days, 0)

  # ADR q Appendix B: the handler writes one JSON object per line with console.log, and the Lambda
  # log format is Text (<ts>\t<request id>\tINFO\t{json}), so the filters use literal terms: JSON
  # selectors ({ $.event = ... }) do not match Text lines. handler.ts answers 401 for exactly the
  # reasons bad_signature, missing_signature and malformed_signature; "reason" occurs only on
  # ingress.rejected lines, so the OR of those three terms counts each 401 once (body_too_large 413,
  # bad_route 404 and bad_challenge 400 are not in it). Every ingress.error line is a handled 503.
  ingress_rejected_signature_pattern = "\"\\\"event\\\":\\\"ingress.rejected\\\"\" \"\\\"reason\\\":\\\"bad_signature\\\"\""
  ingress_unauthorized_pattern       = join(" ", [for reason in ["bad_signature", "missing_signature", "malformed_signature"] : "?\"\\\"reason\\\":\\\"${reason}\\\"\""])
  ingress_accepted_pattern           = "\"\\\"event\\\":\\\"ingress.accepted\\\"\""
  ingress_handled_error_pattern      = "\"\\\"event\\\":\\\"ingress.error\\\"\""
  worker_signature_mismatch_pattern  = "\"ingest.signature_mismatch\""

  ingress_tags = { Issue = "BORD-1110" }
}

# --- Raw webhook bucket: storage.tf baseline (BucketOwnerEnforced, all four public access blocks,
# SSE-S3, versioning, prevent_destroy) plus the backups bucket's account and delete guards.
resource "aws_s3_bucket" "webhook_raw" {
  bucket        = local.webhook_raw_bucket
  force_destroy = false
  tags          = merge(local.ingress_tags, { Name = local.webhook_raw_bucket, DataClass = "webhook-raw" })

  depends_on = [terraform_data.boundary_guard]

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_ownership_controls" "webhook_raw" {
  bucket = aws_s3_bucket.webhook_raw.bucket
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_public_access_block" "webhook_raw" {
  bucket                  = aws_s3_bucket.webhook_raw.bucket
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "webhook_raw" {
  bucket = aws_s3_bucket.webhook_raw.bucket
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_versioning" "webhook_raw" {
  bucket = aws_s3_bucket.webhook_raw.bucket
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "webhook_raw" {
  bucket = aws_s3_bucket.webhook_raw.bucket

  # The S3 default, stated explicitly (D-4): objects under 128 KB are never transitioned, so the ~3 KB
  # webhook bodies stay in Standard until they expire. A size filter on the transition rule would move
  # them too, at a transition request each plus a 128 KB Glacier IR minimum each (QUEUE-INGRESS.md, cost).
  transition_default_minimum_object_size = "all_storage_classes_128K"

  rule {
    id     = "abort-incomplete-multipart-1d"
    status = "Enabled"
    filter {}

    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }

  # Keys are content hashes, so an overwrite is a byte-identical Meta retry: the noncurrent copy can go.
  # An expired current version also becomes noncurrent (delete marker) and goes 7 days later.
  rule {
    id     = "expire-noncurrent-7d"
    status = "Enabled"
    filter {}

    noncurrent_version_expiration {
      noncurrent_days = 7
    }

    expiration {
      expired_object_delete_marker = true
    }
  }

  dynamic "rule" {
    for_each = local.webhook_raw_transition_days > 0 ? [local.webhook_raw_transition_days] : []
    content {
      id     = "transition-current-${rule.value}d-glacier-ir"
      status = "Enabled"
      filter {
        prefix = "webhook-raw/"
      }

      transition {
        days          = rule.value
        storage_class = "GLACIER_IR"
      }
    }
  }

  dynamic "rule" {
    for_each = local.webhook_raw_expiration_days > 0 ? [local.webhook_raw_expiration_days] : []
    content {
      id     = "expire-current-${rule.value}d"
      status = "Enabled"
      filter {
        prefix = "webhook-raw/"
      }

      expiration {
        days = rule.value
      }
    }
  }

  depends_on = [aws_s3_bucket_versioning.webhook_raw]
}

# Raw webhooks carry message content (PII): no principal of another account, and only
# backups_admin_role_arns may delete objects or versions (lifecycle expiry is run by S3 itself).
# AWS service principals are exempt from the account deny (BoolIfExists), as on the backups bucket.
resource "aws_s3_bucket_policy" "webhook_raw" {
  bucket = aws_s3_bucket.webhook_raw.bucket
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = [local.webhook_raw_bucket_arn, "${local.webhook_raw_bucket_arn}/*"]
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      },
      {
        Sid       = "DenyOutsideAccount"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = [local.webhook_raw_bucket_arn, "${local.webhook_raw_bucket_arn}/*"]
        Condition = {
          StringNotEquals = { "aws:PrincipalAccount" = local.account_id }
          BoolIfExists    = { "aws:PrincipalIsAWSService" = "false" }
        }
      },
      {
        Sid       = "DenyObjectDeletionExceptAdmin"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:DeleteObject*"
        Resource  = "${local.webhook_raw_bucket_arn}/*"
        Condition = { ArnNotEquals = { "aws:PrincipalArn" = var.backups_admin_role_arns } }
      },
    ]
  })

  depends_on = [aws_s3_bucket_public_access_block.webhook_raw]
}

# --- Edge key set: secret CONTAINER only (secrets.tf pattern). The value ({version: 1, keys: [...]},
# @repo/queue/edge-keys) is written out of band by the edge-keys CLI or the DATA migration.
resource "aws_secretsmanager_secret" "ingress_edge_keys" {
  name                    = "sb12/ingress/meta-webhook"
  description             = "Meta webhook edge key set for sb12-ingress (JSON). Values are set out of band, never via Terraform."
  recovery_window_in_days = 7
  tags                    = merge(local.ingress_tags, { Name = "sb12/ingress/meta-webhook" })

  depends_on = [terraform_data.boundary_guard]
}

resource "aws_cloudwatch_log_group" "ingress_lambda" {
  name              = local.ingress_lambda_log_group
  retention_in_days = 30
  tags              = merge(local.ingress_tags, { Name = local.ingress_lambda_log_group })

  depends_on = [terraform_data.boundary_guard]
}

resource "aws_cloudwatch_log_group" "ingress_api" {
  name              = local.ingress_api_log_group
  retention_in_days = 30
  tags              = merge(local.ingress_tags, { Name = local.ingress_api_log_group })

  depends_on = [terraform_data.boundary_guard]
}

# --- sb12-ingress-lambda: write its own logs, put raw bodies, enqueue sb12-ingest, read the edge keys.
data "aws_iam_policy_document" "ingress_lambda_assume" {
  statement {
    sid     = "LambdaAssumeRole"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }
  }
}

resource "aws_iam_role" "ingress_lambda" {
  name                 = "sb12-ingress-lambda"
  description          = "Execution role of the sb12-ingress Lambda: /sb12/ingress/lambda logs, PutObject on webhook-raw/*, SendMessage on sb12-ingest, GetSecretValue on sb12/ingress/meta-webhook."
  assume_role_policy   = data.aws_iam_policy_document.ingress_lambda_assume.json
  max_session_duration = 3600
  tags                 = merge(local.ingress_tags, { Name = "sb12-ingress-lambda" })

  depends_on = [terraform_data.boundary_guard]
}

# The secret ARN carries a random suffix that exists only after apply, so this policy is reviewed
# after apply (review_plan.py lists it as deferred); every other ARN is built from its name.
data "aws_iam_policy_document" "ingress_lambda" {
  statement {
    sid       = "WriteIngressLogs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["arn:${local.partition}:logs:${local.region}:${local.account_id}:log-group:${local.ingress_lambda_log_group}:log-stream:*"]
  }

  statement {
    sid       = "PutRawWebhooks"
    effect    = "Allow"
    actions   = ["s3:PutObject"]
    resources = [local.webhook_raw_objects]
  }

  statement {
    sid       = "SendIngestMessages"
    effect    = "Allow"
    actions   = ["sqs:SendMessage"]
    resources = [local.ingest_queue_arn]
  }

  statement {
    sid       = "ReadEdgeKeys"
    effect    = "Allow"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.ingress_edge_keys.arn]
  }
}

resource "aws_iam_role_policy" "ingress_lambda" {
  name   = "sb12-ingress-lambda"
  role   = aws_iam_role.ingress_lambda.name
  policy = data.aws_iam_policy_document.ingress_lambda.json
}

# --- Worker ingest consumer (WORKER_INGEST=sqs) reads the raw bodies. No ListBucket: a missing key
# answers 403 AccessDenied, not 404, so the consumer must treat both as a missing object (no delete).
data "aws_iam_policy_document" "worker_task_ingest" {
  statement {
    sid       = "ReadRawWebhooks"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = [local.webhook_raw_objects]
  }
}

resource "aws_iam_role_policy" "worker_task_ingest" {
  name   = "sb12-worker-task-ingest"
  role   = aws_iam_role.worker_task.name
  policy = data.aws_iam_policy_document.worker_task_ingest.json
}

# --- Lambda + HTTP API (only with ingress_lambda_zip). No reserved concurrency: the lab account's
# limit is 10 and cannot be reserved; the per-route throttles bound the request rate instead (header).
resource "aws_lambda_function" "ingress" {
  count = var.ingress_lambda_zip == null ? 0 : 1

  function_name    = "sb12-ingress"
  description      = "Meta webhook ingress (BORD-1110): verify the signature, store the raw body in S3, enqueue sb12-ingest."
  role             = aws_iam_role.ingress_lambda.arn
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  handler          = "handler.handler"
  memory_size      = var.ingress_lambda_memory_mb
  timeout          = 10
  filename         = var.ingress_lambda_zip
  source_code_hash = filebase64sha256(var.ingress_lambda_zip)

  environment {
    variables = {
      INGEST_RAW_BUCKET            = local.webhook_raw_bucket
      INGEST_QUEUE_URL             = aws_sqs_queue.ingest.url
      INGRESS_EDGE_KEYS_SECRET_ARN = aws_secretsmanager_secret.ingress_edge_keys.arn
      INGRESS_MAX_BODY_BYTES       = tostring(var.ingress_max_body_bytes)
    }
  }

  logging_config {
    log_format = "Text"
    log_group  = "/sb12/ingress/lambda"
  }

  tags = merge(local.ingress_tags, { Name = "sb12-ingress" })

  depends_on = [aws_cloudwatch_log_group.ingress_lambda, aws_iam_role_policy.ingress_lambda]
}

resource "aws_apigatewayv2_api" "ingress" {
  count = var.ingress_lambda_zip == null ? 0 : 1

  name          = "sb12-ingress"
  description   = "Meta webhook ingress (BORD-1110): GET|POST /webhooks/meta and /webhooks/whatsapp to the sb12-ingress Lambda. Server to server, no CORS."
  protocol_type = "HTTP"
  tags          = merge(local.ingress_tags, { Name = "sb12-ingress" })

  depends_on = [terraform_data.boundary_guard]
}

resource "aws_apigatewayv2_integration" "ingress" {
  count = var.ingress_lambda_zip == null ? 0 : 1

  api_id                 = aws_apigatewayv2_api.ingress[0].id
  description            = "sb12-ingress Lambda proxy (payload 2.0)."
  integration_type       = "AWS_PROXY"
  integration_method     = "POST"
  integration_uri        = aws_lambda_function.ingress[0].invoke_arn
  payload_format_version = "2.0"
  timeout_milliseconds   = 10000
}

# Only these four routes exist: any other method or path gets 404 from API Gateway itself.
resource "aws_apigatewayv2_route" "ingress" {
  for_each = var.ingress_lambda_zip == null ? toset([]) : local.ingress_route_keys

  api_id    = aws_apigatewayv2_api.ingress[0].id
  route_key = each.value
  target    = "integrations/${aws_apigatewayv2_integration.ingress[0].id}"
}

resource "aws_apigatewayv2_stage" "ingress" {
  count = var.ingress_lambda_zip == null ? 0 : 1

  api_id      = aws_apigatewayv2_api.ingress[0].id
  name        = "$default"
  description = "Auto-deployed default stage. Per-route throttles (4 rates sum to <= 50 rps) protect the shared Lambda concurrency."
  auto_deploy = true

  default_route_settings {
    throttling_rate_limit  = local.ingress_default_route_throttle.rate_limit
    throttling_burst_limit = local.ingress_default_route_throttle.burst_limit
  }

  dynamic "route_settings" {
    for_each = local.ingress_route_throttles
    content {
      route_key              = route_settings.key
      throttling_rate_limit  = route_settings.value.rate_limit
      throttling_burst_limit = route_settings.value.burst_limit
    }
  }

  # JSON access log without the query string ($context.path carries none): hub.verify_token and
  # the w hint never reach the log.
  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.ingress_api.arn
    format = jsonencode({
      requestId          = "$context.requestId"
      requestTime        = "$context.requestTime"
      sourceIp           = "$context.identity.sourceIp"
      routeKey           = "$context.routeKey"
      path               = "$context.path"
      status             = "$context.status"
      responseLength     = "$context.responseLength"
      responseLatency    = "$context.responseLatency"
      integrationStatus  = "$context.integrationStatus"
      integrationLatency = "$context.integrationLatency"
      integrationError   = "$context.integrationErrorMessage"
      error              = "$context.error.message"
    })
  }

  tags = merge(local.ingress_tags, { Name = "sb12-ingress-default" })

  # route_settings naming a route key that does not exist yet fails at apply.
  depends_on = [aws_apigatewayv2_route.ingress]

  lifecycle {
    # Guards the per-route budget against a new route key (the variable checks assume 2 POST + 2 GET).
    precondition {
      condition     = sum([for throttle in values(local.ingress_route_throttles) : throttle.rate_limit]) <= 50 && sum([for throttle in values(local.ingress_route_throttles) : throttle.burst_limit]) <= 100
      error_message = "The ingress route throttles must sum to <= 50 requests/s and <= 100 burst over all routes (HTTP API throttles each route separately)."
    }
  }
}

resource "aws_lambda_permission" "ingress_api" {
  count = var.ingress_lambda_zip == null ? 0 : 1

  statement_id  = "sb12-ingress-api"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.ingress[0].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.ingress[0].execution_arn}/*/*/webhooks/*"
}

# --- Alarms (worker_monitoring.tf style; set worker_alarm_actions to notify).
resource "aws_cloudwatch_metric_alarm" "ingress_lambda_errors" {
  count = var.ingress_lambda_zip == null ? 0 : 1

  alarm_name          = "sb12-ingress-lambda-errors"
  alarm_description   = "sb12-ingress returned function errors (unhandled exception, timeout or out of memory) in 5 minutes. Meta retries; check /sb12/ingress/lambda."
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.ingress[0].function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = var.worker_alarm_actions
  ok_actions          = var.worker_alarm_actions
  tags                = merge(local.ingress_tags, { Name = "sb12-ingress-lambda-errors" })
}

resource "aws_cloudwatch_metric_alarm" "ingress_lambda_throttles" {
  count = var.ingress_lambda_zip == null ? 0 : 1

  alarm_name          = "sb12-ingress-lambda-throttles"
  alarm_description   = "sb12-ingress was throttled (account concurrency exhausted, shared with other Lambdas). Meta retries; consider the production account."
  namespace           = "AWS/Lambda"
  metric_name         = "Throttles"
  dimensions          = { FunctionName = aws_lambda_function.ingress[0].function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = var.worker_alarm_actions
  ok_actions          = var.worker_alarm_actions
  tags                = merge(local.ingress_tags, { Name = "sb12-ingress-lambda-throttles" })
}

resource "aws_cloudwatch_log_metric_filter" "ingress_rejected_signatures" {
  count = var.ingress_lambda_zip == null ? 0 : 1

  name           = "sb12-ingress-rejected-signatures"
  log_group_name = aws_cloudwatch_log_group.ingress_lambda.name
  pattern        = local.ingress_rejected_signature_pattern

  metric_transformation {
    name      = "RejectedSignatures"
    namespace = "sb12/ingress"
    value     = "1"
    unit      = "Count"
  }
}

# Kept, retuned for quiet tenants (review pr-1630 N7): Meta always sends a well-formed signature and
# keeps retrying a failed delivery, so a sustained trickle of bad_signature 401s is the stale-key
# symptom whatever the tenant's volume. A tenant below the rate threshold of
# sb12-ingress-unauthorized-rate (and below the old >= 20 per 5 minutes) still trips this one; a lone
# forged request or a burst shorter than 3 hours does not.
resource "aws_cloudwatch_metric_alarm" "ingress_rejected_signatures" {
  count = var.ingress_lambda_zip == null ? 0 : 1

  alarm_name          = "sb12-ingress-rejected-signatures"
  alarm_description   = "Webhook POSTs with a well-formed signature that matches no edge key in each of 3 consecutive hours: edge key set drift of any tenant, including a quiet one the 401-rate alarm cannot see (Meta keeps retrying), or a sustained forging attempt. Fix the set with the edge-keys CLI."
  namespace           = "sb12/ingress"
  metric_name         = "RejectedSignatures"
  statistic           = "Sum"
  period              = 3600
  evaluation_periods  = 3
  datapoints_to_alarm = 3
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = var.worker_alarm_actions
  ok_actions          = var.worker_alarm_actions
  tags                = merge(local.ingress_tags, { Name = "sb12-ingress-rejected-signatures" })

  depends_on = [aws_cloudwatch_log_metric_filter.ingress_rejected_signatures]
}

# Decision D-3: every 401 (bad, missing or malformed signature) and every accepted delivery, for the
# 401-rate alarm below.
resource "aws_cloudwatch_log_metric_filter" "ingress_unauthorized" {
  count = var.ingress_lambda_zip == null ? 0 : 1

  name           = "sb12-ingress-unauthorized"
  log_group_name = aws_cloudwatch_log_group.ingress_lambda.name
  pattern        = local.ingress_unauthorized_pattern

  metric_transformation {
    name      = "UnauthorizedRequests"
    namespace = "sb12/ingress"
    value     = "1"
    unit      = "Count"
  }
}

resource "aws_cloudwatch_log_metric_filter" "ingress_accepted" {
  count = var.ingress_lambda_zip == null ? 0 : 1

  name           = "sb12-ingress-accepted"
  log_group_name = aws_cloudwatch_log_group.ingress_lambda.name
  pattern        = local.ingress_accepted_pattern

  metric_transformation {
    name      = "AcceptedRequests"
    namespace = "sb12/ingress"
    value     = "1"
    unit      = "Count"
  }
}

# 401 share of the signed POST outcomes in 5 minutes, only when at least
# ingress_unauthorized_rate_alarm_min_requests of them arrived (one forged request in a quiet period
# is 100 % but stays below the volume guard). A metric-math alarm is billed per metric it reads (2).
resource "aws_cloudwatch_metric_alarm" "ingress_unauthorized_rate" {
  count = var.ingress_lambda_zip == null ? 0 : 1

  alarm_name          = "sb12-ingress-unauthorized-rate"
  alarm_description   = "At least ${var.ingress_unauthorized_rate_alarm_percent} % of the signed webhook POSTs in 5 minutes got 401, with at least ${var.ingress_unauthorized_rate_alarm_min_requests} POSTs (401 + accepted): a stale edge key set (the platform app or a large tenant changed its app secret; Meta retries for days) or a forging flood. Fix the set with the edge-keys CLI; quiet tenants: sb12-ingress-rejected-signatures."
  comparison_operator = "GreaterThanOrEqualToThreshold"
  evaluation_periods  = 1
  threshold           = var.ingress_unauthorized_rate_alarm_percent
  treat_missing_data  = "notBreaching"
  alarm_actions       = var.worker_alarm_actions
  ok_actions          = var.worker_alarm_actions
  tags                = merge(local.ingress_tags, { Name = "sb12-ingress-unauthorized-rate" })

  metric_query {
    id = "unauthorized"
    metric {
      namespace   = "sb12/ingress"
      metric_name = "UnauthorizedRequests"
      period      = 300
      stat        = "Sum"
    }
  }

  metric_query {
    id = "accepted"
    metric {
      namespace   = "sb12/ingress"
      metric_name = "AcceptedRequests"
      period      = 300
      stat        = "Sum"
    }
  }

  metric_query {
    id         = "total"
    expression = "FILL(unauthorized, 0) + FILL(accepted, 0)"
    label      = "Signed POSTs (401 + accepted) per 5 minutes"
  }

  metric_query {
    id          = "rate"
    expression  = "IF(total >= ${var.ingress_unauthorized_rate_alarm_min_requests}, 100 * FILL(unauthorized, 0) / total, 0)"
    label       = "401 share of signed POSTs (%)"
    return_data = true
  }

  depends_on = [aws_cloudwatch_log_metric_filter.ingress_unauthorized, aws_cloudwatch_log_metric_filter.ingress_accepted]
}

# Handled failures: the handler logs ingress.error and answers 503 when Secrets Manager, S3 or SQS
# fail (or its config is invalid). The function returns normally, so AWS/Lambda Errors misses them.
resource "aws_cloudwatch_log_metric_filter" "ingress_handled_errors" {
  count = var.ingress_lambda_zip == null ? 0 : 1

  name           = "sb12-ingress-handled-errors"
  log_group_name = aws_cloudwatch_log_group.ingress_lambda.name
  pattern        = local.ingress_handled_error_pattern

  metric_transformation {
    name      = "HandledErrors"
    namespace = "sb12/ingress"
    value     = "1"
    unit      = "Count"
  }
}

resource "aws_cloudwatch_metric_alarm" "ingress_handled_errors" {
  count = var.ingress_lambda_zip == null ? 0 : 1

  alarm_name          = "sb12-ingress-handled-errors"
  alarm_description   = "sb12-ingress answered 503 (ingress.error: Secrets Manager, S3 or SQS failed, or the config is invalid) at least once in 5 minutes. Lambda Errors does not count these. Meta retries; check /sb12/ingress/lambda (stage, errorName). Expected while the edge key secret is still empty."
  namespace           = "sb12/ingress"
  metric_name         = "HandledErrors"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = var.worker_alarm_actions
  ok_actions          = var.worker_alarm_actions
  tags                = merge(local.ingress_tags, { Name = "sb12-ingress-handled-errors" })

  depends_on = [aws_cloudwatch_log_metric_filter.ingress_handled_errors]
}

resource "aws_cloudwatch_log_metric_filter" "worker_ingest_signature_mismatch" {
  name           = "sb12-worker-ingest-signature-mismatch"
  log_group_name = aws_cloudwatch_log_group.worker.name
  pattern        = local.worker_signature_mismatch_pattern

  metric_transformation {
    name      = "IngestSignatureMismatch"
    namespace = "sb12/worker"
    value     = "1"
    unit      = "Count"
  }
}

resource "aws_cloudwatch_metric_alarm" "worker_ingest_signature_mismatch" {
  alarm_name          = "sb12-worker-ingest-signature-mismatch"
  alarm_description   = "The worker ingest consumer dropped a webhook whose signature does not match the tenant's own secret (edge accepted it with another key): cross-tenant attempt or stale tenant secret."
  namespace           = "sb12/worker"
  metric_name         = "IngestSignatureMismatch"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = var.worker_alarm_actions
  ok_actions          = var.worker_alarm_actions
  tags                = merge(local.ingress_tags, { Name = "sb12-worker-ingest-signature-mismatch" })

  depends_on = [aws_cloudwatch_log_metric_filter.worker_ingest_signature_mismatch]
}

output "ingress_api_endpoint" {
  description = "Base URL of the sb12-ingress HTTP API (Meta callback at R2: <endpoint>/webhooks/meta). null without ingress_lambda_zip."
  value       = one(aws_apigatewayv2_api.ingress[*].api_endpoint)
}

output "webhook_raw_bucket" {
  description = "INGEST_RAW_BUCKET for the worker ingest consumer and the ingress Lambda."
  value       = aws_s3_bucket.webhook_raw.bucket
}

output "ingress_edge_keys_secret_arn" {
  description = "INGRESS_EDGE_KEYS_SECRET_ARN (secret container; the value is written out of band)."
  value       = aws_secretsmanager_secret.ingress_edge_keys.arn
}

output "ingress_lambda_name" {
  description = "sb12-ingress Lambda function name. null without ingress_lambda_zip."
  value       = one(aws_lambda_function.ingress[*].function_name)
}
