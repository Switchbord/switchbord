# Private S3 buckets. Shared baseline for both: BucketOwnerEnforced (no ACLs), all four
# public access blocks, SSE-S3, versioning and a TLS-only bucket policy.

resource "aws_s3_bucket" "this" {
  for_each = local.buckets

  bucket        = each.value
  force_destroy = false
  tags          = { Name = each.value, DataClass = each.key }

  depends_on = [terraform_data.boundary_guard]

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_ownership_controls" "this" {
  for_each = aws_s3_bucket.this

  bucket = each.value.bucket
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_public_access_block" "this" {
  for_each = aws_s3_bucket.this

  bucket                  = each.value.bucket
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "this" {
  for_each = aws_s3_bucket.this

  bucket = each.value.bucket
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_versioning" "this" {
  for_each = aws_s3_bucket.this

  bucket = each.value.bucket
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_policy" "this" {
  for_each = aws_s3_bucket.this

  bucket = each.value.bucket
  policy = local.bucket_policies[each.key]

  depends_on = [aws_s3_bucket_public_access_block.this]
}

locals {
  tls_only_statement = {
    for key, arn in local.bucket_arns : key => {
      Sid       = "DenyInsecureTransport"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = [arn, "${arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }
  }

  bucket_policies = {
    media = jsonencode({
      Version   = "2012-10-17"
      Statement = [local.tls_only_statement["media"]]
    })

    # backups also holds the Supabase custody dumps (PII):
    # - DenyOutsideAccount: no principal of another account, whatever a future grant says.
    #   AWS service principals are exempt (BoolIfExists), so S3-internal features keep working;
    #   anonymous requests carry neither key and are denied.
    # - DenyObjectDeletionExceptAdmin: only backups_admin_role_arns may delete objects,
    #   versions or their tags. Lifecycle expiry is run by S3 itself and is not affected.
    #   Lock-out is impossible: the admin role keeps every right, and the account root user
    #   can always delete or replace a bucket policy.
    backups = jsonencode({
      Version = "2012-10-17"
      Statement = [
        local.tls_only_statement["backups"],
        {
          Sid       = "DenyOutsideAccount"
          Effect    = "Deny"
          Principal = "*"
          Action    = "s3:*"
          Resource  = [local.bucket_arns["backups"], "${local.bucket_arns["backups"]}/*"]
          Condition = {
            StringNotEquals = { "aws:PrincipalAccount" = local.account_id }
            BoolIfExists    = { "aws:PrincipalIsAWSService" = "false" }
          }
        },
        {
          Sid       = "DenyObjectDeletionExceptAdmin"
          Effect    = "Deny"
          Principal = "*"
          Action    = "s3:DeleteObject*"
          Resource  = "${local.bucket_arns["backups"]}/*"
          Condition = { ArnNotEquals = { "aws:PrincipalArn" = var.backups_admin_role_arns } }
        },
      ]
    })
  }
}

# --- media: browser GET/PUT/HEAD (presigned URLs) from the app and local dev.
resource "aws_s3_bucket_cors_configuration" "media" {
  bucket = aws_s3_bucket.this["media"].bucket

  cors_rule {
    allowed_methods = ["GET", "PUT", "HEAD"]
    allowed_origins = local.media_cors_origins
    allowed_headers = ["*"]
    expose_headers  = ["ETag"]
    max_age_seconds = 3000
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "media" {
  bucket = aws_s3_bucket.this["media"].bucket

  rule {
    id     = "expire-noncurrent-30d"
    status = "Enabled"
    filter {}

    noncurrent_version_expiration {
      noncurrent_days = 30
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  depends_on = [aws_s3_bucket_versioning.this]
}

# --- backups: never public; Supabase dumps move to Glacier Instant Retrieval after 30 days.
resource "aws_s3_bucket_lifecycle_configuration" "backups" {
  bucket = aws_s3_bucket.this["backups"].bucket

  rule {
    id     = "supabase-to-glacier-ir-30d"
    status = "Enabled"
    filter {
      prefix = "supabase/"
    }

    transition {
      days          = 30
      storage_class = "GLACIER_IR"
    }
  }

  rule {
    id     = "abort-incomplete-multipart-7d"
    status = "Enabled"
    filter {}

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  # A deleted or overwritten dump must not linger as a hidden noncurrent version forever.
  # Note: GLACIER_IR bills at least 90 days (and 128 KB per object), so a version that
  # expires earlier still pays the remainder.
  rule {
    id     = "expire-noncurrent-30d"
    status = "Enabled"
    filter {}

    noncurrent_version_expiration {
      noncurrent_days = 30
    }

    expiration {
      expired_object_delete_marker = true
    }
  }

  depends_on = [aws_s3_bucket_versioning.this]
}
