terraform {
  # bucket と allowed_account_ids は書かず、init で -backend-config=backend.hcl から渡す
  backend "s3" {
    key          = "prod/bootstrap.tfstate"
    region       = "ap-northeast-1"
    encrypt      = true
    use_lockfile = true
  }
}
