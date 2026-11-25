# SQS doorbell lanes and the webhook ingest queue (BORD-1091 / BORD-1110, ADR q Appendix A).
#
# Contract C3: outbox_jobs stays the durable source of truth. After an enqueue commits, the producer
# (app, api, worker) sends a small doorbell {jobId, kind, lane, workspaceId, enqueuedAt} to the lane's
# queue, and the worker long-polls the four lanes (WaitTimeSeconds 20) instead of polling the
# database. A lost doorbell costs at most one safety sweep (WORKER_SWEEP_INTERVAL_MS). sb12-ingest
# carries {s3Key, sha256, receivedAt, phoneNumberId} from the ingress Lambda (ingress.tf) to the
# worker. Every queue uses SSE-SQS (no KMS key, no KMS permission) and has its own DLQ.
#
# Inert until the env flags are set (OUTBOX_DOORBELL=sqs, WORKER_DISPATCH=sqs, WORKER_INGEST=sqs;
# defaults off/poll/off). Names are a contract for @repo/queue, the worker and the Lambda. Every ARN
# in a policy is built from its name, so review_plan.py checks the policies at plan time. Self-contained:
# variables and outputs live here. Consumer env and runbook: ../QUEUE-INGRESS.md.

variable "outbox_doorbell_vercel_access_enabled" {
  description = "Create sb12-vercel-outbox (Vercel OIDC, Production of switchbord-app/-api: sqs:SendMessage on the four doorbell queues). Needs vercel_media_access_enabled (same OIDC provider and trust). IAM only, no cost."
  type        = bool
  default     = true
}

locals {
  doorbell_lanes = toset(["realtime", "status", "bulk", "ai"])

  doorbell_queue_names = { for lane in local.doorbell_lanes : lane => "sb12-doorbell-${lane}" }
  doorbell_dlq_names   = { for lane in local.doorbell_lanes : lane => "sb12-doorbell-${lane}-dlq" }
  ingest_queue_name    = "sb12-ingest"
  ingest_dlq_name      = "sb12-ingest-dlq"

  sqs_arn_prefix      = "arn:${local.partition}:sqs:${local.region}:${local.account_id}"
  doorbell_queue_arns = { for lane, name in local.doorbell_queue_names : lane => "${local.sqs_arn_prefix}:${name}" }
  doorbell_dlq_arns   = { for lane, name in local.doorbell_dlq_names : lane => "${local.sqs_arn_prefix}:${name}" }
  ingest_queue_arn    = "${local.sqs_arn_prefix}:${local.ingest_queue_name}"
  ingest_dlq_arn      = "${local.sqs_arn_prefix}:${local.ingest_dlq_name}"

  # OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE (@repo/queue resolveDoorbellQueueUrl).
  outbox_doorbell_queue_url_template = "https://sqs.${local.region}.amazonaws.com/${local.account_id}/sb12-doorbell-{lane}"

  queue_tags = { Issue = "BORD-1110" }
}

# --- Doorbell lanes: a doorbell older than an hour is stale (the safety sweep has picked the job up).
resource "aws_sqs_queue" "doorbell_dlq" {
  for_each = local.doorbell_dlq_names

  name                      = each.value
  message_retention_seconds = 345600 # 4 days, longer than the source queue
  sqs_managed_sse_enabled   = true
  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [local.doorbell_queue_arns[each.key]]
  })
  tags = merge(local.queue_tags, { Name = each.value, Lane = each.key })

  depends_on = [terraform_data.boundary_guard]
}

resource "aws_sqs_queue" "doorbell" {
  for_each = local.doorbell_queue_names

  name                       = each.value
  visibility_timeout_seconds = 30
  message_retention_seconds  = 3600
  receive_wait_time_seconds  = 20
  sqs_managed_sse_enabled    = true
  redrive_policy = jsonencode({
    deadLetterTargetArn = local.doorbell_dlq_arns[each.key]
    maxReceiveCount     = 5
  })
  tags = merge(local.queue_tags, { Name = each.value, Lane = each.key })

  # The redrive target is built from its name (known at plan time); the DLQ must exist first.
  depends_on = [aws_sqs_queue.doorbell_dlq]
}

