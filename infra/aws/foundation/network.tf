# VPC 10.42.0.0/16 across two AZs. Public subnets route to the internet gateway;
# private subnets have only the implicit VPC-local route. There is NO NAT gateway:
# anything that needs AWS APIs or the internet runs in a public subnet with a public IP.

resource "aws_vpc" "main" {
  cidr_block           = local.vpc_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = "sb12-vpc" }

  depends_on = [terraform_data.boundary_guard]
}

# The VPC's AWS-created default security group keeps no rules; nothing may use it.
resource "aws_default_security_group" "default" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "sb12-default-deny" }
}

resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "sb12-igw" }
}

resource "aws_subnet" "public" {
  for_each = local.zones

  vpc_id                  = aws_vpc.main.id
  availability_zone       = each.value.az
  cidr_block              = each.value.public_cidr
  map_public_ip_on_launch = false # public IPs are requested explicitly per instance/task
  tags                    = { Name = "sb12-public-${each.key}", Tier = "public" }
}

resource "aws_subnet" "private" {
  for_each = local.zones

  vpc_id                  = aws_vpc.main.id
  availability_zone       = each.value.az
  cidr_block              = each.value.private_cidr
  map_public_ip_on_launch = false
  tags                    = { Name = "sb12-private-${each.key}", Tier = "private" }
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "sb12-public" }
}

resource "aws_route" "public_internet" {
  route_table_id         = aws_route_table.public.id
  destination_cidr_block = "0.0.0.0/0"
  gateway_id             = aws_internet_gateway.main.id
}

resource "aws_route_table" "private" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "sb12-private" }
}

resource "aws_route_table_association" "public" {
  for_each = aws_subnet.public

  subnet_id      = each.value.id
  route_table_id = aws_route_table.public.id
}

resource "aws_route_table_association" "private" {
  for_each = aws_subnet.private

  subnet_id      = each.value.id
  route_table_id = aws_route_table.private.id
}

# --- Security groups. Rules are separate resources; Terraform strips AWS's default
# allow-all egress from each group, so only the rules below exist.

resource "aws_security_group" "worker" {
  name        = "sb12-worker"
  description = "sb12 worker tasks: no ingress, all egress"
  vpc_id      = aws_vpc.main.id
  tags        = { Name = "sb12-worker" }
}

resource "aws_vpc_security_group_egress_rule" "worker_all" {
  security_group_id = aws_security_group.worker.id
  description       = "All egress (no NAT; AWS APIs and Meta via public IP)"
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
  tags              = { Name = "sb12-worker-egress-all" }
}

resource "aws_security_group" "restore" {
  name        = "sb12-restore"
  description = "sb12 restore host: no ingress (SSM only), all egress"
  vpc_id      = aws_vpc.main.id
  tags        = { Name = "sb12-restore" }
}

resource "aws_vpc_security_group_egress_rule" "restore_all" {
  security_group_id = aws_security_group.restore.id
  description       = "All egress (SSM, S3 and dnf repos via the internet gateway)"
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
  tags              = { Name = "sb12-restore-egress-all" }
}

resource "aws_security_group" "aurora" {
  name        = "sb12-aurora"
  description = "sb12 Aurora: PostgreSQL 5432 from sb12-worker and sb12-restore only; no egress"
  vpc_id      = aws_vpc.main.id
  tags        = { Name = "sb12-aurora" }
}

resource "aws_vpc_security_group_ingress_rule" "aurora_from_worker" {
  security_group_id            = aws_security_group.aurora.id
  description                  = "PostgreSQL from sb12-worker"
  referenced_security_group_id = aws_security_group.worker.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  tags                         = { Name = "sb12-aurora-from-worker" }
}

resource "aws_vpc_security_group_ingress_rule" "aurora_from_restore" {
  security_group_id            = aws_security_group.aurora.id
  description                  = "PostgreSQL from sb12-restore"
  referenced_security_group_id = aws_security_group.restore.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  tags                         = { Name = "sb12-aurora-from-restore" }
}
