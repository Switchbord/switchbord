# Cognito sign-in for AUTH_BACKEND=cognito (BORD-1112, v1.2 A7). Design: ADR impl/adr/auth.md
# sections 3.2 (pool and client), 3.6 (triggers), 3.7 (identity endpoint secret) and 6 (cost).
#
# What this creates, in eu-south-1 only:
#   * user pool sb12-users, Essentials tier. Email usernames (case-insensitive), email codes,
#     recovery by verified email only, and a changed email must be verified before it replaces
#     the old one. custom:uid holds the existing auth.users.id (contract C1). It is immutable,
#     so it can only be set when the user is created, by the migration trigger or by our server
#     in SignUp;
#   * app client sb12-app. It is confidential: the secret lives only in the server env. It has
#     USER_PASSWORD_AUTH and REFRESH_TOKEN_AUTH only, and no OAuth flows, callback URLs, domain
#     or hosted UI. A Cognito domain would need us-east-1 ACM, which the SCP denies;
#   * one Lambda, sb12-cognito-triggers (apps/cognito-triggers: Node 22, arm64, 256 MB, 5 s, the
#     Cognito trigger limit). It handles five triggers: user migration, pre sign-up, post
#     confirmation, custom message and pre token generation V2_0. It also gets its role, its log
#     group and an empty secret container, sb12/cognito/identity, for the identity endpoint's HMAC
#     secret. That value is written out of band, never through Terraform;
#   * role sb12-vercel-cognito-admin for the Admin* calls of switchbord-app. Production only. It
#     uses the Vercel OIDC provider of vercel_media_access.tf;
#   * optional: an SES domain identity (cognito_ses_identity_domain, default off), and DEVELOPER
#     email (cognito_ses_identity_arn + cognito_email_from, default off).
# There is no domain, no identity provider, no SMS and no reserved concurrency: the lab account
# has 10 Lambda executions in total and cannot reserve any. Nothing here touches or references
# the cancelled sb2-staging pool.
#
# App behaviour does not change. The app talks to this pool only with AUTH_BACKEND=cognito and the
# COGNITO_* env (ADR section 5). The controller sets those out of band.
#
# The trigger package is pinned by hash (cognito_triggers_zip_sha256_base64), so no plan of this
# root reads the zip and every workstream can plan it without building apps/cognito-triggers.
# The provider reads the file at `filename` only at apply, when it uploads it.
#
# Plan and review (never apply an unreviewed plan):
#   1. terraform plan -input=false -out=$E/cognito.tfplan, from infra/aws/foundation, with the
#      running worker_* values pinned (worker.auto.tfvars). No zip is needed.
#   2. terraform show -json $E/cognito.tfplan > $E/cognito-plan.json
#   3. python3 ../scripts/review_cognito_plan.py $E/cognito-plan.json --expect-zip-sha256 <hex>
# Apply from the same tree, right after `pnpm --filter cognito-triggers build` there and step 3
# again with `--zip ../../../apps/cognito-triggers/dist/cognito-triggers.zip`: it fails unless
# the built file's sha256 is the pin and the plan's source_code_hash. When apps/cognito-triggers
# changes, re-pin in a reviewed commit (the build prints the sha256), never with -var.
#
# The client secret is in the Terraform state (the provider stores it as a sensitive attribute).
# Once applied, `terraform show -json` prints it in plain text for every plan of this root. Keep
# plan JSON files 0600, outside git, and delete them after review. Read the secret for the
# Vercel env with `aws cognito-idp describe-user-pool-client`, never from Terraform output.
#
# Settings that differ from the defaults (R1 on a preview: cognito_site_url and
# cognito_identity_endpoint) go into a gitignored cognito.auto.tfvars, the same way as
# worker.auto.tfvars. A -var lasts one plan, and the next routine plan of this root reverts it.

variable "cognito_triggers_zip_path" {
  description = "Deployment package of sb12-cognito-triggers: the deterministic zip from `pnpm --filter cognito-triggers build`, built from the commit pinned in cognito_triggers_zip_sha256_base64. The path is relative to infra/aws/foundation (the working directory). Plans do not read it; the provider uploads it at apply."
  type        = string
  default     = "../../../apps/cognito-triggers/dist/cognito-triggers.zip"

  validation {
    condition     = endswith(var.cognito_triggers_zip_path, ".zip")
    error_message = "cognito_triggers_zip_path must name a .zip file."
  }
}

