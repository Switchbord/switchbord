# Secret CONTAINER only. There is deliberately no aws_secretsmanager_secret_version:
# values are written out of band with the AWS CLI by the slice that owns the worker env,
# so they never pass through Terraform configuration, plans or state.
resource "aws_secretsmanager_secret" "worker_env" {
  name                    = "sb12/worker/env"
  description             = "sb12 worker runtime environment (JSON object). Values are set out of band, never via Terraform."
  recovery_window_in_days = 7
  tags                    = { Name = "sb12/worker/env" }

  depends_on = [terraform_data.boundary_guard]
}
