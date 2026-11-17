# Least-privilege roles for the worker. The only "*" resource is ecr:GetAuthorizationToken,
# which has no resource-level permissions in IAM.

data "aws_iam_policy_document" "ecs_tasks_assume" {
  statement {
    sid     = "EcsTasksAssumeRole"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }

    # Confused-deputy protection: only ECS acting for this account in this region.
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }

    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = ["arn:${local.partition}:ecs:${local.region}:${local.account_id}:*"]
    }
  }
}

# --- sb12-worker-exec: what the ECS agent needs to start the task.
resource "aws_iam_role" "worker_exec" {
  name                 = "sb12-worker-exec"
  description          = "ECS task execution role for the sb12 worker: pull sb12-worker, write /sb12/worker logs, read sb12/worker/env."
  assume_role_policy   = data.aws_iam_policy_document.ecs_tasks_assume.json
  max_session_duration = 3600
  tags                 = { Name = "sb12-worker-exec" }

  depends_on = [terraform_data.boundary_guard]
}

data "aws_iam_policy_document" "worker_exec" {
  statement {
    sid       = "EcrAuthorizationToken"
    effect    = "Allow"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }

  statement {
    sid       = "EcrPullWorkerImage"
    effect    = "Allow"
    actions   = ["ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
    resources = [aws_ecr_repository.worker.arn]
  }

  statement {
    sid       = "WriteWorkerLogs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.worker.arn}:log-stream:*"]
  }

  statement {
    sid       = "ReadWorkerEnvSecret"
    effect    = "Allow"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.worker_env.arn]
  }
}

resource "aws_iam_role_policy" "worker_exec" {
  name   = "sb12-worker-exec"
  role   = aws_iam_role.worker_exec.name
  policy = data.aws_iam_policy_document.worker_exec.json
}

# --- sb12-worker-task: what the worker code itself may do (media bucket objects only).
resource "aws_iam_role" "worker_task" {
  name                 = "sb12-worker-task"
  description          = "ECS task role for the sb12 worker: object read/write/delete and list on the sb12 media bucket only."
  assume_role_policy   = data.aws_iam_policy_document.ecs_tasks_assume.json
  max_session_duration = 3600
  tags                 = { Name = "sb12-worker-task" }

  depends_on = [terraform_data.boundary_guard]
}

data "aws_iam_policy_document" "worker_task" {
  statement {
    sid       = "MediaObjects"
    effect    = "Allow"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${local.bucket_arns["media"]}/*"]
  }

  statement {
    sid       = "MediaList"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = [local.bucket_arns["media"]]
  }
}

resource "aws_iam_role_policy" "worker_task" {
  name   = "sb12-worker-task"
  role   = aws_iam_role.worker_task.name
  policy = data.aws_iam_policy_document.worker_task.json
}
