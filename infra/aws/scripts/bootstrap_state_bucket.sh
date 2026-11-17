#!/usr/bin/env bash
# One-time, idempotent CLI bootstrap of the sb12 Terraform state bucket.
#
# Terraform cannot create the bucket that holds its own state, so this script does,
# with the same baseline as every sb12 bucket: SSE-S3, versioning, all four public
# access blocks, BucketOwnerEnforced and a TLS-only bucket policy. Re-running it
# re-applies the settings and prints a read-back. Locking uses S3-native lock files
# (backend use_lockfile = true); there is no DynamoDB table.
#
# Usage: AWS_PROFILE=switchbord-lab infra/aws/scripts/bootstrap_state_bucket.sh
set -euo pipefail

export AWS_PROFILE="${AWS_PROFILE:-switchbord-lab}"
export AWS_PAGER=""
EXPECTED_ACCOUNT="311011099108"
REGION="eu-south-1"
BUCKET="sb12-tfstate-${EXPECTED_ACCOUNT}-${REGION}"
OWNER=(--expected-bucket-owner "$EXPECTED_ACCOUNT")
export AWS_REGION="$REGION"

account="$(aws sts get-caller-identity --query Account --output text)"
if [[ "$account" != "$EXPECTED_ACCOUNT" ]]; then
  echo "Refusing: caller account ${account} is not ${EXPECTED_ACCOUNT}." >&2
  exit 1
fi

if aws s3api head-bucket --bucket "$BUCKET" "${OWNER[@]}" >/dev/null 2>&1; then
  echo "Bucket ${BUCKET} already exists in ${EXPECTED_ACCOUNT}; re-applying baseline."
else
  # Fails with BucketAlreadyExists if the name is taken by another account.
  aws s3api create-bucket \
    --bucket "$BUCKET" \
    --create-bucket-configuration "LocationConstraint=${REGION}" \
    --object-ownership BucketOwnerEnforced >/dev/null
  aws s3api wait bucket-exists --bucket "$BUCKET" "${OWNER[@]}"
  echo "Created ${BUCKET}."
fi

aws s3api put-public-access-block --bucket "$BUCKET" "${OWNER[@]}" \
  --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-ownership-controls --bucket "$BUCKET" "${OWNER[@]}" \
  --ownership-controls 'Rules=[{ObjectOwnership=BucketOwnerEnforced}]'
aws s3api put-bucket-encryption --bucket "$BUCKET" "${OWNER[@]}" \
  --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"},"BucketKeyEnabled":false}]}'
aws s3api put-bucket-versioning --bucket "$BUCKET" "${OWNER[@]}" \
  --versioning-configuration Status=Enabled

policy=$(cat <<JSON
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyInsecureTransport",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:*",
      "Resource": ["arn:aws:s3:::${BUCKET}", "arn:aws:s3:::${BUCKET}/*"],
      "Condition": {"Bool": {"aws:SecureTransport": "false"}}
    }
  ]
}
JSON
)
aws s3api put-bucket-policy --bucket "$BUCKET" "${OWNER[@]}" --policy "$policy"
aws s3api put-bucket-tagging --bucket "$BUCKET" "${OWNER[@]}" --tagging \
  'TagSet=[{Key=Project,Value=switchbord},{Key=Stack,Value=sb12-bootstrap},{Key=Environment,Value=lab},{Key=ManagedBy,Value=cli-bootstrap},{Key=Source,Value=infra/aws/scripts/bootstrap_state_bucket.sh},{Key=Issue,Value=BORD-1106}]'

echo "--- read-back ${BUCKET}"
aws s3api get-bucket-location --bucket "$BUCKET" "${OWNER[@]}" --output json
aws s3api get-public-access-block --bucket "$BUCKET" "${OWNER[@]}" --output json
aws s3api get-bucket-ownership-controls --bucket "$BUCKET" "${OWNER[@]}" --output json
aws s3api get-bucket-encryption --bucket "$BUCKET" "${OWNER[@]}" --output json
aws s3api get-bucket-versioning --bucket "$BUCKET" "${OWNER[@]}" --output json
aws s3api get-bucket-policy --bucket "$BUCKET" "${OWNER[@]}" --query Policy --output text
aws s3api get-bucket-policy-status --bucket "$BUCKET" "${OWNER[@]}" --output json
