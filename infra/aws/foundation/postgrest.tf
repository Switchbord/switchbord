# PostgREST bridge on ECS (BORD-1108, ADR impl/adr/data.md §3.1-3.2, PR P5).
#
# One Fargate task (ARM64, 0.25 vCPU / 0.5 GB) with two containers that share the task network
# namespace: `proxy` (nginx, :8080, infra/aws/postgrest/Dockerfile.proxy) in front of `postgrest`
# (127.0.0.1:3000, admin :3001, infra/aws/postgrest/Dockerfile). Two ways in, no load balancer:
#   * Vercel app/api -> API Gateway HTTP API sb12-postgrest (stage sb12, AWS-managed execute-api TLS)
#     -> VPC link sb12-postgrest (private subnets) -> Cloud Map sb12-postgrest.sb12-vpc.internal -> task :8080;
#   * the worker, inside the VPC -> http://sb12-postgrest.sb12-vpc.internal:8080 (Cloud Map private DNS).
# Tasks run in the public subnets with a public IP (no NAT) to reach ECR, Secrets Manager and
# CloudWatch Logs; security group sb12-postgrest admits only the VPC link and the worker.
# postgrest_desired_count defaults to 0: applying creates everything and starts no task (no image
# pull, no Aurora connection). Secrets are containers only; values are written out of band.
# Self-contained slice: variables and outputs live in this file.

variable "postgrest_desired_count" {
  description = "Tasks of sb12-postgrest: 0 (lab default; a running task holds a pool and a LISTEN connection, so Aurora never pauses), 1 at R1, 2 in production."
  type        = number
  default     = 0

  validation {
    condition     = contains([0, 1, 2], var.postgrest_desired_count)
    error_message = "postgrest_desired_count must be 0, 1 or 2."
  }
}

variable "postgrest_image_tag" {
  description = "Full commit SHA that infra/aws/postgrest/build-and-push.sh tags BOTH images with (sb12-postgrest and sb12-postgrest-proxy). The default is the head of the image PR (#1638) and is NOT in ECR until the controller pushes it; with postgrest_desired_count = 0 nothing pulls it. Pass the pushed SHA at start."
  type        = string
  default     = "23559cbff363d49a858c4920703d0dde81488a29"

  validation {
    condition     = can(regex("^[0-9a-f]{40}$", var.postgrest_image_tag))
    error_message = "postgrest_image_tag must be a full 40-character lowercase commit SHA (ECR tags are immutable)."
  }
}

variable "postgrest_db_schemas" {
  description = "PGRST_DB_SCHEMAS (Supabase parity: supabase/config.toml). PostgREST >= 13 refuses to load its schema cache when a listed schema is missing, so the Aurora restore must contain each one. Confirm against production at R1."
  type        = list(string)
  default     = ["public", "storage", "graphql_public"]

  validation {
    condition = length(var.postgrest_db_schemas) > 0 && alltrue([
      for s in var.postgrest_db_schemas : can(regex("^[a-z_][a-z0-9_]*$", s)) && !contains(["pg_catalog", "information_schema"], s)
    ])
    error_message = "postgrest_db_schemas: one or more lowercase schema names, without pg_catalog or information_schema."
  }
}

variable "postgrest_db_max_rows" {
  description = "PGRST_DB_MAX_ROWS (Supabase default 1000: unbounded selects cap there today)."
  type        = number
  default     = 1000

  validation {
    condition     = var.postgrest_db_max_rows >= 1 && var.postgrest_db_max_rows <= 10000 && floor(var.postgrest_db_max_rows) == var.postgrest_db_max_rows
    error_message = "postgrest_db_max_rows must be a whole number between 1 and 10000."
  }
}

variable "postgrest_db_pool" {
  description = "PGRST_DB_POOL per task. Two tasks at 10 keep the bridge at <= 20 Aurora connections."
  type        = number
  default     = 10

  validation {
    condition     = var.postgrest_db_pool >= 1 && var.postgrest_db_pool <= 20 && floor(var.postgrest_db_pool) == var.postgrest_db_pool
    error_message = "postgrest_db_pool must be a whole number between 1 and 20."
  }
}

