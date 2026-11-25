# AppSync Events realtime (BORD-1111 A6; ADR impl/adr/rt.md §4.5, §7; PR RT-5b).
#
# Event API sb12-events with one channel namespace, ws (channels /ws/<workspaceId>/<channelKey>):
#   * publish = AWS_IAM only. app/api on Vercel (sb12-vercel-realtime, OIDC, the two Production
#     subjects) and the ECS worker (task role sb12-worker-task) SigV4-sign POST https://<http>/event.
#     Browsers cannot publish.
#   * connect + subscribe = AWS_LAMBDA only. Browsers present a 15-minute ES256 ticket minted by the
#     app; sb12-realtime-authorizer verifies it against realtime_ticket_public_keys and allows exactly
#     the ticket's channel. The ws onSubscribe handler (APPSYNC_JS) re-checks
#     handlerContext.ch == channel path (defence in depth).
#   * no API key, no Cognito/OIDC provider, logging off (no CloudWatch role).
#
# Everything is count-gated by realtime_appsync_enabled (default false): routine plans of this shared
# root read no zip and no handler file and change nothing. The apply PR flips the committed default
# (never a -var: the next routine plan would destroy the slice again).
# Inputs while enabled:
#   * realtime_authorizer_zip: scripts/build_realtime_authorizer.sh output (PR #1641) built from main;
#     pin it in a gitignored realtime.auto.tfvars, as worker.auto.tfvars pins the worker.
#   * realtime_ticket_public_keys: {kid = SPKI PEM}, public keys only. {} (default) = deny everything.
#   * realtime_ws_handlers_file: null = packages/realtime/src/appsync-handlers/ws-namespace.js of this
#     checkout, which lands with PR #1641. Until then a plan passes a copy of that file.
#
# IAM: appsync:EventPublish on apis/<id>/channelNamespace/ws only. No EventConnect (WebSocket
# connect; both publishers use HTTP only) and no EventSubscribe. The namespace ARN holds the
# AWS-assigned API id, so the two publish policies and the Lambda permission's source_arn are known
# only after apply: the create plan defers them, review_appsync_plan.py --mode noop checks them by
# value on every later plan. Gate: scripts/review_appsync_plan.py (wraps review_plan.py).

variable "realtime_appsync_enabled" {
  description = "Create the AppSync Events slice: sb12-events + namespace ws, sb12-realtime-authorizer, sb12-vercel-realtime, sb12-worker-task-realtime. Flip the committed default in the apply PR, never with -var. Needs realtime_authorizer_zip, the ws handler file and vercel_media_access_enabled."
  type        = bool
  default     = false
}

variable "realtime_authorizer_zip" {
  description = "sb12-realtime-authorizer package (index.mjs, handler index.handler) from scripts/build_realtime_authorizer.sh, built from a main commit. Read only while realtime_appsync_enabled = true."
  type        = string
  default     = null

  validation {
    condition     = var.realtime_authorizer_zip == null || (can(regex("\\.zip$", var.realtime_authorizer_zip)) && can(filebase64sha256(var.realtime_authorizer_zip)))
    error_message = "realtime_authorizer_zip must be a readable .zip file."
  }
}

variable "realtime_ticket_public_keys" {
  description = "TICKET_PUBLIC_KEYS of sb12-realtime-authorizer: kid => P-256 SPKI PEM (-----BEGIN PUBLIC KEY-----), at most 10. Public keys only: the private key is the app's REALTIME_TICKET_PRIVATE_KEY (Vercel Production). {} (default) makes the authorizer deny every request."
  type        = map(string)
  default     = {}

  validation {
    condition = length(var.realtime_ticket_public_keys) <= 10 && alltrue([
      for kid, pem in var.realtime_ticket_public_keys :
      can(regex("^[A-Za-z0-9._-]{1,64}$", kid)) &&
      length(pem) <= 1024 &&
      can(regex("^-----BEGIN PUBLIC KEY-----\\n[A-Za-z0-9+/=\\n]+\\n-----END PUBLIC KEY-----\\n?$", pem))
    ])
    error_message = "realtime_ticket_public_keys takes at most 10 entries of kid ([A-Za-z0-9._-]{1,64}) => SPKI PEM public key. Never a private key."
  }
}

variable "realtime_ws_handlers_file" {
  description = "APPSYNC_JS code of the ws namespace (onSubscribe). null (default) = packages/realtime/src/appsync-handlers/ws-namespace.js of this checkout (PR #1641). Set it only to plan before that file is on main."
  type        = string
  default     = null

  validation {
    condition     = var.realtime_ws_handlers_file == null || (can(regex("\\.js$", var.realtime_ws_handlers_file)) && can(file(var.realtime_ws_handlers_file)))
    error_message = "realtime_ws_handlers_file must be a readable .js file."
  }
}

