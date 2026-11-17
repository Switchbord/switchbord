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
