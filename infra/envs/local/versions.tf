terraform {
  required_version = ">= 1.14"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.75.0"
    }
  }

  # state は worktree ごとに、commit しない .local/ に置く
  backend "local" {
    path = "../../../.local/terraform.tfstate"
  }
}
