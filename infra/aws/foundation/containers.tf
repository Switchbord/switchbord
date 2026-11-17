# Container platform for the worker: image registry, cluster and log group.
# Task definitions and services belong to later slices (A3 / W1).

resource "aws_ecr_repository" "worker" {
  name                 = "sb12-worker"
  image_tag_mutability = "IMMUTABLE"
  force_delete         = false

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "AES256"
  }

  tags = { Name = "sb12-worker" }

  depends_on = [terraform_data.boundary_guard]
}

resource "aws_ecr_lifecycle_policy" "worker" {
  repository = aws_ecr_repository.worker.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep the last 20 images"
      selection = {
        tagStatus   = "any"
        countType   = "imageCountMoreThan"
        countNumber = 20
      }
      action = { type = "expire" }
    }]
  })
}

resource "aws_ecs_cluster" "main" {
  name = "sb12"

  setting {
    name  = "containerInsights"
    value = "disabled"
  }

  tags = { Name = "sb12" }

  depends_on = [terraform_data.boundary_guard]
}

resource "aws_cloudwatch_log_group" "worker" {
  name              = "/sb12/worker"
  retention_in_days = 30
  tags              = { Name = "/sb12/worker" }

  depends_on = [terraform_data.boundary_guard]
}
