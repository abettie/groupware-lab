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
        "events:PutEvents",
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
      jsondecode(aws_iam_policy.this["worker"].policy).Statement[3].Action == ["events:PutEvents"] &&
      jsondecode(aws_iam_policy.this["worker"].policy).Statement[3].Resource == "arn:aws:events:ap-northeast-1:000000000000:event-bus/default" &&
      jsondecode(aws_iam_policy.this["worker"].policy).Statement[3].Condition == {
        "ForAllValues:StringEquals" = {
          "events:source"      = "groupware-lab"
          "events:detail-type" = "tenant.provisioning_requested"
        }
        Null = {
          "events:source"      = "false"
          "events:detail-type" = "false"
        }
      }
    )
    error_message = "worker が、ops の起動のほかの event を送れる"
  }

  # ECS の task を起動できると、command を差し替えて ops の権限を使える
  assert {
    condition = alltrue(flatten([
      for key in ["api", "worker"] : [
        for s in jsondecode(aws_iam_policy.this[key].policy).Statement : [
          for a in s.Action : !startswith(a, "ecs:") && !startswith(a, "iam:")
        ]
      ]
    ]))
    error_message = "api か worker に ECS か IAM の権限がある"
  }

  assert {
    condition = (
      length(jsondecode(aws_iam_policy.this["ops"].policy).Statement) == 3 &&
      jsondecode(aws_iam_policy.this["ops"].policy).Statement[0].Resource == "arn:aws:ssm:ap-northeast-1:000000000000:parameter/groupware-lab/*" &&
      toset(jsondecode(aws_iam_policy.this["ops"].policy).Statement[0].Action) == toset(["ssm:GetParameter", "ssm:PutParameter"]) &&
      jsondecode(aws_iam_policy.this["ops"].policy).Statement[2].Effect == "Deny" &&
      jsondecode(aws_iam_policy.this["ops"].policy).Statement[2].Resource == "arn:aws:ssm:ap-northeast-1:000000000000:parameter/gwlab/environment" &&
      toset(jsondecode(aws_iam_policy.this["ops"].policy).Statement[2].Action) == toset(["ssm:PutParameter", "ssm:DeleteParameter", "ssm:DeleteParameters"])
    )
    error_message = "ops の権限か、環境の印の Deny が違う"
  }

  assert {
    condition = (
      length([for s in jsondecode(aws_iam_policy.this["api"].policy).Statement : s if contains(s.Action, "s3:PutObject")]) == 2 &&
      toset([for s in jsondecode(aws_iam_policy.this["api"].policy).Statement : jsonencode(s.Condition) if contains(s.Action, "s3:PutObject")]) == toset([
        jsonencode({ Null = { "s3:if-none-match" = "false" } }),
        jsonencode({ Bool = { "s3:ObjectCreationOperation" = "false" } }),
      ])
    )
    error_message = "api が object を上書きできる"
  }

  assert {
    condition = (
      jsondecode(aws_iam_policy.this["ops"].policy).Statement[1].Effect == "Deny" &&
      jsondecode(aws_iam_policy.this["ops"].policy).Statement[1].Action == ["ssm:PutParameter"] &&
      jsondecode(aws_iam_policy.this["ops"].policy).Statement[1].Resource == "arn:aws:ssm:ap-northeast-1:000000000000:parameter/groupware-lab/*" &&
      jsondecode(aws_iam_policy.this["ops"].policy).Statement[1].Condition == { StringEquals = { "ssm:Overwrite" = "true" } }
    )
    error_message = "ops が parameter を上書きできる"
  }
}
