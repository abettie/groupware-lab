mock_provider "aws" {
  mock_data "aws_region" {
    defaults = { region = "ap-northeast-1" }
  }

  mock_data "aws_caller_identity" {
    defaults = { account_id = "000000000000" }
  }
}

variables {
  account_id                 = "000000000000"
  name                       = "gwlab"
  files_bucket_arn           = "arn:aws:s3:::gwlab-files-test"
  mail_sender_address        = "no-reply@gw.example.com"
  mail_configuration_set_arn = "arn:aws:ses:ap-northeast-1:000000000000:configuration-set/gwlab"
}

run "permissions" {
  command = plan

  module {
    source = "../../modules/permissions"
  }

  assert {
    condition = alltrue(flatten([
      for p in aws_iam_policy.this : [
        for s in jsondecode(p.policy).Statement : [
          for a in flatten([s.Action]) : !strcontains(a, "*")
        ]
      ]
    ]))
    error_message = "wildcard の Action がある"
  }

  assert {
    condition = (
      toset(flatten([for s in jsondecode(aws_iam_policy.this["api"].policy).Statement : s.Action])) == toset([
        "ssm:GetParameter", "s3:GetObject", "s3:GetObjectVersion", "s3:PutObject",
        "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts",
      ]) &&
      toset(flatten([for s in jsondecode(aws_iam_policy.this["api"].policy).Statement : [s.Resource]])) == toset([
        "arn:aws:ssm:ap-northeast-1:000000000000:parameter/groupware-lab/app/*",
        "arn:aws:s3:::gwlab-files-test/tenants/*",
      ])
    )
    error_message = "api の権限が違う(ops の path や削除を許可していないか)"
  }

  assert {
    condition = (
      toset(flatten([for s in jsondecode(aws_iam_policy.this["worker"].policy).Statement : s.Action])) == toset([
        "ssm:GetParameter", "s3:DeleteObject", "s3:AbortMultipartUpload", "ses:SendEmail",
      ]) &&
      jsondecode(aws_iam_policy.this["worker"].policy).Statement[0].Resource == "arn:aws:ssm:ap-northeast-1:000000000000:parameter/groupware-lab/app/*" &&
      jsondecode(aws_iam_policy.this["worker"].policy).Statement[1].Resource == "arn:aws:s3:::gwlab-files-test/tenants/*"
    )
    error_message = "worker の権限が違う(旧版の削除を許可していないか)"
  }

  assert {
    condition = (
      jsondecode(aws_iam_policy.this["worker"].policy).Statement[2].Condition == { StringEquals = { "ses:FromAddress" = "no-reply@gw.example.com" } } &&
      jsondecode(aws_iam_policy.this["worker"].policy).Statement[2].Resource == [
        "arn:aws:ses:ap-northeast-1:000000000000:identity/*",
        "arn:aws:ses:ap-northeast-1:000000000000:configuration-set/gwlab",
      ]
    )
    error_message = "送信元を絞っていない"
  }

  assert {
    condition = (
      length(jsondecode(aws_iam_policy.this["ops"].policy).Statement) == 2 &&
      jsondecode(aws_iam_policy.this["ops"].policy).Statement[0].Resource == "arn:aws:ssm:ap-northeast-1:000000000000:parameter/groupware-lab/*" &&
      toset(jsondecode(aws_iam_policy.this["ops"].policy).Statement[0].Action) == toset(["ssm:GetParameter", "ssm:PutParameter"]) &&
      jsondecode(aws_iam_policy.this["ops"].policy).Statement[1].Effect == "Deny" &&
      jsondecode(aws_iam_policy.this["ops"].policy).Statement[1].Resource == "arn:aws:ssm:ap-northeast-1:000000000000:parameter/gwlab/environment" &&
      toset(jsondecode(aws_iam_policy.this["ops"].policy).Statement[1].Action) == toset(["ssm:PutParameter", "ssm:DeleteParameter", "ssm:DeleteParameters"])
    )
    error_message = "ops の権限か、環境の印の Deny が違う"
  }
}