variable "cognito_triggers_zip_sha256_base64" {
  description = "Pinned hash of the sb12-cognito-triggers package: base64 of the sha256 of the reviewed zip (the build prints the hex form). source_code_hash takes it from here, so plans read no file. Change it only in a reviewed commit, never with -var: review_cognito_plan.py fails a plan whose value is not this default. Pin: apps/cognito-triggers at 825d223d (PR C), hex e66b93522ed67c534ad93e8e459f4c5e0652294f8c16ad7c913628b66b412054."
  type        = string
  default     = "5muTUi7WfFNK2T6ORZ9MXgZSKU+MFq18kTYotmtBIFQ="

  validation {
    condition     = can(regex("^[A-Za-z0-9+/]{43}=$", var.cognito_triggers_zip_sha256_base64))
    error_message = "cognito_triggers_zip_sha256_base64 must be a base64 sha256: 43 characters and \"=\"."
  }
}

variable "cognito_site_url" {
  description = "SITE_URL of the trigger Lambda: the origin of the links in Cognito emails (confirm sign-up, reset password). The default is the production app. R1 on a preview pins its own origin in cognito.auto.tfvars."
  type        = string
  default     = "https://app.switchbord.ai"

  validation {
    condition     = can(regex("^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$", var.cognito_site_url))
    error_message = "cognito_site_url must be an https origin with no path and no trailing slash."
  }
}

variable "cognito_identity_endpoint" {
  description = "SB_IDENTITY_ENDPOINT of the trigger Lambda: the HMAC-authenticated identity route of apps/app (ADR section 3.7). The route answers 404 until AUTH_BACKEND=cognito and COGNITO_IDENTITY_HMAC_SECRET are set there, so migration then fails closed."
  type        = string
  default     = "https://app.switchbord.ai/api/internal/cognito/identity"

  validation {
    condition     = can(regex("^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+/api/internal/cognito/identity$", var.cognito_identity_endpoint))
    error_message = "cognito_identity_endpoint must be https://<host>/api/internal/cognito/identity."
  }
}

variable "cognito_ses_identity_domain" {
  description = "Domain to verify as an SES identity in eu-south-1 (owner decision O1), e.g. switchbord.ai. The default \"\" creates no identity. Creating one does not change how Cognito sends email: see cognito_ses_identity_arn."
  type        = string
  default     = ""

  validation {
    condition     = var.cognito_ses_identity_domain == "" || can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$", var.cognito_ses_identity_domain))
    error_message = "cognito_ses_identity_domain must be \"\" or a lower-case domain name."
  }
}

variable "cognito_ses_identity_arn" {
  description = "Verified SES identity that Cognito sends from (email_sending_account = DEVELOPER). Cognito in Milan uses SES in eu-south-1 only. The default \"\" keeps COGNITO_DEFAULT (about 50 emails a day, sender no-reply@verificationemail.com). Set it together with cognito_email_from, and only after the identity is verified and SES production access is granted. The first DEVELOPER apply also needs Cognito's service-linked role."
  type        = string
  default     = ""

  validation {
    condition     = var.cognito_ses_identity_arn == "" || can(regex("^arn:aws:ses:eu-south-1:311011099108:identity/[A-Za-z0-9.@_+-]+$", var.cognito_ses_identity_arn))
    error_message = "cognito_ses_identity_arn must be \"\" or an SES identity ARN in eu-south-1 of account 311011099108."
  }
}

variable "cognito_email_from" {
  description = "From address for DEVELOPER email, e.g. \"Switchbord <no-reply@switchbord.ai>\". Set it if and only if cognito_ses_identity_arn is set."
  type        = string
  default     = ""

  validation {
    condition     = var.cognito_email_from == "" || can(regex("^([^<>\\r\\n]+ )?<?[^@<>\\s]+@[a-z0-9.-]+\\.[a-z]{2,}>?$", var.cognito_email_from))
    error_message = "cognito_email_from must be \"\" or an address such as \"Name <user@example.com>\", on one line."
  }
}