variable "postgrest_log_level" {
  description = "PGRST_LOG_LEVEL. error (default) logs no request lines, which would carry filters (phone numbers)."
  type        = string
  default     = "error"

  validation {
    condition     = contains(["crit", "error", "warn"], var.postgrest_log_level)
    error_message = "postgrest_log_level must be crit, error or warn (info and debug log request lines)."
  }
}

locals {
  postgrest_name           = "sb12-postgrest"
  postgrest_namespace      = "sb12-vpc.internal"
  postgrest_discovery_name = "sb12-postgrest"
  postgrest_internal_url   = "http://${local.postgrest_discovery_name}.${local.postgrest_namespace}:8080"
  postgrest_port           = 8080

  # infra/aws/postgrest/postgrest.env.example; the two secrets are injected separately.
  postgrest_env = {
    PGRST_DB_URI                      = "postgres://authenticator@${aws_rds_cluster.main.endpoint}:5432/switchbord?sslmode=verify-full&sslrootcert=/etc/ssl/rds/eu-south-1-bundle.pem&application_name=sb12-postgrest"
    PGRST_DB_SCHEMAS                  = join(",", var.postgrest_db_schemas)
    PGRST_DB_EXTRA_SEARCH_PATH        = "public,extensions"
    PGRST_DB_MAX_ROWS                 = tostring(var.postgrest_db_max_rows)
    PGRST_JWT_AUD                     = "sb12-bridge"
    PGRST_DB_POOL                     = tostring(var.postgrest_db_pool)
    PGRST_DB_POOL_ACQUISITION_TIMEOUT = "10"
    PGRST_DB_CHANNEL_ENABLED          = "true"
    PGRST_SERVER_TIMING_ENABLED       = "true"
    PGRST_OPENAPI_MODE                = "disabled"
    PGRST_DB_PLAN_ENABLED             = "false"
    PGRST_LOG_LEVEL                   = var.postgrest_log_level
    PGRST_SERVER_HOST                 = "127.0.0.1"
    PGRST_SERVER_PORT                 = "3000"
    PGRST_ADMIN_SERVER_PORT           = "3001"
  }

  postgrest_log_options = {
    "awslogs-group"   = aws_cloudwatch_log_group.postgrest.name
    "awslogs-region"  = local.region
    "mode"            = "non-blocking"
    "max-buffer-size" = "25m"
  }

  postgrest_containers = [
    {
      name                   = "proxy"
      image                  = "${aws_ecr_repository.postgrest_proxy.repository_url}:${var.postgrest_image_tag}"
      essential              = true
      readonlyRootFilesystem = false # the nginx entrypoint renders the config template at start
      portMappings           = [{ name = "http", containerPort = local.postgrest_port, protocol = "tcp" }]
      environment            = []
      # PostgREST's admin /ready: database connection and schema cache loaded.
      healthCheck = {
        command     = ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:3001/ready"]
        interval    = 15
        timeout     = 5
        retries     = 3
        startPeriod = 30
      }
      logConfiguration = { logDriver = "awslogs", options = merge(local.postgrest_log_options, { "awslogs-stream-prefix" = "proxy" }) }
    },
    {
      name                   = "postgrest"
      image                  = "${aws_ecr_repository.postgrest.repository_url}:${var.postgrest_image_tag}"
      essential              = true
      readonlyRootFilesystem = false
      portMappings           = []
      environment            = [for name in sort(keys(local.postgrest_env)) : { name = name, value = local.postgrest_env[name] }]
      # Whole-string secrets: only the ARNs enter the task definition.
      secrets = [
        { name = "PGPASSWORD", valueFrom = aws_secretsmanager_secret.postgrest_db_password.arn },
        { name = "PGRST_JWT_SECRET", valueFrom = aws_secretsmanager_secret.postgrest_jwt.arn },
      ]
      logConfiguration = { logDriver = "awslogs", options = merge(local.postgrest_log_options, { "awslogs-stream-prefix" = "postgrest" }) }
    },
  ]
}

