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
# Concurrency: the stage throttle (rate 50, burst 100) bounds the Lambda at about 8 concurrent
# executions (150 ms each), under the lab account's 10 (shared with other Lambdas; nothing reserved).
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

variable "ingress_throttle_rate_limit" {
  description = "Steady requests per second of the sb12-ingress $default stage. Keeps the Lambda under the account concurrency (10 in the lab); excess requests get 429 and Meta retries."
  type        = number
  default     = 50

  validation {
    condition     = var.ingress_throttle_rate_limit >= 0 && var.ingress_throttle_rate_limit <= 1000
    error_message = "ingress_throttle_rate_limit must be between 0 and 1000."
  }
}

variable "ingress_throttle_burst_limit" {
  description = "Burst requests of the sb12-ingress $default stage."
  type        = number
  default     = 100

  validation {
    condition     = var.ingress_throttle_burst_limit >= 0 && var.ingress_throttle_burst_limit <= 2000 && floor(var.ingress_throttle_burst_limit) == var.ingress_throttle_burst_limit
    error_message = "ingress_throttle_burst_limit must be a whole number between 0 and 2000."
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

variable "webhook_raw_expiration_days" {
  description = "Days after which current raw webhook objects expire (then removed 7 days later as noncurrent versions). 0 (default) keeps them: retention is an open owner decision (ADR q §12)."
  type        = number
  default     = 0

  validation {
    condition     = var.webhook_raw_expiration_days >= 0 && floor(var.webhook_raw_expiration_days) == var.webhook_raw_expiration_days
    error_message = "webhook_raw_expiration_days must be a whole number of days, 0 = keep."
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

  # ADR q Appendix B: one JSON object per log line, literal-term filters.
  ingress_rejected_signature_pattern = "\"\\\"event\\\":\\\"ingress.rejected\\\"\" \"\\\"reason\\\":\\\"bad_signature\\\"\""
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

  rule {
    id     = "abort-incomplete-multipart-1d"
    status = "Enabled"
    filter {}

    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }

  # Keys are content hashes, so an overwrite is a byte-identical Meta retry: the noncurrent copy can go.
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
    for_each = var.webhook_raw_expiration_days > 0 ? [var.webhook_raw_expiration_days] : []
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
# limit is 10 and cannot be reserved; the stage throttle bounds it instead.
resource "aws_lambda_function" "ingress" {
  count = var.ingress_lambda_zip == null ? 0 : 1

  function_name    = "sb12-ingress"
  description      = "Meta webhook ingress (BORD-1110): verify the signature, store the raw body in S3, enqueue sb12-ingest."
  role             = aws_iam_role.ingress_lambda.arn
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  handler          = "handler.handler"
  memory_size      = 256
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
  description = "Auto-deployed default stage, throttled to protect the shared Lambda concurrency."
  auto_deploy = true

  default_route_settings {
    throttling_rate_limit  = var.ingress_throttle_rate_limit
    throttling_burst_limit = var.ingress_throttle_burst_limit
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

resource "aws_cloudwatch_metric_alarm" "ingress_rejected_signatures" {
  count = var.ingress_lambda_zip == null ? 0 : 1

  alarm_name          = "sb12-ingress-rejected-signatures"
  alarm_description   = "At least 20 webhook POSTs with a bad signature in 5 minutes: edge key set drift (a tenant changed its app secret) or a forging attempt."
  namespace           = "sb12/ingress"
  metric_name         = "RejectedSignatures"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 20
  treat_missing_data  = "notBreaching"
  alarm_actions       = var.worker_alarm_actions
  ok_actions          = var.worker_alarm_actions
  tags                = merge(local.ingress_tags, { Name = "sb12-ingress-rejected-signatures" })

  depends_on = [aws_cloudwatch_log_metric_filter.ingress_rejected_signatures]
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
