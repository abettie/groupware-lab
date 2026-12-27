mock_provider "aws" {
  mock_resource "aws_s3_bucket" {
    defaults = { arn = "arn:aws:s3:::gwlab-files-test" }
  }
}

variables {
  account_id           = "000000000000"
  bucket_name          = "gwlab-files-test"
  cors_allowed_origins = ["https://gw.example.com"]
}

run "storage" {
  # terraform_data の prevent_destroy が後始末で止まるので、削除の保護は外す
  command = apply

  module {
    source = "../../modules/storage"
  }

  variables {
    deletion_protection = false
  }

  assert {
    condition = (
      aws_s3_bucket_public_access_block.this.block_public_acls &&
      aws_s3_bucket_public_access_block.this.block_public_policy &&
      aws_s3_bucket_public_access_block.this.ignore_public_acls &&
      aws_s3_bucket_public_access_block.this.restrict_public_buckets
    )
    error_message = "公開を防ぐ設定が欠けている"
  }

  assert {
    condition = (
      one(aws_s3_bucket_server_side_encryption_configuration.this.rule).apply_server_side_encryption_by_default[0].sse_algorithm == "AES256" &&
      aws_s3_bucket_versioning.this.versioning_configuration[0].status == "Enabled"
    )
    error_message = "暗号化か versioning の設定が違う"
  }

  assert {
    condition = (
      jsondecode(aws_s3_bucket_policy.tls_only[0].policy).Statement[0].Effect == "Deny" &&
      jsondecode(aws_s3_bucket_policy.tls_only[0].policy).Statement[0].Condition.Bool["aws:SecureTransport"] == "false"
    )
    error_message = "TLS でない通信を拒否していない"
  }

  assert {
    condition = (
      jsondecode(aws_s3_bucket_policy.tls_only[0].policy).Statement[0].Principal == "*" &&
      jsondecode(aws_s3_bucket_policy.tls_only[0].policy).Statement[0].Action == "s3:*" &&
      toset(jsondecode(aws_s3_bucket_policy.tls_only[0].policy).Statement[0].Resource) == toset([
        "arn:aws:s3:::gwlab-files-test", "arn:aws:s3:::gwlab-files-test/*",
      ])
    )
    error_message = "TLS の拒否の対象が欠けている"
  }

  assert {
    condition     = aws_s3_bucket_ownership_controls.this.rule[0].object_ownership == "BucketOwnerEnforced"
    error_message = "ACL が使える"
  }

  assert {
    condition = (
      one([for r in aws_s3_bucket_lifecycle_configuration.this.rule : r if r.id == "expire-old-versions"]).noncurrent_version_expiration[0].noncurrent_days == 7 &&
      one([for r in aws_s3_bucket_lifecycle_configuration.this.rule : r if r.id == "expire-old-versions"]).expiration[0].expired_object_delete_marker == true &&
      one(one([for r in aws_s3_bucket_lifecycle_configuration.this.rule : r if r.id == "intelligent-tiering"]).transition).storage_class == "INTELLIGENT_TIERING" &&
      # 現行の版を消す rule がない
      alltrue([for r in aws_s3_bucket_lifecycle_configuration.this.rule : alltrue([for e in r.expiration : coalesce(e.days, 0) == 0 && coalesce(e.date, "none") == "none"])])
    )
    error_message = "lifecycle の rule が違う"
  }

  assert {
    condition = (
      length(aws_s3_bucket_cors_configuration.this.cors_rule) == 1 &&
      one(aws_s3_bucket_cors_configuration.this.cors_rule).allowed_methods == toset(["PUT"]) &&
      one(aws_s3_bucket_cors_configuration.this.cors_rule).allowed_origins == toset(["https://gw.example.com"]) &&
      length(coalesce(one(aws_s3_bucket_cors_configuration.this.cors_rule).allowed_headers, [])) == 0 &&
      length(coalesce(one(aws_s3_bucket_cors_configuration.this.cors_rule).expose_headers, [])) == 0 &&
      one(aws_s3_bucket_cors_configuration.this.cors_rule).max_age_seconds == 3600
    )
    error_message = "CORS の設定が違う"
  }
}

run "rejects_wildcard_origin" {
  command = plan

  module {
    source = "../../modules/storage"
  }

  variables {
    cors_allowed_origins = ["https://*.example.com"]
  }

  expect_failures = [var.cors_allowed_origins]
}

run "rejects_origin_with_path" {
  command = plan

  module {
    source = "../../modules/storage"
  }

  variables {
    cors_allowed_origins = ["https://gw.example.com/"]
  }

  expect_failures = [var.cors_allowed_origins]
}

run "rejects_no_origin" {
  command = plan

  module {
    source = "../../modules/storage"
  }

  variables {
    cors_allowed_origins = []
  }

  expect_failures = [var.cors_allowed_origins]
}

run "rejects_http_origin" {
  command = plan

  module {
    source = "../../modules/storage"
  }

  variables {
    cors_allowed_origins = ["http://gw.example.com"]
  }

  expect_failures = [var.cors_allowed_origins]
}

run "rejects_force_destroy" {
  command = plan

  module {
    source = "../../modules/storage"
  }

  variables {
    force_destroy = true
  }

  expect_failures = [var.force_destroy]
}
