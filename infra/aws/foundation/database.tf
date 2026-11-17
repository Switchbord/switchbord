# Aurora PostgreSQL Serverless v2, private, encrypted, auto-pausing (lab: min 0 ACU).
# The master password is generated and stored by RDS in Secrets Manager
# (manage_master_user_password); no password is in configuration, plan or state.

resource "aws_db_subnet_group" "aurora" {
  name        = "sb12-aurora"
  description = "sb12 Aurora private subnets (2 AZs, no internet route)"
  subnet_ids  = [for subnet in aws_subnet.private : subnet.id]
  tags        = { Name = "sb12-aurora" }
}

resource "aws_rds_cluster" "main" {
  cluster_identifier = "sb12-aurora"
  engine             = "aurora-postgresql"
  engine_mode        = "provisioned"
  engine_version     = var.aurora_engine_version

  # "postgres" matches the owner role in Supabase dumps, so a restore keeps ownership
  # statements intact. Credentials live only in the RDS-managed secret.
  master_username             = "postgres"
  manage_master_user_password = true

  db_subnet_group_name   = aws_db_subnet_group.aurora.name
  vpc_security_group_ids = [aws_security_group.aurora.id]
  port                   = 5432
  network_type           = "IPV4"

  storage_encrypted                   = true
  iam_database_authentication_enabled = false
  enable_http_endpoint                = false

  backup_retention_period      = 7
  preferred_backup_window      = "01:00-02:00"
  preferred_maintenance_window = "sun:02:30-sun:03:30"
  copy_tags_to_snapshot        = true
  deletion_protection          = true
  skip_final_snapshot          = false
  final_snapshot_identifier    = "sb12-aurora-final"
  allow_major_version_upgrade  = false

  serverlessv2_scaling_configuration {
    min_capacity             = var.aurora_min_acu
    max_capacity             = var.aurora_max_acu
    seconds_until_auto_pause = var.aurora_seconds_until_auto_pause
  }

  tags = { Name = "sb12-aurora" }

  depends_on = [terraform_data.boundary_guard]

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_rds_cluster_instance" "writer" {
  identifier         = "sb12-aurora-writer"
  cluster_identifier = aws_rds_cluster.main.cluster_identifier
  instance_class     = "db.serverless"
  engine             = aws_rds_cluster.main.engine
  engine_version     = aws_rds_cluster.main.engine_version

  db_subnet_group_name         = aws_db_subnet_group.aurora.name
  publicly_accessible          = false
  performance_insights_enabled = false
  monitoring_interval          = 0
  auto_minor_version_upgrade   = false
  promotion_tier               = 0
  copy_tags_to_snapshot        = true

  tags = { Name = "sb12-aurora-writer" }
}
