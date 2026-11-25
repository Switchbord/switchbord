# Tenant secrets on KMS (BORD-1113, v1.2 A8; contract C4, impl/adr/data.md §3.5).
#
# One symmetric customer managed key, alias/sb12-tenant-secrets, wraps the per-secret AES-256 data
# keys of app_private.tenant_secret_envelopes (envelope encryption, PR #1633, VAULT_BACKEND=kms).
# The runtimes call exactly two operations, always with the encryption context
#   { purpose = "sb12-tenant-secret", workspace_id = <uuid>, secret_kind = <kind> }:
#   * GenerateDataKey (KeySpec AES_256) on writes: storeWorkspaceSecret runs in apps/app on Vercel
#     only (role sb12-vercel-secrets), plus the one-off Vault -> KMS migration script (PR #1636,
#     role sb12-tenant-secrets-migrator, run by the controller at the rehearsal);
#   * Decrypt (KeyId pinned) on reads: readWorkspaceSecret in app and api on Vercel
#     (sb12-vercel-secrets) and in the ECS worker (sb12-worker-task).
# The key policy grants exactly that and nothing else. It has no "account root: kms:*" statement,
# so no IAM policy in the account can grant any use of this key: the key policy is the complete
# access list. The key administrator (the operator role, which also runs Terraform) may manage the
# key but has no cryptographic permission. KMS refuses a key policy whose principals do not exist,
# so the key is created after the two new roles.
#
# There is no kms:DataKeySpec condition key (only kms:DataKeyPairSpec, for key pairs), so the
# AES_256 data key size is enforced by the code (KeySpec AES_256, 32-byte check), not the policy.
#
# Cost (eu-south-1 awskms offer, 2026-11-08): eu-south-1-KMS-Keys USD 1.00 per key per month, and
# each of the first two automatic rotations adds USD 1.00 per month (capped at USD 3.00 from the
# second rotation on); eu-south-1-KMS-Requests USD 0.03 per 10,000 requests. IAM roles are free.
# The slice is self-contained (variables and outputs live here).

variable "tenant_secrets_operator_role_arn" {
  description = "The lab operator role (the Terraform principal): key administrator of alias/sb12-tenant-secrets without cryptographic permissions, and the only principal that may assume sb12-tenant-secrets-migrator. It must keep kms:PutKeyPolicy (KMS lockout safety check)."
  type        = string
  default     = "arn:aws:iam::311011099108:role/SwitchbordLabBootstrap"

  validation {
    condition     = can(regex("^arn:aws:iam::311011099108:role/[A-Za-z0-9+=,.@_/-]+$", var.tenant_secrets_operator_role_arn))
    error_message = "tenant_secrets_operator_role_arn must be an IAM role ARN in account 311011099108."
  }
}

locals {
  tenant_secrets_alias = "alias/sb12-tenant-secrets"
  # Encryption context of every request (PR #1633 envelope.ts): the purpose value is pinned and no
  # key other than these three may appear.
  tenant_secrets_purpose      = "sb12-tenant-secret"
  tenant_secrets_context_keys = ["purpose", "workspace_id", "secret_kind"]

  vercel_secrets_role_name          = "sb12-vercel-secrets"
  tenant_secrets_migrator_role_name = "sb12-tenant-secrets-migrator"

  # Role ARNs are built from names (not from the new roles' arn attributes), so the key policy is
  # known at plan time and review_plan.py checks it. sb12-vercel-secrets exists only while the
  # Vercel OIDC provider does (vercel_media_access_enabled).
  tenant_secrets_role_arn_prefix = "arn:${local.partition}:iam::${local.account_id}:role/"
  tenant_secrets_vercel_principals = (
    var.vercel_media_access_enabled ? ["${local.tenant_secrets_role_arn_prefix}${local.vercel_secrets_role_name}"] : []
  )
  tenant_secrets_decrypt_principals = concat(
    ["${local.tenant_secrets_role_arn_prefix}${aws_iam_role.worker_task.name}"],
    local.tenant_secrets_vercel_principals,
  )
  tenant_secrets_encrypt_principals = concat(
    local.tenant_secrets_vercel_principals,
    ["${local.tenant_secrets_role_arn_prefix}${local.tenant_secrets_migrator_role_name}"],
  )
}

data "aws_iam_policy_document" "tenant_secrets_key" {
  # Manage the key, never use it. Exactly what Terraform needs to create, read, rotate, tag, alias
  # and (as a separate owner decision) schedule the deletion of the key. kms:PutKeyPolicy keeps
  # the policy editable: with bypass_policy_lockout_safety_check = false, KMS refuses a policy
  # that would lock out the principal that sets it.
  statement {
    sid    = "KeyAdministration"
    effect = "Allow"

    principals {
      type        = "AWS"
      identifiers = [var.tenant_secrets_operator_role_arn]
    }

    actions = [
      "kms:CancelKeyDeletion",
      "kms:CreateAlias",
      "kms:DeleteAlias",
      "kms:DescribeKey",
      "kms:DisableKey",
      "kms:DisableKeyRotation",
      "kms:EnableKey",
      "kms:EnableKeyRotation",
      "kms:GetKeyPolicy",
      "kms:GetKeyRotationStatus",
      "kms:ListResourceTags",
      "kms:PutKeyPolicy",
      "kms:ScheduleKeyDeletion",
      "kms:TagResource",
      "kms:UntagResource",
      "kms:UpdateAlias",
      "kms:UpdateKeyDescription",
    ]
    # In a key policy "*" means this key (AWS KMS docs); review_plan.py accepts it only here.
    resources = ["*"]
  }

  # Reads: app and api (Vercel) and the worker.
  statement {
    sid       = "DecryptTenantSecrets"
    effect    = "Allow"
    actions   = ["kms:Decrypt"]
    resources = ["*"]

    principals {
      type        = "AWS"
      identifiers = local.tenant_secrets_decrypt_principals
    }

    condition {
      test     = "StringEquals"
      variable = "kms:EncryptionContext:purpose"
      values   = [local.tenant_secrets_purpose]
    }

    # ForAllValues alone is also true for a request without any context: the StringEquals above
    # makes the purpose key mandatory.
    condition {
      test     = "ForAllValues:StringEquals"
      variable = "kms:EncryptionContextKeys"
      values   = local.tenant_secrets_context_keys
    }
  }

  # Writes: app (Vercel) and the one-off migration.
  statement {
    sid       = "EncryptTenantSecrets"
    effect    = "Allow"
    actions   = ["kms:GenerateDataKey"]
    resources = ["*"]

    principals {
      type        = "AWS"
      identifiers = local.tenant_secrets_encrypt_principals
    }

    condition {
      test     = "StringEquals"
      variable = "kms:EncryptionContext:purpose"
      values   = [local.tenant_secrets_purpose]
    }

    condition {
      test     = "ForAllValues:StringEquals"
      variable = "kms:EncryptionContextKeys"
      values   = local.tenant_secrets_context_keys
    }
  }
}