locals {
  realtime_count = var.realtime_appsync_enabled ? 1 : 0
  realtime_tags  = { Issue = "BORD-1111" }

  realtime_authorizer_name      = "sb12-realtime-authorizer"
  realtime_authorizer_log_group = "/sb12/realtime-authorizer"
  # Built from the name so the API's authorizer_uri is known at plan time (the API depends on it).
  realtime_authorizer_arn   = "arn:${local.partition}:lambda:${local.region}:${local.account_id}:function:${local.realtime_authorizer_name}"
  realtime_ws_handlers_file = coalesce(var.realtime_ws_handlers_file, "${path.module}/../../../packages/realtime/src/appsync-handlers/ws-namespace.js")
  # A compact JWS (REALTIME_TICKET_COMPACT_PATTERN in packages/realtime/src/ticket/ticket.ts), with
  # the optional "Bearer " prefix the authorizer strips. Other tokens never invoke the Lambda.
  realtime_ticket_pattern = "^(Bearer )?[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$"
  # Same exact Production subjects as sb12-vercel-media (vercel_media_access.tf): both projects
  # publish (app: ticket + relay, api: relay). Previews get AccessDenied from STS.
  realtime_vercel_subjects = local.vercel_media_subjects
}

# --- Authorizer: role (own logs only), log group, function, AppSync invoke permission.
resource "aws_cloudwatch_log_group" "realtime_authorizer" {
  count = local.realtime_count

  name              = local.realtime_authorizer_log_group
  retention_in_days = 14
  tags              = merge(local.realtime_tags, { Name = local.realtime_authorizer_log_group })

  depends_on = [terraform_data.boundary_guard]
}

data "aws_iam_policy_document" "realtime_authorizer_assume" {
  count = local.realtime_count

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

resource "aws_iam_role" "realtime_authorizer" {
  count = local.realtime_count

  name                 = local.realtime_authorizer_name
  description          = "Execution role of the sb12-realtime-authorizer Lambda: writes /sb12/realtime-authorizer logs, nothing else."
  assume_role_policy   = data.aws_iam_policy_document.realtime_authorizer_assume[0].json
  max_session_duration = 3600
  tags                 = merge(local.realtime_tags, { Name = local.realtime_authorizer_name })

  depends_on = [terraform_data.boundary_guard]
}

data "aws_iam_policy_document" "realtime_authorizer" {
  count = local.realtime_count

  statement {
    sid       = "WriteAuthorizerLogs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["arn:${local.partition}:logs:${local.region}:${local.account_id}:log-group:${local.realtime_authorizer_log_group}:log-stream:*"]
  }
}

resource "aws_iam_role_policy" "realtime_authorizer" {
  count = local.realtime_count

  name   = local.realtime_authorizer_name
  role   = aws_iam_role.realtime_authorizer[0].name
  policy = data.aws_iam_policy_document.realtime_authorizer[0].json
}

# No reserved concurrency: the lab account's limit is 10 and cannot be reserved (shared with the
# ingress and Cognito Lambdas). The API caches allows for up to 300 s per channel + operation + token.
resource "aws_lambda_function" "realtime_authorizer" {
  count = local.realtime_count

  function_name    = local.realtime_authorizer_name
  description      = "AppSync Events authorizer of sb12-events (BORD-1111): verifies the app-minted ES256 ticket, allows exactly its channel."
  role             = aws_iam_role.realtime_authorizer[0].arn
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  memory_size      = 128
  timeout          = 3
  filename         = var.realtime_authorizer_zip
  source_code_hash = filebase64sha256(var.realtime_authorizer_zip)

  environment {
    variables = {
      TICKET_PUBLIC_KEYS = jsonencode(var.realtime_ticket_public_keys)
    }
  }

  logging_config {
    log_format = "Text"
    log_group  = local.realtime_authorizer_log_group
  }

  tags = merge(local.realtime_tags, { Name = local.realtime_authorizer_name })

  lifecycle {
    precondition {
      condition     = var.realtime_authorizer_zip != null
      error_message = "realtime_appsync_enabled = true needs realtime_authorizer_zip (scripts/build_realtime_authorizer.sh, built from main)."
    }
  }

  depends_on = [aws_cloudwatch_log_group.realtime_authorizer, aws_iam_role_policy.realtime_authorizer]
}

# --- Event API and the ws namespace.
resource "aws_appsync_api" "events" {
  count = local.realtime_count

  name = "sb12-events"

  event_config {
    auth_provider {
      auth_type = "AWS_IAM"
    }

    auth_provider {
      auth_type = "AWS_LAMBDA"

      lambda_authorizer_config {
        authorizer_uri                   = local.realtime_authorizer_arn
        authorizer_result_ttl_in_seconds = 300
        identity_validation_expression   = local.realtime_ticket_pattern
      }
    }

    connection_auth_mode {
      auth_type = "AWS_LAMBDA"
    }

    default_publish_auth_mode {
      auth_type = "AWS_IAM"
    }

    default_subscribe_auth_mode {
      auth_type = "AWS_LAMBDA"
    }
  }

  tags = merge(local.realtime_tags, { Name = "sb12-events" })

  depends_on = [aws_lambda_function.realtime_authorizer]
}

resource "aws_lambda_permission" "realtime_authorizer_appsync" {
  count = local.realtime_count

  statement_id   = "sb12-events-authorizer"
  action         = "lambda:InvokeFunction"
  function_name  = aws_lambda_function.realtime_authorizer[0].function_name
  principal      = "appsync.amazonaws.com"
  source_arn     = aws_appsync_api.events[0].api_arn
  source_account = local.account_id
}

resource "aws_appsync_channel_namespace" "ws" {
  count = local.realtime_count

  api_id        = aws_appsync_api.events[0].api_id
  name          = "ws"
  code_handlers = file(local.realtime_ws_handlers_file)

  publish_auth_mode {
    auth_type = "AWS_IAM"
  }

  subscribe_auth_mode {
    auth_type = "AWS_LAMBDA"
  }

  tags = merge(local.realtime_tags, { Name = "sb12-events-ws" })

  lifecycle {
    precondition {
      condition     = fileexists(local.realtime_ws_handlers_file)
      error_message = "The ws handler file is missing: packages/realtime/src/appsync-handlers/ws-namespace.js lands with PR #1641; before that, set realtime_ws_handlers_file to a copy."
    }
  }
}

# --- Publishers: Vercel (OIDC) and the worker task role, EventPublish on the ws namespace only.
data "aws_iam_policy_document" "vercel_realtime_assume" {
  count = local.realtime_count

  statement {
    sid     = "VercelProductionWebIdentity"
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [local.vercel_oidc_provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.vercel_oidc_host}:aud"
      values   = [local.vercel_oidc_audience]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.vercel_oidc_host}:sub"
      values   = local.realtime_vercel_subjects
    }
  }
}

