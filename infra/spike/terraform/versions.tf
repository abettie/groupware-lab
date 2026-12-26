terraform {
  required_version = ">= 1.14"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.75.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "3.7.2"
    }
  }

  # state には生成した秘密の値が入るので、commit しない .work/ に置く。
  backend "local" {
    path = "../.work/terraform.tfstate"
  }
}

variable "endpoint" {
  description = "Floci の endpoint"
  type        = string

  validation {
    condition     = can(regex("^http://127\\.0\\.0\\.1:[0-9]+$", var.endpoint))
    error_message = "実 AWS に接続しないため、endpoint は http://127.0.0.1:<port> だけを許可する。"
  }
}

provider "aws" {
  region     = "ap-northeast-1"
  access_key = "test"
  secret_key = "test"

  s3_use_path_style           = true
  skip_credentials_validation = true
  skip_metadata_api_check     = true
  skip_region_validation      = true
  allowed_account_ids         = ["000000000000"]

  endpoints {
    cloudfront     = var.endpoint
    cloudwatchlogs = var.endpoint
    cognitoidp     = var.endpoint
    ec2            = var.endpoint
    ecs            = var.endpoint
    elasticache    = var.endpoint
    elbv2          = var.endpoint
    iam            = var.endpoint
    kms            = var.endpoint
    rds            = var.endpoint
    s3             = var.endpoint
    # S3 Control は host 名の先頭に account ID を付けるので、IP address の endpoint では名前解決できない。
    # localhost.floci.io は、公開 DNS で 127.0.0.1(と ::1)を返す。
    s3control      = replace(var.endpoint, "127.0.0.1", "localhost.floci.io")
    scheduler      = var.endpoint
    secretsmanager = var.endpoint
    sesv2          = var.endpoint
    sqs            = var.endpoint
    ssm            = var.endpoint
    sts            = var.endpoint
  }
}
