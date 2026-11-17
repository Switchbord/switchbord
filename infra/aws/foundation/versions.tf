# Pins stay in lockstep with ../toolchain.json (Terraform 1.11.4, AWS provider 6.21.0).
terraform {
  required_version = "= 1.11.4"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "= 6.21.0"
    }
  }

  # The state bucket is created by ../scripts/bootstrap_state_bucket.sh (AWS CLI),
  # not by Terraform. Locking uses S3-native lock files; there is no DynamoDB table.
  backend "s3" {
    bucket              = "sb12-tfstate-311011099108-eu-south-1"
    key                 = "sb12/foundation/terraform.tfstate"
    region              = "eu-south-1"
    encrypt             = true
    use_lockfile        = true
    allowed_account_ids = ["311011099108"]
  }
}