resource "aws_iam_role" "vercel_realtime" {
  count = local.realtime_count

  name        = "sb12-vercel-realtime"
  description = "Vercel switchbord-app and switchbord-api (Production) via OIDC: appsync:EventPublish on the sb12-events ws namespace only."
  # The publisher requests 3600 s sessions (REALTIME_ROLE_SESSION_SECONDS, packages/realtime/src/server).
  assume_role_policy   = data.aws_iam_policy_document.vercel_realtime_assume[0].json
  max_session_duration = 3600
  tags                 = merge(local.realtime_tags, { Name = "sb12-vercel-realtime" })

  lifecycle {
    precondition {
      condition     = var.vercel_media_access_enabled
      error_message = "sb12-vercel-realtime trusts the Vercel OIDC provider, which exists only while vercel_media_access_enabled = true."
    }
  }

  depends_on = [aws_iam_openid_connect_provider.vercel]
}

data "aws_iam_policy_document" "realtime_publish" {
  count = local.realtime_count

  statement {
    sid       = "PublishWsNamespace"
    effect    = "Allow"
    actions   = ["appsync:EventPublish"]
    resources = [aws_appsync_channel_namespace.ws[0].channel_namespace_arn]
  }
}

resource "aws_iam_role_policy" "vercel_realtime" {
  count = local.realtime_count

  name   = "sb12-vercel-realtime"
  role   = aws_iam_role.vercel_realtime[0].name
  policy = data.aws_iam_policy_document.realtime_publish[0].json
}

resource "aws_iam_role_policy" "worker_task_realtime" {
  count = local.realtime_count

  name   = "sb12-worker-task-realtime"
  role   = aws_iam_role.worker_task.name
  policy = data.aws_iam_policy_document.realtime_publish[0].json
}

# --- Outputs (null while realtime_appsync_enabled = false). Map them to the ADR §6 env names.
locals {
  realtime_dns_hosts = try(values(aws_appsync_api.events[0].dns), [])
}

output "realtime_appsync_api_id" {
  description = "sb12-events API id. null while realtime_appsync_enabled = false."
  value       = one(aws_appsync_api.events[*].api_id)
}

output "realtime_appsync_api_arn" {
  description = "sb12-events API ARN (the authorizer permission's source_arn). null while realtime_appsync_enabled = false."
  value       = one(aws_appsync_api.events[*].api_arn)
}

output "realtime_appsync_http_domain" {
  description = "REALTIME_APPSYNC_HTTP_DOMAIN (app, api, worker): publish to https://<domain>/event. null while realtime_appsync_enabled = false."
  value       = try(one([for host in local.realtime_dns_hosts : host if strcontains(host, ".appsync-api.")]), null)
}

output "realtime_appsync_realtime_domain" {
  description = "REALTIME_APPSYNC_REALTIME_DOMAIN (app, api, worker; CSP connect-src): wss://<domain>/event/realtime. null while realtime_appsync_enabled = false."
  value       = try(one([for host in local.realtime_dns_hosts : host if strcontains(host, ".appsync-realtime-api.")]), null)
}

output "vercel_realtime_role_arn" {
  description = "REALTIME_AWS_ROLE_ARN for switchbord-app and switchbord-api (Production). null while realtime_appsync_enabled = false."
  value       = one(aws_iam_role.vercel_realtime[*].arn)
}