locals {
  cognito_triggers_name = "sb12-cognito-triggers"

  # These ARNs are built from configured names, not from the resources' computed arn attributes.
  # The pool's lambda_config, the function's role and the log policy are then known at plan
  # time, so review_cognito_plan.py can check them. The name references keep the dependencies.
  cognito_triggers_function_arn = "arn:${local.partition}:lambda:${local.region}:${local.account_id}:function:${aws_lambda_function.cognito_triggers.function_name}"
  cognito_triggers_role_arn     = "arn:${local.partition}:iam::${local.account_id}:role/${aws_iam_role.cognito_triggers.name}"
  cognito_triggers_log_streams  = "arn:${local.partition}:logs:${local.region}:${local.account_id}:log-group:${aws_cloudwatch_log_group.cognito_triggers.name}:log-stream:*"

  cognito_email_developer = var.cognito_ses_identity_arn != ""

  # Vercel subject allowed to assume sb12-vercel-cognito-admin: switchbord-app Production only.
  # Adding Preview (owner decision O5) also changes ALLOWED_OIDC_SUBJECTS in review_plan.py and
  # ADMIN_TRUST in review_cognito_plan.py, through review.
  cognito_admin_subjects = ["owner:${local.vercel_team_slug}:project:switchbord-app:environment:production"]
}

# --- Trigger Lambda -----------------------------------------------------------------------

resource "aws_cloudwatch_log_group" "cognito_triggers" {
  name              = "/sb12/lambda/cognito-triggers"
  retention_in_days = 30
  tags              = { Name = "/sb12/lambda/cognito-triggers" }

  depends_on = [terraform_data.boundary_guard]
}

# Secret CONTAINER only, like sb12/worker/env: no aws_secretsmanager_secret_version.
# Value: JSON {"hmacSecret": "<at least 32 bytes>", "vercelProtectionBypass": "<optional>"}.
# The same hmacSecret is COGNITO_IDENTITY_HMAC_SECRET on switchbord-app.
resource "aws_secretsmanager_secret" "cognito_identity" {
  name                    = "sb12/cognito/identity"
  description             = "HMAC secret of the Cognito identity endpoint, read by sb12-cognito-triggers (JSON object). Values are set out of band, never via Terraform."
  recovery_window_in_days = 7
  tags                    = { Name = "sb12/cognito/identity" }

  depends_on = [terraform_data.boundary_guard]
}

data "aws_iam_policy_document" "cognito_triggers_assume" {
  statement {
    sid     = "LambdaAssumeRole"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }

    # Confused-deputy protection: only Lambda acting for this account.
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }
  }
}

resource "aws_iam_role" "cognito_triggers" {
  name                 = local.cognito_triggers_name
  description          = "Execution role of sb12-cognito-triggers: write /sb12/lambda/cognito-triggers logs, read sb12/cognito/identity."
  assume_role_policy   = data.aws_iam_policy_document.cognito_triggers_assume.json
  max_session_duration = 3600
  tags                 = { Name = local.cognito_triggers_name }

  depends_on = [terraform_data.boundary_guard]
}

# No logs:CreateLogGroup (Terraform owns the group) and no managed policy attachments.
data "aws_iam_policy_document" "cognito_triggers" {
  statement {
    sid       = "WriteTriggerLogs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = [local.cognito_triggers_log_streams]
  }

  statement {
    sid       = "ReadIdentitySecret"
    effect    = "Allow"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.cognito_identity.arn]
  }
}

resource "aws_iam_role_policy" "cognito_triggers" {
  name   = local.cognito_triggers_name
  role   = aws_iam_role.cognito_triggers.name
  policy = data.aws_iam_policy_document.cognito_triggers.json
}

resource "aws_lambda_function" "cognito_triggers" {
  function_name = local.cognito_triggers_name
  description   = "Cognito triggers of sb12-users: user migration, pre sign-up, post confirmation, custom message, pre token generation V2_0 (apps/cognito-triggers)."
  role          = local.cognito_triggers_role_arn
  package_type  = "Zip"
  runtime       = "nodejs22.x"
  architectures = ["arm64"]
  handler       = "index.handler"
  memory_size   = 256
  timeout       = 5 # Cognito waits 5 s for a trigger (not configurable)
  publish       = false

  filename         = var.cognito_triggers_zip_path
  source_code_hash = var.cognito_triggers_zip_sha256_base64 # pinned: plans read no file

  # Non-secret settings only. The HMAC secret is read at runtime from the secret below.
  environment {
    variables = {
      SB_IDENTITY_ENDPOINT   = var.cognito_identity_endpoint
      SB_IDENTITY_SECRET_ARN = aws_secretsmanager_secret.cognito_identity.arn
      SITE_URL               = var.cognito_site_url
    }
  }

  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.cognito_triggers.name
  }

  tags = { Name = local.cognito_triggers_name }

  # The role is passed by its known ARN, so wait for the role and its policy explicitly.
  depends_on = [aws_iam_role_policy.cognito_triggers]
}

