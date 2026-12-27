provider "aws" {
  region     = "ap-northeast-1"
  access_key = "test"
  secret_key = "test"

  # 手元の ~/.aws を読まない
  shared_config_files      = ["/dev/null"]
  shared_credentials_files = ["/dev/null"]
  allowed_account_ids      = ["000000000000"]

  s3_use_path_style           = true
  skip_credentials_validation = true
  skip_metadata_api_check     = true
  skip_region_validation      = true

  # S3 Control の host 名(000000000000.floci.localhost)は、名前解決せず Floci に送る。
  # endpoints に書き忘れた service は、誰も待ち受けない port に向けて失敗させる。
  http_proxy  = var.endpoint
  https_proxy = "http://127.0.0.1:1"
  no_proxy    = "127.0.0.1"

  endpoints {
    cloudwatchlogs = var.endpoint
    ec2            = var.endpoint
    ecs            = var.endpoint
    elbv2          = var.endpoint
    events         = var.endpoint
    iam            = var.endpoint
    kms            = var.endpoint
    rds            = var.endpoint
    s3             = var.endpoint
    s3control      = replace(var.endpoint, "127.0.0.1", "floci.localhost")
    scheduler      = var.endpoint
    secretsmanager = var.endpoint
    sesv2          = var.endpoint
    ssm            = var.endpoint
    sts            = var.endpoint
  }
}
