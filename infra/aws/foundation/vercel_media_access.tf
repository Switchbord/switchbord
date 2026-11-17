# Vercel OIDC federation for private media access (BORD-1109, v1.2 A4).
#
# switchbord-app and switchbord-api, Production deployments only, exchange the Vercel OIDC
# token of each function invocation for a short-lived session on sb12-vercel-media
# (sts:AssumeRoleWithWebIdentity). There is no IAM user and no static key. The session may
# read, write and delete objects in the media bucket, and nothing else. IAM only: global, free,
# no regional resource. The slice is self-contained (variables and outputs live here).
#
# Facts (Vercel REST API, read-only, 2026-11-17): team slug "switchbord"; both projects have
# OIDC federation enabled with issuer mode "team". Token format (vercel.com/docs/oidc/reference):
#   iss = https://oidc.vercel.com/<team slug>   (team issuer mode)
#   aud = https://vercel.com/<team slug>        (default audience)
#   sub = owner:<team slug>:project:<project name>:environment:<environment>
# Renaming the team or a project changes the claims: add the new values here first.
# review_plan.py fails any web-identity trust whose aud/sub conditions are not exact
# (StringEquals, no wildcard, no policy variable), whose issuer is not allowlisted, or whose
# subjects are not in its ALLOWED_OIDC_SUBJECTS (these two Production subjects): change both
# together, through review.

variable "vercel_media_access_enabled" {
  description = "Create the Vercel OIDC provider and the sb12-vercel-media role (IAM only, no cost). false deletes both; review_plan.py then needs --allow-vercel-media-delete."
  type        = bool
  default     = true
}

variable "vercel_media_role_max_session_seconds" {
  description = "max_session_duration of sb12-vercel-media. Presigned URLs die with the session that signed them, so it must cover STORAGE_AWS_ROLE_SESSION_SECONDS on app/api (code default 7200), which must exceed the longest presign TTL (STORAGE_PROVIDER_URL_TTL_SECONDS, default 3600) by at least 900 s."
  type        = number
  default     = 7200

  validation {
    condition = (
      var.vercel_media_role_max_session_seconds >= 3600 &&
      var.vercel_media_role_max_session_seconds <= 43200 &&
      floor(var.vercel_media_role_max_session_seconds) == var.vercel_media_role_max_session_seconds
    )
    error_message = "vercel_media_role_max_session_seconds must be a whole number of seconds between 3600 and 43200."
  }
}

locals {
  vercel_team_slug = "switchbord"
  # Vercel project names whose Production deployments may assume the role.
  vercel_media_projects = ["switchbord-api", "switchbord-app"]

  vercel_oidc_host     = "oidc.vercel.com/${local.vercel_team_slug}"
  vercel_oidc_audience = "https://vercel.com/${local.vercel_team_slug}"
  # Built from its parts instead of the provider resource's arn, so the trust policy is known
  # at plan time and review_plan.py can check it. IAM derives the ARN from the URL.
  vercel_oidc_provider_arn = "arn:${local.partition}:iam::${local.account_id}:oidc-provider/${local.vercel_oidc_host}"
  vercel_media_subjects = [
    for project in local.vercel_media_projects :
    "owner:${local.vercel_team_slug}:project:${project}:environment:production"
  ]
}

resource "aws_iam_openid_connect_provider" "vercel" {
  count = var.vercel_media_access_enabled ? 1 : 0

  url            = "https://${local.vercel_oidc_host}"
  client_id_list = [local.vercel_oidc_audience]
  # No thumbprint_list: IAM validates the issuer's TLS certificate against its trusted root CAs.
  tags = { Name = "sb12-vercel-oidc" }

  depends_on = [terraform_data.boundary_guard]
}

data "aws_iam_policy_document" "vercel_media_assume" {
  statement {
    sid     = "VercelProductionWebIdentity"
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [local.vercel_oidc_provider_arn]
    }

    # Exact matches only: the team audience and the two Production subjects. Preview and
    # development deployments, other projects and other teams get AccessDenied from STS.
    condition {
      test     = "StringEquals"
      variable = "${local.vercel_oidc_host}:aud"
      values   = [local.vercel_oidc_audience]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.vercel_oidc_host}:sub"
      values   = local.vercel_media_subjects
    }
  }
}

resource "aws_iam_role" "vercel_media" {
  count = var.vercel_media_access_enabled ? 1 : 0

  name                 = "sb12-vercel-media"
  description          = "Vercel switchbord-app and switchbord-api (Production) via OIDC: object read/write/delete on the sb12 media bucket only."
  assume_role_policy   = data.aws_iam_policy_document.vercel_media_assume.json
  max_session_duration = var.vercel_media_role_max_session_seconds
  tags                 = { Name = "sb12-vercel-media" }

  depends_on = [aws_iam_openid_connect_provider.vercel]
}

# Objects only. No s3:ListBucket: app and api never list (listFiles has no caller there), and
# no code tells a missing key (404 NoSuchKey) from 403 AccessDenied; both reach the same error
# path. Without it, a missing key answers 403 instead of 404, so the role cannot probe which
# keys exist. SSE-S3 needs no KMS permission. The worker keeps List on its own task role.
# Prefix scoping (review N3) is a follow-up: app/api also write contact-imports/, and the
# logical bucket names are env-overridable (STORAGE_BUCKET_MEDIA/_ASSETS/_ATTACHMENTS), so the
# complete prefix list cannot be proven from the code alone.
data "aws_iam_policy_document" "vercel_media" {
  statement {
    sid       = "MediaObjects"
    effect    = "Allow"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${local.bucket_arns["media"]}/*"]
  }
}

resource "aws_iam_role_policy" "vercel_media" {
  count = var.vercel_media_access_enabled ? 1 : 0

  name   = "sb12-vercel-media"
  role   = aws_iam_role.vercel_media[0].name
  policy = data.aws_iam_policy_document.vercel_media.json
}

output "vercel_media_role_arn" {
  description = "STORAGE_AWS_ROLE_ARN for switchbord-app and switchbord-api (Production). null while vercel_media_access_enabled = false."
  value       = one(aws_iam_role.vercel_media[*].arn)
}

output "vercel_oidc_provider_arn" {
  description = "IAM OIDC provider for https://oidc.vercel.com/<team slug>. null while vercel_media_access_enabled = false."
  value       = one(aws_iam_openid_connect_provider.vercel[*].arn)
}
