# Alarms for sb12-worker (BORD-1108 A3). No SNS topic is created: pass existing sb12-*
# topic ARNs in worker_alarm_actions to be notified; otherwise the alarms show in CloudWatch.

# RunningTaskCount (ECS/ContainerInsights) needs Container Insights, which is off on the
# foundation cluster. The proxy is the SampleCount of the service CPUUtilization metric in
# AWS/ECS: it has samples only while a task runs, so with at most one task "fewer samples
# than desired" means "fewer running tasks than desired". With desired 0 it never fires;
# with desired 1, five minutes without samples (missing data = breaching) raise it.
resource "aws_cloudwatch_metric_alarm" "worker_running_tasks" {
  alarm_name          = "sb12-worker-running-tasks"
  alarm_description   = "sb12-worker runs fewer tasks than desired (${var.worker_desired_count}). Proxy for RunningTaskCount: SampleCount of AWS/ECS CPUUtilization for the service."
  namespace           = "AWS/ECS"
  metric_name         = "CPUUtilization"
  dimensions          = { ClusterName = aws_ecs_cluster.main.name, ServiceName = aws_ecs_service.worker.name }
  statistic           = "SampleCount"
  period              = 60
  evaluation_periods  = 5
  datapoints_to_alarm = 5
  comparison_operator = "LessThanThreshold"
  threshold           = var.worker_desired_count
  treat_missing_data  = var.worker_desired_count > 0 ? "breaching" : "notBreaching"
  alarm_actions       = var.worker_alarm_actions
  ok_actions          = var.worker_alarm_actions
  tags                = { Name = "sb12-worker-running-tasks", Issue = "BORD-1108" }
}

# Counts log lines that contain level":"error (the JSON logger in @repo/observability).
resource "aws_cloudwatch_log_metric_filter" "worker_errors" {
  name           = "sb12-worker-error-lines"
  log_group_name = aws_cloudwatch_log_group.worker.name
  pattern        = "\"level\\\":\\\"error\""

  metric_transformation {
    name      = "ErrorLogLines"
    namespace = "sb12/worker"
    value     = "1"
    unit      = "Count"
  }
}

resource "aws_cloudwatch_metric_alarm" "worker_error_logs" {
  alarm_name          = "sb12-worker-error-logs"
  alarm_description   = "sb12-worker logged at least ${var.worker_error_log_threshold} level=error lines in 5 minutes (metric filter sb12-worker-error-lines)."
  namespace           = "sb12/worker"
  metric_name         = "ErrorLogLines"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = var.worker_error_log_threshold
  treat_missing_data  = "notBreaching"
  alarm_actions       = var.worker_alarm_actions
  ok_actions          = var.worker_alarm_actions
  tags                = { Name = "sb12-worker-error-logs", Issue = "BORD-1108" }

  depends_on = [aws_cloudwatch_log_metric_filter.worker_errors]
}
