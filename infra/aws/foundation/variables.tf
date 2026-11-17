variable "restore_host_enabled" {
  description = "Create the sb12-restore EC2 host and its IAM role/instance profile. Off since the Aurora restore rehearsal (2026-11-16). Turning it back on is a reviewed code change, and review_plan.py needs --allow-restore-host-create."
  type        = bool
  default     = false
}

variable "backups_admin_role_arns" {
  description = "IAM roles exempt from the backups bucket's object-deletion deny. Default: the lab operator role. The account root user can always repair a bucket policy, so a wrong value cannot lock the account out."
  type        = list(string)
  default     = ["arn:aws:iam::311011099108:role/SwitchbordLabBootstrap"]

  validation {
    condition = length(var.backups_admin_role_arns) > 0 && alltrue([
      for arn in var.backups_admin_role_arns : can(regex("^arn:aws:iam::311011099108:role/[A-Za-z0-9+=,.@_/-]+$", arn))
    ])
    error_message = "backups_admin_role_arns must be one or more IAM role ARNs in account 311011099108."
  }
}

variable "aurora_engine_version" {
  description = "Aurora PostgreSQL version. 17.11 = latest PG 17 minor in eu-south-1 (describe-db-engine-versions, 2026-11-16)."
  type        = string
  default     = "17.11"

  validation {
    condition     = can(regex("^17\\.[0-9]+$", var.aurora_engine_version))
    error_message = "Stay on PostgreSQL 17, the same major as the Supabase production database."
  }
}

variable "aurora_min_acu" {
  description = "Serverless v2 minimum capacity. 0 enables auto-pause (lab); production uses 0.5 or more."
  type        = number
  default     = 0

  validation {
    condition     = var.aurora_min_acu >= 0 && var.aurora_min_acu <= 2
    error_message = "Minimum ACU must be between 0 and 2."
  }
}

variable "aurora_max_acu" {
  description = "Serverless v2 maximum capacity (cost ceiling for compute only, not a spend cap)."
  type        = number
  default     = 4

  validation {
    condition     = var.aurora_max_acu >= 1 && var.aurora_max_acu <= 16
    error_message = "Maximum ACU must be between 1 and 16."
  }
}

variable "aurora_seconds_until_auto_pause" {
  description = "Idle seconds before a min-0 writer pauses (300-86400)."
  type        = number
  default     = 600

  validation {
    condition     = var.aurora_seconds_until_auto_pause >= 300 && var.aurora_seconds_until_auto_pause <= 86400
    error_message = "seconds_until_auto_pause must be between 300 and 86400."
  }
}

# --- sb12-worker ECS service (BORD-1108 A3; resources in worker_service.tf / worker_monitoring.tf)

variable "worker_image" {
  description = "Worker image: <sb12-worker ECR repository URL>:<full 40-char git SHA>, as printed by scripts/build-and-push-worker.sh. The default is origin/main af4517b; its Dockerfile.worker does not build (node:25 ships no corepack), so that tag is absent from ECR and a start with the default fails at image pull. Pass the image you built."
  type        = string
  default     = "311011099108.dkr.ecr.eu-south-1.amazonaws.com/sb12-worker:af4517b76116d3fa156bdd97807da0da33381c23"

  validation {
    condition     = can(regex("^311011099108\\.dkr\\.ecr\\.eu-south-1\\.amazonaws\\.com/sb12-worker:[0-9a-f]{40}$", var.worker_image))
    error_message = "worker_image must be 311011099108.dkr.ecr.eu-south-1.amazonaws.com/sb12-worker:<full 40-char git SHA>."
  }
}

variable "worker_desired_count" {
  description = "sb12-worker task count. 0 (default) registers the service without starting a task. Set 1 only after sb12/worker/env holds every key in worker_secret_keys."
  type        = number
  default     = 0

  validation {
    # One copy at most: deploys stop the old task before starting the new one, and the
    # worker's in-process schedulers have not been reviewed for parallel replicas.
    condition     = contains([0, 1], var.worker_desired_count)
    error_message = "worker_desired_count must be 0 or 1."
  }
}

