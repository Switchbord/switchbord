# sb12-worker on ECS Fargate (BORD-1108 A3): one task definition and one service in the
# foundation cluster. X86_64 (images are built on linux/amd64), public subnets with a
# public IP because there is no NAT, security group sb12-worker (no ingress).
# worker_desired_count defaults to 0: applying registers both and starts no task.

locals {
  worker_container_name = "worker"

  # STORAGE_* names the worker may set (BORD-1109 aws_s3 contract). Anything else, e.g.
  # STORAGE_ENDPOINT, STORAGE_PUBLIC_URL, STORAGE_FORCE_PATH_STYLE, STORAGE_BUCKET_* or
  # static keys, is rejected by a precondition on the task definition.
  worker_storage_env_names = [
    "STORAGE_DRIVER",
    "STORAGE_REGION",
    "STORAGE_BUCKET",
    "STORAGE_PRIVATE_MEDIA",
    "STORAGE_LEGACY_PUBLIC_URLS",
    "STORAGE_MEDIA_URL_TTL_SECONDS",
    "STORAGE_PROVIDER_URL_TTL_SECONDS",
  ]

  # valueFrom "<secret-arn>:<json-key>::" = that key of the current (AWSCURRENT) version.
  # Only the ARN enters the task definition; values stay in Secrets Manager.
  worker_secrets = [
    for key in sort(var.worker_secret_keys) : {
      name      = key
      valueFrom = "${aws_secretsmanager_secret.worker_env.arn}:${key}::"
    }
  ]

  worker_environment = [for name in sort(keys(var.worker_env)) : { name = name, value = var.worker_env[name] }]

  worker_health_check = var.worker_health_check == null ? null : {
    command     = var.worker_health_check.command
    interval    = var.worker_health_check.interval
    timeout     = var.worker_health_check.timeout
    retries     = var.worker_health_check.retries
    startPeriod = var.worker_health_check.start_period
  }

  worker_container = merge(
    {
      name                   = local.worker_container_name
      image                  = var.worker_image
      essential              = true
      readonlyRootFilesystem = var.worker_readonly_root_filesystem
      stopTimeout            = 120 # Fargate maximum; the worker drains in-flight jobs on SIGTERM
      environment            = local.worker_environment
      secrets                = local.worker_secrets
      portMappings           = []
      mountPoints = var.worker_readonly_root_filesystem ? [
        { sourceVolume = "tmp", containerPath = "/tmp", readOnly = false }
      ] : []
      linuxParameters = { initProcessEnabled = true }
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.worker.name
          "awslogs-region"        = local.region
          "awslogs-stream-prefix" = local.worker_container_name
          "mode"                  = "non-blocking"
          "max-buffer-size"       = "25m"
        }
      }
    },
    { for key, value in { healthCheck = local.worker_health_check } : key => value if value != null },
  )
}

