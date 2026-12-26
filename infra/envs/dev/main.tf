# 別の環境用のアカウントに apply しないように、bootstrap が作った印を確かめる
data "aws_ssm_parameter" "environment" {
  name = "/gwlab/environment"

  lifecycle {
    postcondition {
      condition     = self.insecure_value == local.environment
      error_message = "この AWS アカウントは ${local.environment} 用ではない。"
    }
  }
}

module "network" {
  source = "../../modules/network"

  name     = "gwlab"
  vpc_cidr = local.vpc_cidr
  az_ids   = local.az_ids

  # -target を指定しても、印の検査が外れないようにする
  depends_on = [data.aws_ssm_parameter.environment]
}