# --- User pool and app client ---------------------------------------------------------------

resource "aws_cognito_user_pool" "users" {
  name                = "sb12-users"
  user_pool_tier      = "ESSENTIALS"
  deletion_protection = "ACTIVE"
  mfa_configuration   = "OFF"

  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]

  username_configuration {
    case_sensitive = false
  }

  # Self sign-up stays on, as today with GoTrue (enable_signup = true).
  admin_create_user_config {
    allow_admin_create_user_only = false
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  # A changed email becomes the sign-in identity only after it is verified.
  user_attribute_update_settings {
    attributes_require_verification_before_update = ["email"]
  }

  # Codes, not links. The custom-message trigger renders our own templates around the code.
  verification_message_template {
    default_email_option = "CONFIRM_WITH_CODE"
  }

  # Today's UI rule: 8 characters, no character classes. Cognito does not apply the policy to
  # passwords that the migration trigger accepts.
  password_policy {
    minimum_length                   = 8
    require_lowercase                = false
    require_uppercase                = false
    require_numbers                  = false
    require_symbols                  = false
    temporary_password_validity_days = 7
  }

  # C1: custom:uid = auth.users.id (a 36-character UUID). It cannot be changed after creation.
  schema {
    name                     = "uid"
    attribute_data_type      = "String"
    mutable                  = false
    required                 = false
    developer_only_attribute = false

    string_attribute_constraints {
      min_length = "36"
      max_length = "36"
    }
  }

  lambda_config {
    user_migration    = local.cognito_triggers_function_arn
    pre_sign_up       = local.cognito_triggers_function_arn
    post_confirmation = local.cognito_triggers_function_arn
    custom_message    = local.cognito_triggers_function_arn

    # V2_0 customises the access token too (an Essentials feature): uid, role, sb_* claims.
    pre_token_generation_config {
      lambda_arn     = local.cognito_triggers_function_arn
      lambda_version = "V2_0"
    }
  }

  email_configuration {
    email_sending_account = local.cognito_email_developer ? "DEVELOPER" : "COGNITO_DEFAULT"
    source_arn            = local.cognito_email_developer ? var.cognito_ses_identity_arn : null
    from_email_address    = local.cognito_email_developer ? var.cognito_email_from : null
  }

  tags = { Name = "sb12-users" }

  lifecycle {
    # The pool holds the users. A plan that would destroy or replace it fails here (deletion
    # protection also blocks the API call). Removing the pool is a reviewed code change.
    prevent_destroy = true

    precondition {
      condition     = (var.cognito_ses_identity_arn == "") == (var.cognito_email_from == "")
      error_message = "Set cognito_ses_identity_arn and cognito_email_from together (DEVELOPER email), or neither (COGNITO_DEFAULT)."
    }
  }
}

resource "aws_lambda_permission" "cognito_triggers" {
  statement_id   = "sb12-users-invoke"
  action         = "lambda:InvokeFunction"
  function_name  = aws_lambda_function.cognito_triggers.function_name
  principal      = "cognito-idp.amazonaws.com"
  source_account = local.account_id
  source_arn     = aws_cognito_user_pool.users.arn
}