variable "worker_secret_keys" {
  description = "JSON keys of the sb12/worker/env secret injected as same-named env vars (valueFrom <secret-arn>:<KEY>::). A key missing from the secret makes the task fail to start."
  type        = list(string)
  default = [
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    "SUPABASE_SECRET_KEY",
    "SUPABASE_DB_URL",
    "WHATSAPP_META_ACCESS_TOKEN",
    "INTERNAL_API_KEY",
  ]

  validation {
    condition = (
      length(var.worker_secret_keys) > 0 &&
      length(distinct(var.worker_secret_keys)) == length(var.worker_secret_keys) &&
      alltrue([for key in var.worker_secret_keys : can(regex("^[A-Z][A-Z0-9_]*$", key))])
    )
    error_message = "worker_secret_keys must be a non-empty list of distinct UPPER_SNAKE_CASE names."
  }
}

variable "worker_env" {
  description = "Non-secret worker environment (name => value). Overriding replaces the whole map, so start from the default. Secret-like names or values are rejected: put those in sb12/worker/env and worker_secret_keys. STORAGE_* follows the BORD-1109 contract (PR #1605): aws_s3 + region + the one physical bucket, task-role credentials, logical bucket names left to the code defaults like app/api, STORAGE_PRIVATE_MEDIA flipped together with app/api."
  type        = map(string)
  default = {
    NODE_ENV                             = "production"
    NEXT_PUBLIC_APP_URL                  = "https://app.switchbord.ai"
    STORAGE_DRIVER                       = "aws_s3"
    STORAGE_REGION                       = "eu-south-1"
    STORAGE_BUCKET                       = "sb12-media-311011099108-eu-south-1"
    STORAGE_PRIVATE_MEDIA                = "false"
    GB_AGENT_PROACTIVE_AUTO_SEND_ENABLED = "false"
  }

  validation {
    condition = alltrue([
      for name, value in var.worker_env :
      can(regex("^[A-Z][A-Z0-9_]*$", name)) &&
      !can(regex("(SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|CREDENTIAL|ACCESS_KEY|API_KEY|_KEY$|_DSN$|DB_URL$|DATABASE_URL$)", name)) &&
      !can(regex("^(eyJ|sk-|sk_|sb_secret_|AKIA|ASIA|EAA|ghp_|github_pat_|glpat-|whsec_|xox[abpr]-|postgres(ql)?://)", value)) &&
      !can(regex("^[A-Za-z][A-Za-z0-9+.-]*://[^/@\\s:]+:[^/@\\s]*@", value))
    ])
    error_message = "worker_env takes UPPER_SNAKE_CASE, non-secret names and values only; secrets belong in sb12/worker/env."
  }
}

variable "worker_readonly_root_filesystem" {
  description = "Read-only root filesystem plus a task-storage mount at /tmp. Off by default: Fargate creates that mount root:root 0755 unless the image declares VOLUME [\"/tmp\"], and the PR #1608 image runs as USER node, so tsx fails with EACCES on /tmp/tsx-1000. Turn on once the image declares that volume."
  type        = bool
  default     = false
}

variable "worker_health_check" {
  description = "Optional ECS container health check (null = none). The worker on main has no health endpoint. With PR #1608 (BORD-1089): { command = [\"CMD\", \"node\", \"/app/apps/worker/healthcheck.mjs\"] }."
  type = object({
    command      = list(string)
    interval     = optional(number, 30)
    timeout      = optional(number, 5)
    retries      = optional(number, 3)
    start_period = optional(number, 60)
  })
  default = null

  validation {
    condition = try(
      length(var.worker_health_check.command) >= 2 && contains(["CMD", "CMD-SHELL"], var.worker_health_check.command[0]),
      var.worker_health_check == null,
    )
    error_message = "worker_health_check.command must start with CMD or CMD-SHELL and name a command."
  }
}

variable "worker_alarm_actions" {
  description = "SNS topic ARNs notified when a worker alarm changes state. Default none: the alarms show in CloudWatch only."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for arn in var.worker_alarm_actions : can(regex("^arn:aws:sns:eu-south-1:311011099108:sb12-", arn))])
    error_message = "worker_alarm_actions must be sb12-* SNS topics in 311011099108/eu-south-1."
  }
}

variable "worker_error_log_threshold" {
  description = "Worker log lines matching level\":\"error in 5 minutes that raise the sb12-worker-error-logs alarm."
  type        = number
  default     = 10

  validation {
    condition     = var.worker_error_log_threshold >= 1
    error_message = "worker_error_log_threshold must be at least 1."
  }
}
