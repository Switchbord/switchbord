# Non-secret identifiers only (ARNs, ids, names, endpoints). No secret values.

output "account_id" {
  value = local.account_id
}

output "region" {
  value = local.region
}

output "state_bucket" {
  value = "sb12-tfstate-${local.account_id}-${local.region}"
}

output "vpc_id" {
  value = aws_vpc.main.id
}

output "vpc_cidr" {
  value = aws_vpc.main.cidr_block
}

output "public_subnet_ids" {
  value = { for key, subnet in aws_subnet.public : subnet.availability_zone => subnet.id }
}

output "private_subnet_ids" {
  value = { for key, subnet in aws_subnet.private : subnet.availability_zone => subnet.id }
}

output "internet_gateway_id" {
  value = aws_internet_gateway.main.id
}

output "security_group_ids" {
  value = {
    "sb12-worker"  = aws_security_group.worker.id
    "sb12-aurora"  = aws_security_group.aurora.id
    "sb12-restore" = aws_security_group.restore.id
  }
}

output "media_bucket" {
  value = { name = aws_s3_bucket.this["media"].bucket, arn = aws_s3_bucket.this["media"].arn }
}

output "backups_bucket" {
  value = { name = aws_s3_bucket.this["backups"].bucket, arn = aws_s3_bucket.this["backups"].arn }
}

output "ecr_worker_repository" {
  value = { name = aws_ecr_repository.worker.name, arn = aws_ecr_repository.worker.arn, url = aws_ecr_repository.worker.repository_url }
}

output "ecs_cluster" {
  value = { name = aws_ecs_cluster.main.name, arn = aws_ecs_cluster.main.arn }
}

output "worker_log_group" {
  value = { name = aws_cloudwatch_log_group.worker.name, arn = aws_cloudwatch_log_group.worker.arn }
}

output "worker_env_secret_arn" {
  description = "ARN of the (initially empty) sb12/worker/env secret container."
  value       = aws_secretsmanager_secret.worker_env.arn
}

output "worker_exec_role_arn" {
  value = aws_iam_role.worker_exec.arn
}

output "worker_task_role_arn" {
  value = aws_iam_role.worker_task.arn
}

output "aurora" {
  description = "Aurora cluster identifiers. master_user_secret_arn is the ARN of the RDS-managed secret, not its value."
  value = {
    cluster_identifier     = aws_rds_cluster.main.cluster_identifier
    cluster_arn            = aws_rds_cluster.main.arn
    cluster_resource_id    = aws_rds_cluster.main.cluster_resource_id
    writer_identifier      = aws_rds_cluster_instance.writer.identifier
    endpoint               = aws_rds_cluster.main.endpoint
    reader_endpoint        = aws_rds_cluster.main.reader_endpoint
    port                   = aws_rds_cluster.main.port
    engine_version         = aws_rds_cluster.main.engine_version_actual
    db_subnet_group        = aws_db_subnet_group.aurora.name
    master_user_secret_arn = aws_rds_cluster.main.master_user_secret[0].secret_arn
  }
}

output "restore_host" {
  value = var.restore_host_enabled ? {
    instance_id           = aws_instance.restore[0].id
    private_ip            = aws_instance.restore[0].private_ip
    subnet_id             = aws_instance.restore[0].subnet_id
    ami_id                = aws_instance.restore[0].ami
    role_arn              = aws_iam_role.restore[0].arn
    instance_profile_name = aws_iam_instance_profile.restore[0].name
  } : null
}

output "worker_service" {
  description = "sb12-worker ECS service, task definition and alarms (BORD-1108). Identifiers only; the secrets are referenced by ARN."
  value = {
    cluster                  = aws_ecs_cluster.main.name
    service_name             = aws_ecs_service.worker.name
    service_arn              = aws_ecs_service.worker.arn
    desired_count            = aws_ecs_service.worker.desired_count
    task_definition_family   = aws_ecs_task_definition.worker.family
    task_definition_arn      = aws_ecs_task_definition.worker.arn
    task_definition_revision = aws_ecs_task_definition.worker.revision
    image                    = var.worker_image
    secret_keys              = sort(var.worker_secret_keys)
    alarms                   = [aws_cloudwatch_metric_alarm.worker_running_tasks.alarm_name, aws_cloudwatch_metric_alarm.worker_error_logs.alarm_name]
    error_metric             = "${aws_cloudwatch_log_metric_filter.worker_errors.metric_transformation[0].namespace}/${aws_cloudwatch_log_metric_filter.worker_errors.metric_transformation[0].name}"
  }
}