resource "aws_kms_key" "tenant_secrets" {
  description                        = "sb12 tenant secrets (BORD-1113): wraps the AES-256 data keys of app_private.tenant_secret_envelopes. GenerateDataKey and Decrypt only, encryption context purpose=sb12-tenant-secret."
  key_usage                          = "ENCRYPT_DECRYPT"
  customer_master_key_spec           = "SYMMETRIC_DEFAULT"
  multi_region                       = false
  is_enabled                         = true
  enable_key_rotation                = true
  rotation_period_in_days            = 365
  deletion_window_in_days            = 30
  bypass_policy_lockout_safety_check = false
  policy                             = data.aws_iam_policy_document.tenant_secrets_key.json
  tags                               = { Name = "sb12-tenant-secrets" }

  # Deleting the key makes every envelope unreadable after the 30-day window. Removing it is a
  # separate owner decision: drop this guard in its own reviewed PR first.
  lifecycle {
    prevent_destroy = true
  }

  # The principals of the key policy must exist before CreateKey.
  depends_on = [
    terraform_data.boundary_guard,
    aws_iam_role.vercel_secrets,
    aws_iam_role.tenant_secrets_migrator,
  ]
}

resource "aws_kms_alias" "tenant_secrets" {
  name          = local.tenant_secrets_alias
  target_key_id = aws_kms_key.tenant_secrets.key_id
}

# --- sb12-vercel-secrets: switchbord-app and switchbord-api, Production only. Same OIDC provider
# and exact trust as sb12-vercel-media (vercel_media_access.tf); review_plan.py checks it. No IAM
# policy: the key policy above grants this role kms:Decrypt and kms:GenerateDataKey directly, and
# nothing else in the account. VAULT_AWS_ROLE_ARN (Production only) = output vercel_secrets_role_arn.
# The code requests the default 3600 s session (no DurationSeconds).
resource "aws_iam_role" "vercel_secrets" {
  count = var.vercel_media_access_enabled ? 1 : 0

  name                 = local.vercel_secrets_role_name
  description          = "Vercel switchbord-app and switchbord-api (Production) via OIDC: tenant secrets on alias/sb12-tenant-secrets. No IAM policy; the key policy grants Decrypt and GenerateDataKey."
  assume_role_policy   = data.aws_iam_policy_document.vercel_media_assume.json
  max_session_duration = 3600
  tags                 = { Name = local.vercel_secrets_role_name }

  depends_on = [aws_iam_openid_connect_provider.vercel]
}

# --- sb12-tenant-secrets-migrator: the Vault -> KMS script (PR #1636), assumed by the operator role
# at the rehearsal only. No IAM policy: the key policy grants it kms:GenerateDataKey and nothing else.
data "aws_iam_policy_document" "tenant_secrets_migrator_assume" {
  statement {
    sid     = "OperatorAssumeRole"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "AWS"
      identifiers = [var.tenant_secrets_operator_role_arn]
    }
  }
}

resource "aws_iam_role" "tenant_secrets_migrator" {
  name                 = local.tenant_secrets_migrator_role_name
  description          = "One-off Vault to KMS tenant secret migration (PR #1636), assumed by the operator role only. No IAM policy; the key policy grants GenerateDataKey."
  assume_role_policy   = data.aws_iam_policy_document.tenant_secrets_migrator_assume.json
  max_session_duration = 3600
  tags                 = { Name = local.tenant_secrets_migrator_role_name }

  depends_on = [terraform_data.boundary_guard]
}

output "tenant_secrets_kms_key_arn" {
  description = "ARN of the tenant secrets CMK (stored per envelope as kms_key_arn)."
  value       = aws_kms_key.tenant_secrets.arn
}

output "tenant_secrets_kms_alias" {
  description = "TENANT_SECRETS_KMS_KEY_ID for app, api and worker (the code default)."
  value       = aws_kms_alias.tenant_secrets.name
}

output "vercel_secrets_role_arn" {
  description = "VAULT_AWS_ROLE_ARN for switchbord-app and switchbord-api (Production only). null while vercel_media_access_enabled = false."
  value       = one(aws_iam_role.vercel_secrets[*].arn)
}

output "tenant_secrets_migrator_role_arn" {
  description = "Role the controller assumes (from the operator role) to run migrate-vault-to-kms at the rehearsal."
  value       = aws_iam_role.tenant_secrets_migrator.arn
}
