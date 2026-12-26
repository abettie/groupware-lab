# API の task role の権限。共通 DB とテナント DB の password を SSM から読む。
# 範囲は AWS の policy(infra/modules/permissions の ReadAppParameters)と同じにする
data "aws_region" "current" {}

data "aws_caller_identity" "current" {}

resource "aws_iam_role_policy" "api_parameters" {
  count = var.app_image == null ? 0 : 1

  name = "read-app-parameters"
  # modules/api の task role
  role = "gwlab-task"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["ssm:GetParameter"]
      Resource = "arn:aws:ssm:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:parameter/groupware-lab/app/*"
    }]
  })

  depends_on = [module.api]
}