# --- Ingest: raw Meta webhooks waiting for the worker (14 days = SQS maximum; the body stays in S3).
resource "aws_sqs_queue" "ingest_dlq" {
  name                      = local.ingest_dlq_name
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [local.ingest_queue_arn]
  })
  tags = merge(local.queue_tags, { Name = local.ingest_dlq_name })

  depends_on = [terraform_data.boundary_guard]
}

resource "aws_sqs_queue" "ingest" {
  name                       = local.ingest_queue_name
  visibility_timeout_seconds = 120
  message_retention_seconds  = 1209600
  receive_wait_time_seconds  = 20
  sqs_managed_sse_enabled    = true
  redrive_policy = jsonencode({
    deadLetterTargetArn = local.ingest_dlq_arn
    maxReceiveCount     = 5
  })
  tags = merge(local.queue_tags, { Name = local.ingest_queue_name })

  depends_on = [aws_sqs_queue.ingest_dlq]
}

# --- Worker task role: consume all five queues, ring doorbells (DeleteMessageBatch, SendMessageBatch
# and ChangeMessageVisibilityBatch are authorised by their single-message actions).
data "aws_iam_policy_document" "worker_task_queue" {
  statement {
    sid    = "ConsumeDoorbellAndIngestQueues"
    effect = "Allow"
    actions = [
      "sqs:ChangeMessageVisibility",
      "sqs:DeleteMessage",
      "sqs:GetQueueAttributes",
      "sqs:ReceiveMessage",
    ]
    resources = concat([for lane in sort(tolist(local.doorbell_lanes)) : local.doorbell_queue_arns[lane]], [local.ingest_queue_arn])
  }

  statement {
    sid       = "RingDoorbells"
    effect    = "Allow"
    actions   = ["sqs:SendMessage"]
    resources = [for lane in sort(tolist(local.doorbell_lanes)) : local.doorbell_queue_arns[lane]]
  }
}

resource "aws_iam_role_policy" "worker_task_queue" {
  name   = "sb12-worker-task-queue"
  role   = aws_iam_role.worker_task.name
  policy = data.aws_iam_policy_document.worker_task_queue.json
}

# --- Vercel (Production of switchbord-app and switchbord-api) rings doorbells after commit. Same
# OIDC provider and exact trust as sb12-vercel-media (vercel_media_access.tf); review_plan.py checks it.
data "aws_iam_policy_document" "vercel_outbox" {
  statement {
    sid       = "RingDoorbells"
    effect    = "Allow"
    actions   = ["sqs:SendMessage"]
    resources = [for lane in sort(tolist(local.doorbell_lanes)) : local.doorbell_queue_arns[lane]]
  }
}

resource "aws_iam_role" "vercel_outbox" {
  count = var.vercel_media_access_enabled && var.outbox_doorbell_vercel_access_enabled ? 1 : 0

  name                 = "sb12-vercel-outbox"
  description          = "Vercel switchbord-app and switchbord-api (Production) via OIDC: sqs:SendMessage on the four sb12 doorbell queues only."
  assume_role_policy   = data.aws_iam_policy_document.vercel_media_assume.json
  max_session_duration = 3600
  tags                 = merge(local.queue_tags, { Name = "sb12-vercel-outbox" })

  depends_on = [aws_iam_openid_connect_provider.vercel]
}

resource "aws_iam_role_policy" "vercel_outbox" {
  count = var.vercel_media_access_enabled && var.outbox_doorbell_vercel_access_enabled ? 1 : 0

  name   = "sb12-vercel-outbox"
  role   = aws_iam_role.vercel_outbox[0].name
  policy = data.aws_iam_policy_document.vercel_outbox.json
}