# --- Images and logs

resource "aws_ecr_repository" "postgrest" {
  name                 = local.postgrest_name
  image_tag_mutability = "IMMUTABLE"
  force_delete         = false

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "AES256"
  }

  tags = { Name = local.postgrest_name, Issue = "BORD-1108" }

  depends_on = [terraform_data.boundary_guard]
}

resource "aws_ecr_repository" "postgrest_proxy" {
  name                 = "sb12-postgrest-proxy"
  image_tag_mutability = "IMMUTABLE"
  force_delete         = false

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "AES256"
  }

  tags = { Name = "sb12-postgrest-proxy", Issue = "BORD-1108" }

  depends_on = [terraform_data.boundary_guard]
}

resource "aws_ecr_lifecycle_policy" "postgrest" {
  for_each   = { postgrest = aws_ecr_repository.postgrest.name, proxy = aws_ecr_repository.postgrest_proxy.name }
  repository = each.value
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

resource "aws_cloudwatch_log_group" "postgrest" {
  name              = "/sb12/postgrest"
  retention_in_days = 30
  tags              = { Name = "/sb12/postgrest", Issue = "BORD-1108" }

  depends_on = [terraform_data.boundary_guard]
}

resource "aws_cloudwatch_log_group" "postgrest_apigw" {
  name              = "/sb12/postgrest/apigw"
  retention_in_days = 30
  tags              = { Name = "/sb12/postgrest/apigw", Issue = "BORD-1108" }

  depends_on = [terraform_data.boundary_guard]
}

# --- Secrets: containers only (no aws_secretsmanager_secret_version). Values are written out of
# band (infra/aws/postgrest/README.md "R1"), so they never pass through plans or state.

resource "aws_secretsmanager_secret" "postgrest_jwt" {
  name                    = "sb12/postgrest/jwt-secret"
  description             = "HS256 secret of the PostgREST bridge (plain string, >= 64 random bytes). Same value as BRIDGE_JWT_SECRET on app, api and worker. Set out of band, never via Terraform."
  recovery_window_in_days = 7
  tags                    = { Name = "sb12/postgrest/jwt-secret", Issue = "BORD-1108" }

  depends_on = [terraform_data.boundary_guard]
}

resource "aws_secretsmanager_secret" "postgrest_db_password" {
  name                    = "sb12/postgrest/db-password"
  description             = "Password of the Aurora login role authenticator (plain string), read by PostgREST as PGPASSWORD. Set out of band, never via Terraform."
  recovery_window_in_days = 7
  tags                    = { Name = "sb12/postgrest/db-password", Issue = "BORD-1108" }

  depends_on = [terraform_data.boundary_guard]
}

# --- IAM

resource "aws_iam_role" "postgrest_exec" {
  name                 = "sb12-postgrest-exec"
  description          = "ECS task execution role for the PostgREST bridge: pull sb12-postgrest(-proxy), write /sb12/postgrest logs, read the two sb12/postgrest secrets."
  assume_role_policy   = data.aws_iam_policy_document.ecs_tasks_assume.json
  max_session_duration = 3600
  tags                 = { Name = "sb12-postgrest-exec", Issue = "BORD-1108" }

  depends_on = [terraform_data.boundary_guard]
}

data "aws_iam_policy_document" "postgrest_exec" {
  statement {
    sid       = "EcrAuthorizationToken"
    effect    = "Allow"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }

  statement {
    sid       = "EcrPullBridgeImages"
    effect    = "Allow"
    actions   = ["ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
    resources = [aws_ecr_repository.postgrest.arn, aws_ecr_repository.postgrest_proxy.arn]
  }

  statement {
    sid       = "WriteBridgeLogs"
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.postgrest.arn}:log-stream:*"]
  }

  statement {
    sid       = "ReadBridgeSecrets"
    effect    = "Allow"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.postgrest_jwt.arn, aws_secretsmanager_secret.postgrest_db_password.arn]
  }
}

