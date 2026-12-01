# GitHub Actions OIDC federation for worker image deploys.
#
# .github/workflows/worker-image.yml runs on every push to main that changes an input of
# Dockerfile.worker. It builds the image, pushes sb12-worker:<git sha> to ECR and rolls the
# sb12-worker service to it with scripts/deploy-worker-image.sh. The run assumes
# sb12-github-worker-deploy with its GitHub OIDC token: there is no IAM user and no static
# key. Only runs on refs/heads/main of Switchbord/switchbord may assume the role (push and
# workflow_dispatch on main). Pull requests, other branches, tags and forks get AccessDenied
# from STS.
#
# Token format (docs.github.com, OIDC in GitHub Actions). The repository uses the default
# subject template: GET /repos/Switchbord/switchbord/actions/oidc/customization/sub returned
# use_default = true on 2026-12-01.
#   iss = https://token.actions.githubusercontent.com
#   aud = sts.amazonaws.com                              (configure-aws-credentials default)
#   sub = repo:Switchbord/switchbord:ref:refs/heads/main (case-sensitive, as GitHub stores it)
# A rename of the organisation or repository, or a custom subject template, changes `sub`.
# Add the new value here and in ALLOWED_OIDC_SUBJECTS (scripts/review_plan.py) first.
#
# These three resources were created with the AWS CLI on 2026-12-01, to the values below. That
# day, the foundation plan from main also carried the unapplied wave-3 slices, so it was not
# applied for this. The import blocks adopt them on the next reviewed apply instead of
# creating duplicates.

locals {
  github_oidc_host     = "token.actions.githubusercontent.com"
  github_oidc_audience = "sts.amazonaws.com"
  # Built from its parts (not the provider resource's arn) so the trust policy is known at
  # plan time and review_plan.py can check it.
  github_oidc_provider_arn      = "arn:${local.partition}:iam::${local.account_id}:oidc-provider/${local.github_oidc_host}"
  github_worker_deploy_subjects = ["repo:Switchbord/switchbord:ref:refs/heads/main"]
  worker_service_arn            = "arn:${local.partition}:ecs:${local.region}:${local.account_id}:service/sb12/sb12-worker"
  worker_task_definition_arns   = "arn:${local.partition}:ecs:${local.region}:${local.account_id}:task-definition/sb12-worker:*"
}

import {
  to = aws_iam_openid_connect_provider.github
  id = "arn:aws:iam::311011099108:oidc-provider/token.actions.githubusercontent.com"
}

import {
  to = aws_iam_role.github_worker_deploy
  id = "sb12-github-worker-deploy"
}

import {
  to = aws_iam_role_policy.github_worker_deploy
  id = "sb12-github-worker-deploy:sb12-github-worker-deploy"
}

resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://${local.github_oidc_host}"
  client_id_list = [local.github_oidc_audience]
  # No thumbprint_list: IAM validates the issuer's TLS certificate against its trusted root CAs.
  tags = { Name = "sb12-github-oidc" }

  depends_on = [terraform_data.boundary_guard]
}

data "aws_iam_policy_document" "github_worker_deploy_assume" {
  statement {
    sid     = "GitHubMainWebIdentity"
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [local.github_oidc_provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.github_oidc_host}:aud"
      values   = [local.github_oidc_audience]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.github_oidc_host}:sub"
      values   = local.github_worker_deploy_subjects
    }
  }
}

resource "aws_iam_role" "github_worker_deploy" {
  name                 = "sb12-github-worker-deploy"
  description          = "GitHub Actions on Switchbord/switchbord main via OIDC: push sb12-worker images and roll the sb12-worker service."
  assume_role_policy   = data.aws_iam_policy_document.github_worker_deploy_assume.json
  max_session_duration = 3600
  tags                 = { Name = "sb12-github-worker-deploy" }

  depends_on = [aws_iam_openid_connect_provider.github]
}

# What deploy-worker-image.sh and the image build need, and nothing else (resource types and
# condition keys per the AWS service reference, servicereference .../v1/ecs/ecs.json, 2026-12-01):
# - ECR push/pull on sb12-worker only. GetAuthorizationToken has no resource-level permissions.
# - DescribeTaskDefinition has no resource-level permissions. RegisterTaskDefinition and
#   TagResource-at-register are limited to the sb12-worker family.
# - UpdateService on the sb12-worker service only, to a sb12-worker revision, and never
#   enabling ECS Exec. No CreateService, DeleteService or RunTask.
#   UpdateService can still set the desired count or the deployment percentages, because IAM
#   has no condition key for either. deploy-worker-image.sh refuses to run unless they are
#   1 (or 0) and 0 %/100 %, and it changes only the task definition.
# - PassRole for the two worker roles, to ECS tasks only. Registering a revision with these
#   roles requires it.
data "aws_iam_policy_document" "github_worker_deploy" {
  statement {
    sid       = "EcrAuth"
    effect    = "Allow"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }

  statement {
    sid    = "EcrWorkerRepository"
    effect = "Allow"
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:BatchGetImage",
      "ecr:CompleteLayerUpload",
      "ecr:DescribeImages",
      "ecr:GetDownloadUrlForLayer",
      "ecr:InitiateLayerUpload",
      "ecr:PutImage",
      "ecr:UploadLayerPart",
    ]
    resources = [aws_ecr_repository.worker.arn]
  }

  statement {
    sid       = "DescribeTaskDefinitions"
    effect    = "Allow"
    actions   = ["ecs:DescribeTaskDefinition"]
    resources = ["*"]
  }

  statement {
    sid       = "RegisterWorkerTaskDefinitions"
    effect    = "Allow"
    actions   = ["ecs:RegisterTaskDefinition"]
    resources = [local.worker_task_definition_arns]
  }

  statement {
    sid       = "TagWorkerTaskDefinitionsOnRegister"
    effect    = "Allow"
    actions   = ["ecs:TagResource"]
    resources = [local.worker_task_definition_arns]

    condition {
      test     = "StringEquals"
      variable = "ecs:CreateAction"
      values   = ["RegisterTaskDefinition"]
    }
  }

  statement {
    sid       = "DescribeWorkerService"
    effect    = "Allow"
    actions   = ["ecs:DescribeServices"]
    resources = [local.worker_service_arn]
  }

  statement {
    sid       = "UpdateWorkerService"
    effect    = "Allow"
    actions   = ["ecs:UpdateService"]
    resources = [local.worker_service_arn]

    condition {
      test     = "ArnLike"
      variable = "ecs:task-definition"
      values   = [local.worker_task_definition_arns]
    }

    condition {
      test     = "BoolIfExists"
      variable = "ecs:enable-execute-command"
      values   = ["false"]
    }
  }

  statement {
    sid       = "PassWorkerRoles"
    effect    = "Allow"
    actions   = ["iam:PassRole"]
    resources = [aws_iam_role.worker_exec.arn, aws_iam_role.worker_task.arn]

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "github_worker_deploy" {
  name   = "sb12-github-worker-deploy"
  role   = aws_iam_role.github_worker_deploy.name
  policy = data.aws_iam_policy_document.github_worker_deploy.json
}

output "github_worker_deploy_role_arn" {
  description = "Role that .github/workflows/worker-image.yml assumes (GitHub OIDC, Switchbord/switchbord main only)."
  value       = aws_iam_role.github_worker_deploy.arn
}