# --- Alarms (worker_monitoring.tf style; no SNS topic is created: set worker_alarm_actions).
# AWS/SQS publishes every 5 minutes and stops for queues idle > 6 h, even when they still hold
# messages. DLQ-depth alarms therefore ignore missing data (keep the last state: a DLQ that still holds
# messages stays in ALARM, review pr-1630 N4); the oldest-age alarms treat it as not breaching (an idle
# source queue has nothing waiting).
resource "aws_cloudwatch_metric_alarm" "doorbell_dlq_depth" {
  for_each = local.doorbell_dlq_names

  alarm_name          = "${each.value}-depth"
  alarm_description   = "Doorbells of lane ${each.key} reached ${each.value} (5 failed receives). The job itself stays in outbox_jobs; the safety sweep still claims it. Inspect, then purge or redrive."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = each.value }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  treat_missing_data  = "ignore"
  alarm_actions       = var.worker_alarm_actions
  ok_actions          = var.worker_alarm_actions
  tags                = merge(local.queue_tags, { Name = "${each.value}-depth" })

  depends_on = [aws_sqs_queue.doorbell_dlq]
}

resource "aws_cloudwatch_metric_alarm" "ingest_dlq_depth" {
  alarm_name          = "${local.ingest_dlq_name}-depth"
  alarm_description   = "Ingest messages reached ${local.ingest_dlq_name} (5 failed receives: missing object, hash mismatch or a transient error). The raw body stays in S3; redrive after the fix."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = local.ingest_dlq_name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  treat_missing_data  = "ignore"
  alarm_actions       = var.worker_alarm_actions
  ok_actions          = var.worker_alarm_actions
  tags                = merge(local.queue_tags, { Name = "${local.ingest_dlq_name}-depth" })

  depends_on = [aws_sqs_queue.ingest_dlq]
}

resource "aws_cloudwatch_metric_alarm" "doorbell_oldest_age" {
  for_each = local.doorbell_queue_names

  alarm_name          = "${each.value}-oldest-age"
  alarm_description   = "The oldest doorbell in ${each.value} waited more than 120 s: no worker in WORKER_DISPATCH=sqs is receiving lane ${each.key} (expected while only producers have OUTBOX_DOORBELL=sqs)."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateAgeOfOldestMessage"
  dimensions          = { QueueName = each.value }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 120
  treat_missing_data  = "notBreaching"
  alarm_actions       = var.worker_alarm_actions
  ok_actions          = var.worker_alarm_actions
  tags                = merge(local.queue_tags, { Name = "${each.value}-oldest-age" })

  depends_on = [aws_sqs_queue.doorbell]
}

resource "aws_cloudwatch_metric_alarm" "ingest_oldest_age" {
  alarm_name          = "${local.ingest_queue_name}-oldest-age"
  alarm_description   = "The oldest message in ${local.ingest_queue_name} waited more than 300 s for two 5-minute periods: the worker ingest consumer (WORKER_INGEST=sqs) is down or behind."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateAgeOfOldestMessage"
  dimensions          = { QueueName = local.ingest_queue_name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 2
  datapoints_to_alarm = 2
  comparison_operator = "GreaterThanThreshold"
  threshold           = 300
  treat_missing_data  = "notBreaching"
  alarm_actions       = var.worker_alarm_actions
  ok_actions          = var.worker_alarm_actions
  tags                = merge(local.queue_tags, { Name = "${local.ingest_queue_name}-oldest-age" })

  depends_on = [aws_sqs_queue.ingest]
}

output "outbox_doorbell_queue_url_template" {
  description = "OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE for app, api and worker ({lane} = realtime|status|bulk|ai)."
  value       = local.outbox_doorbell_queue_url_template
}

output "outbox_doorbell_queue_urls" {
  description = "Doorbell queue URL per lane, as SQS reports it (must equal the template with {lane} replaced)."
  value       = { for lane, queue in aws_sqs_queue.doorbell : lane => queue.url }
}

output "ingest_queue_url" {
  description = "INGEST_QUEUE_URL for the worker ingest consumer (WORKER_INGEST=sqs) and the ingress Lambda."
  value       = aws_sqs_queue.ingest.url
}

output "ingest_queue_arn" {
  description = "ARN of sb12-ingest."
  value       = aws_sqs_queue.ingest.arn
}

output "vercel_outbox_role_arn" {
  description = "OUTBOX_DOORBELL_AWS_ROLE_ARN for switchbord-app and switchbord-api (Production only). null while disabled."
  value       = one(aws_iam_role.vercel_outbox[*].arn)
}