resource "aws_iam_role_policy" "postgrest_exec" {
  name   = "sb12-postgrest-exec"
  role   = aws_iam_role.postgrest_exec.name
  policy = data.aws_iam_policy_document.postgrest_exec.json
}

# No policy: the bridge calls no AWS API at run time.
resource "aws_iam_role" "postgrest_task" {
  name                 = "sb12-postgrest-task"
  description          = "ECS task role of the PostgREST bridge. No permissions: the containers call no AWS API."
  assume_role_policy   = data.aws_iam_policy_document.ecs_tasks_assume.json
  max_session_duration = 3600
  tags                 = { Name = "sb12-postgrest-task", Issue = "BORD-1108" }

  depends_on = [terraform_data.boundary_guard]
}

# --- Network

resource "aws_security_group" "postgrest" {
  name        = local.postgrest_name
  description = "sb12 PostgREST bridge tasks: TCP 8080 from the sb12-postgrest VPC link and sb12-worker only"
  vpc_id      = aws_vpc.main.id
  tags        = { Name = local.postgrest_name, Issue = "BORD-1108" }
}

resource "aws_security_group" "postgrest_vpclink" {
  name        = "sb12-postgrest-vpclink"
  description = "sb12 API Gateway VPC link of the PostgREST bridge: egress TCP 8080 to sb12-postgrest only"
  vpc_id      = aws_vpc.main.id
  tags        = { Name = "sb12-postgrest-vpclink", Issue = "BORD-1108" }
}

resource "aws_vpc_security_group_ingress_rule" "postgrest_from_vpclink" {
  security_group_id            = aws_security_group.postgrest.id
  description                  = "Bridge proxy from the API Gateway VPC link"
  referenced_security_group_id = aws_security_group.postgrest_vpclink.id
  ip_protocol                  = "tcp"
  from_port                    = local.postgrest_port
  to_port                      = local.postgrest_port
  tags                         = { Name = "sb12-postgrest-from-vpclink" }
}

resource "aws_vpc_security_group_ingress_rule" "postgrest_from_worker" {
  security_group_id            = aws_security_group.postgrest.id
  description                  = "Bridge proxy from sb12-worker (http://sb12-postgrest.sb12-vpc.internal:8080)"
  referenced_security_group_id = aws_security_group.worker.id
  ip_protocol                  = "tcp"
  from_port                    = local.postgrest_port
  to_port                      = local.postgrest_port
  tags                         = { Name = "sb12-postgrest-from-worker" }
}

# ECR, Secrets Manager and CloudWatch Logs over the internet gateway (no NAT), Aurora in the VPC.
resource "aws_vpc_security_group_egress_rule" "postgrest_all" {
  security_group_id = aws_security_group.postgrest.id
  description       = "All egress: ECR, Secrets Manager, CloudWatch Logs, Aurora 5432"
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
  tags              = { Name = "sb12-postgrest-egress" }
}

resource "aws_vpc_security_group_egress_rule" "postgrest_vpclink_to_tasks" {
  security_group_id            = aws_security_group.postgrest_vpclink.id
  description                  = "VPC link to the bridge proxy only"
  referenced_security_group_id = aws_security_group.postgrest.id
  ip_protocol                  = "tcp"
  from_port                    = local.postgrest_port
  to_port                      = local.postgrest_port
  tags                         = { Name = "sb12-postgrest-vpclink-egress" }
}

# A new rule on the existing sb12-aurora group (its description predates the bridge and is left
# unchanged: editing a security group description replaces the group).
resource "aws_vpc_security_group_ingress_rule" "aurora_from_postgrest" {
  security_group_id            = aws_security_group.aurora.id
  description                  = "PostgreSQL from sb12-postgrest"
  referenced_security_group_id = aws_security_group.postgrest.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  tags                         = { Name = "sb12-aurora-from-postgrest" }
}

