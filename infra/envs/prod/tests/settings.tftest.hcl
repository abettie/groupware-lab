# settings.tf の値が、module の resource まで届くことを確かめる
mock_provider "aws" {
  mock_data "aws_region" {
    defaults = { region = "ap-northeast-1" }
  }

  mock_data "aws_caller_identity" {
    defaults = { account_id = "000000000000" }
  }
}

variables {
  account_id = "000000000000"
  domain     = "gw.example.com"
}

override_data {
  target = data.aws_ssm_parameter.environment
  values = { insecure_value = "prod" }
}

run "data_protection" {
  command = plan

  assert {
    condition = (
      module.database.protection.deletion_protection == true &&
      module.database.protection.skip_final_snapshot == false &&
      module.database.protection.delete_automated_backups == false &&
      module.database.protection.guarded == true &&
      module.database.protection.backup_retention_period == 35
    )
    error_message = "DB の削除の保護か、backup の保持が違う"
  }

  assert {
    condition = (
      module.storage.protection.force_destroy == false &&
      module.storage.protection.guarded == true
    )
    error_message = "bucket の削除の保護が違う"
  }
}

run "size" {
  command = plan

  assert {
    condition = (
      module.database.spec.instance_class == "db.t4g.small" &&
      module.database.spec.allocated_storage == 20 &&
      module.database.spec.max_allocated_storage == 100 &&
      module.database.spec.multi_az == false &&
      module.database.spec.engine_version == "18" &&
      module.database.spec.apply_immediately == false &&
      module.database.spec.log_retention_days == 365
    )
    error_message = "DB の設定が違う"
  }
}

run "domain_apex" {
  command = plan

  variables {
    domain = "example.com"
  }

  expect_failures = [var.domain]
}

run "domain_uppercase" {
  command = plan

  variables {
    domain = "GW.example.com"
  }

  expect_failures = [var.domain]
}

run "domain_url" {
  command = plan

  variables {
    domain = "https://gw.example.com"
  }

  expect_failures = [var.domain]
}

run "domain_empty" {
  command = plan

  variables {
    domain = ""
  }

  expect_failures = [var.domain]
}

run "domain_placeholder" {
  command = plan

  variables {
    domain = "<所有する domain の subdomain>"
  }

  expect_failures = [var.domain]
}

run "domain_trailing_dot" {
  command = plan

  variables {
    domain = "gw.example.com."
  }

  expect_failures = [var.domain]
}

run "domain_hyphen" {
  command = plan

  variables {
    domain = "-gw.example.com"
  }

  expect_failures = [var.domain]
}

run "mail_sender_restricted" {
  command = plan

  # policy を plan の時点で読めるように、ARN を先に決める
  override_resource {
    target          = module.storage.aws_s3_bucket.this
    override_during = plan
    values          = { arn = "arn:aws:s3:::gwlab-files-test" }
  }

  override_resource {
    target          = module.mail.aws_sesv2_configuration_set.this
    override_during = plan
    values          = { arn = "arn:aws:ses:ap-northeast-1:000000000000:configuration-set/gwlab" }
  }

  assert {
    condition = one([
      for s in jsondecode(module.permissions.policy_documents["worker"]).Statement : s
      if s.Sid == "SendMail"
    ]).Condition == { StringEquals = { "ses:FromAddress" = "no-reply@gw.example.com" } }
    error_message = "worker の送信元を条件で絞っていない"
  }

  assert {
    condition = !contains(one([
      for s in jsondecode(module.permissions.policy_documents["worker"]).Statement : s
      if s.Sid == "SendMail"
    ]).Resource, "*")
    error_message = "worker の送信先の resource を絞っていない"
  }
}