resource "aws_cognito_user_pool_client" "app" {
  name         = "sb12-app"
  user_pool_id = aws_cognito_user_pool.users.id

  generate_secret = true

  # No SRP: the migration trigger needs the password. No ADMIN_USER_PASSWORD_AUTH, no USER_AUTH.
  explicit_auth_flows = ["ALLOW_USER_PASSWORD_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]

  prevent_user_existence_errors                 = "ENABLED"
  enable_token_revocation                       = true
  enable_propagate_additional_user_context_data = false

  # No OAuth at all. These are set explicitly so that the plan shows them, empty.
  allowed_oauth_flows_user_pool_client = false
  allowed_oauth_flows                  = []
  allowed_oauth_scopes                 = []
  callback_urls                        = []
  logout_urls                          = []
  supported_identity_providers         = ["COGNITO"]

  # Session policy (owner decision O2): access and ID tokens 15 minutes, refresh 30 days.
  auth_session_validity  = 3
  access_token_validity  = 15
  id_token_validity      = 15
  refresh_token_validity = 30

  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }

  read_attributes  = ["custom:uid", "email", "email_verified", "family_name", "given_name", "name"]
  write_attributes = ["custom:uid", "email", "family_name", "given_name", "name"]
}

# --- Admin role for switchbord-app (Vercel OIDC, Production only) ----------------------------

data "aws_iam_policy_document" "vercel_cognito_admin_assume" {
  statement {
    sid     = "VercelAppProductionWebIdentity"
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
      values   = local.cognito_admin_subjects
    }
  }
}

resource "aws_iam_role" "vercel_cognito_admin" {
  name                 = "sb12-vercel-cognito-admin"
  description          = "Vercel switchbord-app (Production) via OIDC: AdminGetUser, AdminDeleteUser, AdminUserGlobalSignOut and AdminSetUserPassword on sb12-users only."
  assume_role_policy   = data.aws_iam_policy_document.vercel_cognito_admin_assume.json
  max_session_duration = 3600
  tags                 = { Name = "sb12-vercel-cognito-admin" }

  lifecycle {
    precondition {
      condition     = var.vercel_media_access_enabled
      error_message = "sb12-vercel-cognito-admin trusts the Vercel OIDC provider of vercel_media_access.tf; keep vercel_media_access_enabled = true."
    }
  }

  depends_on = [aws_iam_openid_connect_provider.vercel]
}

data "aws_iam_policy_document" "vercel_cognito_admin" {
  statement {
    sid    = "AdminOnSb12Users"
    effect = "Allow"
    actions = [
      "cognito-idp:AdminDeleteUser",
      "cognito-idp:AdminGetUser",
      "cognito-idp:AdminSetUserPassword",
      "cognito-idp:AdminUserGlobalSignOut",
    ]
    resources = [aws_cognito_user_pool.users.arn]
  }
}

resource "aws_iam_role_policy" "vercel_cognito_admin" {
  name   = "sb12-vercel-cognito-admin"
  role   = aws_iam_role.vercel_cognito_admin.name
  policy = data.aws_iam_policy_document.vercel_cognito_admin.json
}

# --- Optional SES identity (O1; off by default) ---------------------------------------------

# Easy DKIM: publish the three CNAMEs from output cognito.ses_dkim_tokens
# (<token>._domainkey.<domain> -> <token>.dkim.amazonses.com), then request SES production
# access. Only after that, set cognito_ses_identity_arn and cognito_email_from.
resource "aws_sesv2_email_identity" "cognito" {
  count = var.cognito_ses_identity_domain == "" ? 0 : 1

  email_identity = var.cognito_ses_identity_domain

  dkim_signing_attributes {
    next_signing_key_length = "RSA_2048_BIT"
  }

  tags = { Name = "sb12-cognito-email" }

  depends_on = [terraform_data.boundary_guard]
}

output "cognito" {
  description = "Cognito identifiers for the AUTH_BACKEND=cognito env (ADR section 5). Non-secret values only. The app client secret is not an output."
  value = {
    user_pool_id          = aws_cognito_user_pool.users.id
    user_pool_arn         = aws_cognito_user_pool.users.arn
    issuer                = "https://cognito-idp.${local.region}.amazonaws.com/${aws_cognito_user_pool.users.id}"
    app_client_id         = aws_cognito_user_pool_client.app.id
    triggers_function_arn = aws_lambda_function.cognito_triggers.arn
    triggers_log_group    = aws_cloudwatch_log_group.cognito_triggers.name
    identity_secret_arn   = aws_secretsmanager_secret.cognito_identity.arn
    admin_role_arn        = aws_iam_role.vercel_cognito_admin.arn
    ses_dkim_tokens       = one(aws_sesv2_email_identity.cognito[*].dkim_signing_attributes[0].tokens)
  }
}
