locals {
  # Lab boundary (Organisation SCP allows eu-south-1 only). Changing either value is a
  # new review, not an edit: the backend, provider and guard below all pin them.
  account_id = "311011099108"
  region     = "eu-south-1"
  partition  = data.aws_partition.current.partition

  vpc_cidr = "10.42.0.0/16"
  zones = {
    a = { az = "eu-south-1a", public_cidr = "10.42.0.0/20", private_cidr = "10.42.128.0/20" }
    b = { az = "eu-south-1b", public_cidr = "10.42.16.0/20", private_cidr = "10.42.144.0/20" }
  }

  buckets = {
    media   = "sb12-media-${local.account_id}-${local.region}"
    backups = "sb12-backups-${local.account_id}-${local.region}"
  }
  bucket_arns = { for key, name in local.buckets : key => "arn:${local.partition}:s3:::${name}" }

  media_cors_origins = ["https://app.switchbord.ai", "http://localhost:3000"]

  tags = {
    Project     = "switchbord"
    Stack       = "sb12-foundation"
    Environment = "lab"
    ManagedBy   = "terraform"
    Repository  = "Switchbord/switchbord"
    Source      = "infra/aws/foundation"
    Issue       = "BORD-1106"
  }
}

data "aws_caller_identity" "current" {}
data "aws_region" "current" {}
data "aws_partition" "current" {}

# Fails the plan (data sources are read at plan time) if the credentials, region or
# workspace drift from the lab boundary. allowed_account_ids is the first line of defence.
resource "terraform_data" "boundary_guard" {
  input = "${local.account_id}/${local.region}"

  lifecycle {
    precondition {
      condition     = terraform.workspace == "default"
      error_message = "Use the default workspace; this root is one fixed account/region."
    }
    precondition {
      condition     = data.aws_caller_identity.current.account_id == local.account_id
      error_message = "Authenticated AWS account is not the sb12 lab account."
    }
    precondition {
      condition     = data.aws_region.current.region == local.region
      error_message = "Provider region is not eu-south-1."
    }
  }
}
