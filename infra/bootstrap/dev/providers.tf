provider "aws" {
  region              = "ap-northeast-1"
  allowed_account_ids = [var.account_id]

  default_tags {
    tags = {
      Project     = "gwlab"
      Environment = local.environment
      ManagedBy   = "terraform"
    }
  }
}