resource "aws_ecs_task_definition" "worker" {
  family                   = "sb12-worker"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = "512"
  memory                   = "1024"
  execution_role_arn       = aws_iam_role.worker_exec.arn
  task_role_arn            = aws_iam_role.worker_task.arn
  container_definitions    = jsonencode([local.worker_container])

  # A new image registers a new revision; keep the previous ones ACTIVE so a rollback is
  # `aws ecs update-service --task-definition sb12-worker:<n>` or a re-plan with the old image.
  skip_destroy = true

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }

  dynamic "volume" {
    for_each = var.worker_readonly_root_filesystem ? ["tmp"] : []
    content {
      name = volume.value
    }
  }

  tags = { Name = "sb12-worker", Issue = "BORD-1108" }

  lifecycle {
    precondition {
      condition     = length(setintersection(keys(var.worker_env), var.worker_secret_keys)) == 0
      error_message = "A name is in both worker_env and worker_secret_keys."
    }
    # Storage contract of BORD-1109 (PR #1605, packages/storage on main). s3_compatible
    # without an endpoint persists host-less "/<bucket>/<key>" media URLs, and logical
    # STORAGE_BUCKET_* names that differ from app/api break the shared key prefixes.
    precondition {
      condition     = lookup(var.worker_env, "STORAGE_DRIVER", "") == "aws_s3"
      error_message = "STORAGE_DRIVER must be aws_s3 (real S3, canonical object URLs)."
    }
    precondition {
      condition     = lookup(var.worker_env, "STORAGE_BUCKET", "") == local.buckets.media
      error_message = "STORAGE_BUCKET must be the sb12 media bucket: the task role reaches no other bucket."
    }
    precondition {
      condition     = lookup(var.worker_env, "STORAGE_REGION", "") == local.region
      error_message = "STORAGE_REGION must be eu-south-1."
    }
    precondition {
      condition     = contains(["true", "false"], lookup(var.worker_env, "STORAGE_PRIVATE_MEDIA", ""))
      error_message = "STORAGE_PRIVATE_MEDIA must be set explicitly to \"true\" or \"false\", the same value as app and api."
    }
    precondition {
      condition = alltrue([
        for name in keys(var.worker_env) : contains(local.worker_storage_env_names, name) if startswith(name, "STORAGE_")
      ])
      error_message = "Unsupported STORAGE_* name in worker_env. Allowed: STORAGE_DRIVER, STORAGE_REGION, STORAGE_BUCKET, STORAGE_PRIVATE_MEDIA, STORAGE_LEGACY_PUBLIC_URLS and the two URL TTLs. Endpoint, public URL, path style and static keys do not apply to aws_s3, and STORAGE_BUCKET_* must stay at the code defaults that app and api use."
    }
    precondition {
      condition     = length(setintersection(var.worker_secret_keys, ["STORAGE_ACCESS_KEY", "STORAGE_SECRET_KEY"])) == 0
      error_message = "The worker reaches S3 through its task role; static STORAGE_ACCESS_KEY/STORAGE_SECRET_KEY are not allowed."
    }
  }

  depends_on = [terraform_data.boundary_guard]
}

resource "aws_ecs_service" "worker" {
  name                = "sb12-worker"
  cluster             = aws_ecs_cluster.main.arn
  task_definition     = aws_ecs_task_definition.worker.arn
  desired_count       = var.worker_desired_count
  launch_type         = "FARGATE"
  platform_version    = "LATEST"
  scheduling_strategy = "REPLICA"

  # Stop the old task before starting the new one: two workers never overlap. This holds
  # only for the ECS controller with the ROLLING strategy, so both are pinned below.
  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100
  availability_zone_rebalancing      = "DISABLED"

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  # EXTERNAL / CODE_DEPLOY controllers take task count and rollouts away from ECS.
  deployment_controller {
    type = "ECS"
  }

  # BLUE_GREEN, LINEAR and CANARY run the old and the new revision side by side.
  deployment_configuration {
    strategy = "ROLLING"
  }

  network_configuration {
    subnets          = [for key in sort(keys(aws_subnet.public)) : aws_subnet.public[key].id]
    security_groups  = [aws_security_group.worker.id]
    assign_public_ip = true
  }

  enable_execute_command  = false
  enable_ecs_managed_tags = true
  propagate_tags          = "SERVICE"
  wait_for_steady_state   = false

  tags = { Name = "sb12-worker", Issue = "BORD-1108" }

  lifecycle {
    # Without a container health check the circuit breaker counts a task that reached
    # RUNNING as a success, even if it crashes or hangs later, and that revision becomes
    # the rollback target.
    precondition {
      condition     = var.worker_desired_count == 0 || var.worker_health_check != null
      error_message = "worker_desired_count = 1 requires worker_health_check (images from PR #1608 on: command = [\"CMD\", \"node\", \"/app/apps/worker/healthcheck.mjs\"])."
    }
  }

  depends_on = [aws_iam_role_policy.worker_exec, aws_iam_role_policy.worker_task]
}