# --- Service discovery: sb12-postgrest.sb12-vpc.internal (A + SRV, TTL 10). API Gateway resolves the
# service with DiscoverInstances and needs the port that the SRV registration records.

resource "aws_service_discovery_private_dns_namespace" "sb12" {
  name        = local.postgrest_namespace
  description = "sb12 private service discovery (PostgREST bridge)"
  vpc         = aws_vpc.main.id
  tags        = { Name = "sb12-vpc-internal", Issue = "BORD-1108" }

  depends_on = [terraform_data.boundary_guard]
}

resource "aws_service_discovery_service" "postgrest" {
  name = local.postgrest_discovery_name

  dns_config {
    namespace_id   = aws_service_discovery_private_dns_namespace.sb12.id
    routing_policy = "MULTIVALUE"

    dns_records {
      type = "A"
      ttl  = 10
    }

    dns_records {
      type = "SRV"
      ttl  = 10
    }
  }

  # ECS reports task health (from the container health check) to Cloud Map. failure_threshold
  # is deprecated (AWS always uses 1), so the block stays empty.
  health_check_custom_config {}

  tags = { Name = local.postgrest_name, Issue = "BORD-1108" }
}

# --- ECS

resource "aws_ecs_task_definition" "postgrest" {
  family                   = local.postgrest_name
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = "256"
  memory                   = "512"
  execution_role_arn       = aws_iam_role.postgrest_exec.arn
  task_role_arn            = aws_iam_role.postgrest_task.arn
  container_definitions    = jsonencode(local.postgrest_containers)

  # Earlier revisions stay ACTIVE for rollback (`aws ecs update-service --task-definition sb12-postgrest:<n>`).
  skip_destroy = true

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }

  tags = { Name = local.postgrest_name, Issue = "BORD-1108" }

  depends_on = [terraform_data.boundary_guard]
}

resource "aws_ecs_service" "postgrest" {
  name                = local.postgrest_name
  cluster             = aws_ecs_cluster.main.arn
  task_definition     = aws_ecs_task_definition.postgrest.arn
  desired_count       = var.postgrest_desired_count
  launch_type         = "FARGATE"
  platform_version    = "LATEST"
  scheduling_strategy = "REPLICA"

  # Stateless: a new task starts and turns healthy before the old one stops.
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200
  availability_zone_rebalancing      = "ENABLED"

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  deployment_controller {
    type = "ECS"
  }

  deployment_configuration {
    strategy = "ROLLING"
  }

  network_configuration {
    subnets          = [for key in sort(keys(aws_subnet.public)) : aws_subnet.public[key].id]
    security_groups  = [aws_security_group.postgrest.id]
    assign_public_ip = true
  }

  service_registries {
    registry_arn   = aws_service_discovery_service.postgrest.arn
    container_name = "proxy"
    container_port = local.postgrest_port
  }

  enable_execute_command  = false
  enable_ecs_managed_tags = true
  propagate_tags          = "SERVICE"
  wait_for_steady_state   = false

  tags = { Name = local.postgrest_name, Issue = "BORD-1108" }

  depends_on = [aws_iam_role_policy.postgrest_exec, aws_vpc_security_group_ingress_rule.aurora_from_postgrest]
}

# --- API Gateway HTTP API (public endpoint, AWS-managed TLS), VPC link to Cloud Map

resource "aws_apigatewayv2_api" "postgrest" {
  name          = local.postgrest_name
  description   = "Switchbord PostgREST bridge: ANY /rest/v1/{proxy+} through a VPC link to the sb12-postgrest tasks (BORD-1108)"
  protocol_type = "HTTP"
  tags          = { Name = local.postgrest_name, Issue = "BORD-1108" }

  depends_on = [terraform_data.boundary_guard]
}

