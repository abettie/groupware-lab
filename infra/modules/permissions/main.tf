# アプリの IAM policy。role は、API などを動かす側が作って付ける
terraform {
  required_providers {
    aws = {
      source = "hashicorp/aws"
    }
  }
}

data "aws_region" "current" {}

data "aws_caller_identity" "current" {}

locals {
  arn_suffix = "${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}"
  parameters = "arn:aws:ssm:${local.arn_suffix}:parameter"
  # アプリが扱うのは、テナントのファイルだけ
  tenant_files = "${var.files_bucket_arn}/tenants/*"

  read_app_parameters = {
    Sid      = "ReadAppParameters"
    Effect   = "Allow"
    Action   = ["ssm:GetParameter"]
    Resource = "${local.parameters}/groupware-lab/app/*"
  }

  statements = {
    api = [
      local.read_app_parameters,
      {
        Sid    = "ReadWriteFiles"
        Effect = "Allow"
        Action = [
          "s3:GetObject",
          "s3:GetObjectVersion",
          "s3:AbortMultipartUpload",
          "s3:ListMultipartUploadParts",
        ]
        Resource = local.tenant_files
      },
      # 上書きされた中身は旧版になって期限で消えるので、If-None-Match のない書き込みは拒む
      {
        Sid       = "CreateFiles"
        Effect    = "Allow"
        Action    = ["s3:PutObject"]
        Resource  = local.tenant_files
        Condition = { Null = { "s3:if-none-match" = "false" } }
      },
      # 分割送信の開始と part には、header を付けられない
      merge(
        {
          Sid      = "UploadParts"
          Effect   = "Allow"
          Action   = ["s3:PutObject"]
          Resource = local.tenant_files
        },
        { for key, value in { Condition = { Bool = { "s3:ObjectCreationOperation" = "false" } } } :
          key => value if var.restrict_multipart_upload
        },
      ),
    ]
    worker = [
      local.read_app_parameters,
      {
        # 旧版は消せないようにして、誤りや乗っ取りで消されても戻せるようにする
        Sid      = "DeleteFiles"
        Effect   = "Allow"
        Action   = ["s3:DeleteObject", "s3:AbortMultipartUpload"]
        Resource = local.tenant_files
      },
      # sandbox では宛先の identity にも権限が要るので、identity は絞らず、送信元を条件で絞る
      merge(
        {
          Sid    = "SendMail"
          Effect = "Allow"
          Action = ["ses:SendEmail"]
          # Floci は SendEmail の resource を "*" として評価するので、ARN では許可にならない
          Resource = var.restrict_mail_sender ? [
            "arn:aws:ses:${local.arn_suffix}:identity/*",
            var.mail_configuration_set_arn,
          ] : ["*"]
        },
        { for key, value in { Condition = { StringEquals = { "ses:FromAddress" = var.mail_sender_address } } } :
          key => value if var.restrict_mail_sender
        },
      ),
      # ops を起動する event を送るだけで、ECS の task を起動する権限は持たせない
      {
        Sid      = "RequestProvisioning"
        Effect   = "Allow"
        Action   = ["events:PutEvents"]
        Resource = "arn:aws:events:${local.arn_suffix}:event-bus/default"
        # 1 回の request の全 entry の値が渡る。値のない request は Null で拒否する
        Condition = {
          "ForAllValues:StringEquals" = {
            "events:source"      = "groupware-lab"
            "events:detail-type" = "tenant.provisioning_requested"
          }
          Null = {
            "events:source"      = "false"
            "events:detail-type" = "false"
          }
        }
      },
    ]
    ops = [
      {
        Sid      = "ReadWriteParameters"
        Effect   = "Allow"
        Action   = ["ssm:GetParameter", "ssm:PutParameter"]
        Resource = "${local.parameters}/groupware-lab/*"
      },
      {
        # password は作るだけで、書き換えない
        Sid       = "DenyParameterOverwrite"
        Effect    = "Deny"
        Action    = ["ssm:PutParameter"]
        Resource  = "${local.parameters}/groupware-lab/*"
        Condition = { StringEquals = { "ssm:Overwrite" = "true" } }
      },
      {
        Sid      = "DenyEnvironmentMarkerChange"
        Effect   = "Deny"
        Action   = ["ssm:PutParameter", "ssm:DeleteParameter", "ssm:DeleteParameters"]
        Resource = "${local.parameters}/gwlab/environment"
      },
    ]
  }
}

resource "aws_iam_policy" "this" {
  for_each = local.statements

  name = "${var.name}-${each.key}"
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = each.value
  })
}
