# One-off restore host (S1 dump -> Aurora). Reached only through SSM Session Manager:
# public subnet + public IP for SSM/S3/dnf egress without a NAT gateway, no ingress rules.
# Set restore_host_enabled = false and apply to remove the host, its role and profile.

locals {
  restore_count = var.restore_host_enabled ? 1 : 0
}

data "aws_ssm_parameter" "al2023_arm64" {
  count = local.restore_count
  name  = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}

data "aws_iam_policy_document" "ec2_assume" {
  statement {
    sid     = "Ec2AssumeRole"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "restore" {
  count = local.restore_count

  name                 = "sb12-restore"
  description          = "sb12 restore host: SSM managed instance, read the sb12 backups bucket, read the Aurora master secret."
  assume_role_policy   = data.aws_iam_policy_document.ec2_assume.json
  max_session_duration = 3600
  tags                 = { Name = "sb12-restore" }

  depends_on = [terraform_data.boundary_guard]
}

resource "aws_iam_role_policy_attachment" "restore_ssm" {
  count = local.restore_count

  role       = aws_iam_role.restore[0].name
  policy_arn = "arn:${local.partition}:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

data "aws_iam_policy_document" "restore" {
  statement {
    sid       = "BackupsReadObjects"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["${local.bucket_arns["backups"]}/*"]
  }

  statement {
    sid       = "BackupsList"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = [local.bucket_arns["backups"]]
  }

  statement {
    sid       = "AuroraMasterSecret"
    effect    = "Allow"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_rds_cluster.main.master_user_secret[0].secret_arn]
  }
}

resource "aws_iam_role_policy" "restore" {
  count = local.restore_count

  name   = "sb12-restore"
  role   = aws_iam_role.restore[0].name
  policy = data.aws_iam_policy_document.restore.json
}

resource "aws_iam_instance_profile" "restore" {
  count = local.restore_count

  name = "sb12-restore"
  role = aws_iam_role.restore[0].name
  tags = { Name = "sb12-restore" }
}

resource "aws_instance" "restore" {
  count = local.restore_count

  ami                         = data.aws_ssm_parameter.al2023_arm64[0].insecure_value
  instance_type               = "t4g.small"
  subnet_id                   = aws_subnet.public["a"].id
  associate_public_ip_address = true
  vpc_security_group_ids      = [aws_security_group.restore.id]
  iam_instance_profile        = aws_iam_instance_profile.restore[0].name
  monitoring                  = false

  user_data                   = file("${path.module}/templates/restore-host-user-data.sh")
  user_data_replace_on_change = false

  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
    instance_metadata_tags      = "disabled"
  }

  root_block_device {
    volume_type           = "gp3"
    volume_size           = 150
    encrypted             = true
    delete_on_termination = true
    tags                  = { Name = "sb12-restore-root" }
  }

  tags = { Name = "sb12-restore" }

  lifecycle {
    # A newer AL2023 AMI must not replace a host in the middle of a restore.
    ignore_changes = [ami]
  }
}