resource "aws_apigatewayv2_vpc_link" "postgrest" {
  name               = local.postgrest_name
  subnet_ids         = [for key in sort(keys(aws_subnet.private)) : aws_subnet.private[key].id]
  security_group_ids = [aws_security_group.postgrest_vpclink.id]
  tags               = { Name = local.postgrest_name, Issue = "BORD-1108" }
}

resource "aws_apigatewayv2_integration" "postgrest" {
  api_id                 = aws_apigatewayv2_api.postgrest.id
  description            = "Cloud Map service sb12-postgrest.sb12-vpc.internal over the sb12-postgrest VPC link"
  integration_type       = "HTTP_PROXY"
  integration_method     = "ANY"
  connection_type        = "VPC_LINK"
  connection_id          = aws_apigatewayv2_vpc_link.postgrest.id
  integration_uri        = aws_service_discovery_service.postgrest.arn
  payload_format_version = "1.0"
  timeout_milliseconds   = 30000

  # "For private integrations, API Gateway includes the stage portion of the API endpoint in the
  # request to your backend resources ... To remove the stage name ..., use parameter mapping to
  # overwrite the request path to $request.path" (developer guide, HTTP API private integrations);
  # $request.path is "the request path, without the stage name" (parameter mapping). The task
  # therefore always receives /rest/v1/<proxy>, whatever the stage.
  request_parameters = {
    "overwrite:path" = "$request.path"
  }
}

resource "aws_apigatewayv2_route" "postgrest" {
  api_id             = aws_apigatewayv2_api.postgrest.id
  route_key          = "ANY /rest/v1/{proxy+}"
  target             = "integrations/${aws_apigatewayv2_integration.postgrest.id}"
  authorization_type = "NONE" # the bridge JWT is verified by the task (proxy prefilter + PostgREST)
}

resource "aws_apigatewayv2_stage" "sb12" {
  api_id      = aws_apigatewayv2_api.postgrest.id
  name        = "sb12"
  auto_deploy = true

  default_route_settings {
    throttling_burst_limit   = 200
    throttling_rate_limit    = 100
    detailed_metrics_enabled = false
  }

  # No query string, no header, no path beyond the route key: filters can carry phone numbers.
  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.postgrest_apigw.arn
    format = jsonencode({
      requestId          = "$context.requestId"
      requestTime        = "$context.requestTimeEpoch"
      routeKey           = "$context.routeKey"
      status             = "$context.status"
      responseLength     = "$context.responseLength"
      integrationStatus  = "$context.integrationStatus"
      integrationLatency = "$context.integrationLatency"
      responseLatency    = "$context.responseLatency"
      integrationError   = "$context.integrationErrorMessage"
    })
  }

  tags = { Name = "sb12-postgrest-sb12", Issue = "BORD-1108" }
}

# --- Outputs

output "postgrest_bridge_url" {
  description = "BRIDGE_URL for app and api (supabase-js keeps the /sb12 base path and appends /rest/v1/...)."
  value       = aws_apigatewayv2_stage.sb12.invoke_url
}

output "postgrest_internal_url" {
  description = "BRIDGE_URL for the worker (inside the VPC, Cloud Map private DNS)."
  value       = local.postgrest_internal_url
}

output "postgrest_secret_arns" {
  description = "Secret containers of the bridge (values are set out of band)."
  value = {
    jwt_secret  = aws_secretsmanager_secret.postgrest_jwt.arn
    db_password = aws_secretsmanager_secret.postgrest_db_password.arn
  }
}

output "postgrest_repository_urls" {
  description = "ECR repositories that infra/aws/postgrest/build-and-push.sh pushes to."
  value = {
    postgrest = aws_ecr_repository.postgrest.repository_url
    proxy     = aws_ecr_repository.postgrest_proxy.repository_url
  }
}

output "postgrest_service" {
  description = "ECS service, task definition and security group of the bridge."
  value = {
    service             = aws_ecs_service.postgrest.name
    task_definition_arn = aws_ecs_task_definition.postgrest.arn
    security_group_id   = aws_security_group.postgrest.id
    desired_count       = var.postgrest_desired_count
  }
}
